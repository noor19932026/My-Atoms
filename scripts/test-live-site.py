"""python -X utf8 scripts/test-live-site.py --live
真实模型讨论与生成，仅用于 3060 隔离验收服务。--inspect 目录 只复查已有项目。
"""
import argparse
import hashlib
import json
import re
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model

BASE = "http://127.0.0.1:3060"
ROOT = "/api/design-sessions"
OLD = "为徒步者设计名为「山径换算簿」的中文距离换算工具。输入非负距离，公里和英里双向换算，支持清空。深松绿色，纯浏览器运算。其他细节你决定，请整理待确认方案。"
SITE = (
    "换个方向，改做另一个应用，放弃上一版的所有内容，重新整理方案。现在只做中文原创线上展览网站「折光之间」，"
    "供公众欣赏几何光影。醒目站名、暖白背景、朱红点缀，桌面双列、手机单列。"
    "请你原创四件不同的内联 SVG 几何作品，各有独立中文题名。"
    "「全部」「直线」「圆弧」三个按钮筛选，直线和圆弧各两件。每件的「查看详情」按钮展示对应题名和独立创作阐释，"
    "「关闭」后保留筛选。顶部「菜单」按钮展开收起导航，点「策展说明」展示展览介绍，点「返回展览」回列表。保留这些按钮文字。"
    "只写原创展览内容，不虚构人物、日期、数据或客户。其他细节你决定，请整理待确认方案。"
)
OBSOLETE = re.compile(r"山径|徒步|公里|千米|英里|里程|换算|松绿|森林绿|深绿|kilomet(?:er|re)|\bmiles?\b", re.I)


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def get(page, path):
    response = page.request.get(BASE + path, max_redirects=0)
    check(response.ok, f"GET {path} HTTP {response.status}")
    return response.json()


def clean(value):
    match = OBSOLETE.search(json.dumps(value, ensure_ascii=False))
    if match:
        raise AssertionError("含旧需求词 " + match.group())


def clicked(page, path, trigger):
    with page.expect_response(lambda r: r.url == BASE + path and r.request.method == "POST",
                              timeout=210000) as pending:
        trigger.click()
    response = pending.value
    check(response.ok, f"POST {path} HTTP {response.status}")
    return response.json()


def shot(page, directory, name):
    page.screenshot(path=directory / (name + ".png"), animations="disabled", full_page=True)


def report(directory, state):
    (directory / "result.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def remember(directory, state, session):
    check(session["source"] == "llm" and session.get("model") == expected_model(), "讨论未使用指定模型")
    check("buildPrompt" not in session, "方案暴露了服务端开发指令")
    check(session["id"] == state.setdefault("session", session["id"]), "讨论会话被替换")
    check(session["revision"] == len(state["turns"]) + 1, "讨论修订号不连续")
    brief = session["brief"]
    state["turns"].append({"revision": session["revision"], "source": session["source"], "model": session["model"],
                           "status": session["status"], "brief": brief, "questions": session["questions"]})
    report(directory, state)
    print("讨论", session["revision"], session["source"], brief["kind"], session["status"], flush=True)


def check_replacement(session):
    check(session["brief"]["kind"] == "site", "修改后未切换到网站")
    clean([session["brief"], session["questions"], session["messages"][-1]["text"]])


def start(page, directory, state):
    button(page, "需求讨论").click()
    page.get_by_label("应用需求").fill(OLD)
    first = clicked(page, ROOT, button(page, "开始讨论"))["session"]
    remember(directory, state, first)
    check(first["brief"]["kind"] == "tool" and OBSOLETE.search(str(first["brief"])), "首轮没有形成换算工具方向")
    page.wait_for_url(BASE + "/design")
    panel = page.get_by_role("region", name="需求方案")
    expect(panel).to_contain_text(OBSOLETE)
    shot(page, directory, "01-tool")
    endpoint = ROOT + "/" + first["id"]
    page.get_by_label("讨论回复").fill(SITE)
    current = clicked(page, endpoint + "/messages", button(page, "发送"))["session"]
    remember(directory, state, current)
    check_replacement(current)
    return current


def resume(page, state):
    endpoint = ROOT + "/" + state["session"]
    current = get(page, endpoint)["session"]
    check(current["revision"] == len(state["turns"]) and current["status"] in ("clarifying", "pending_confirmation"),
          "当前讨论已变化，不能自动继续")
    check(current["model"] == expected_model() and current["source"] == "llm", "原讨论未使用指定模型")
    check_replacement(current)
    button(page, "讨论历史").click()
    entries = page.locator(".design-history > button")
    expect(entries).to_have_count(1)
    entries.first.click()
    page.wait_for_url(BASE + "/design")
    expect(page.get_by_role("region", name="需求方案")).to_contain_text("折光之间")
    return current


def discuss(page, directory, state, fresh):
    before = get(page, "/api/projects")
    check(not before["projects"], "需要独立的新作者会话")
    current = start(page, directory, state) if fresh else resume(page, state)
    endpoint = ROOT + "/" + current["id"]
    panel = page.get_by_role("region", name="需求方案")
    required = ["折光之间", "直线", "圆弧", "详情", "菜单"]
    if current["status"] == "clarifying" or not all(word in str(current["brief"]) for word in required):
        check(len(state["turns"]) < 4, "该会话仍有未解决的问题，请人工检查")
        page.get_by_label("讨论回复").fill(
            "逐项答复「折光之间」的待定问题：一、四件作品的中文题名全部由你原创。"
            "二、是，请你原创 200 字以内的中文策展说明。三、每件的创作阐释都选诗意凝练型，重感受与留白。"
            "菜单打开策展说明，可返回展览；全部、直线、圆弧三个筛选按钮，两类各两幅原创 SVG。"
            "每幅有「查看详情」按钮，「关闭」后保留筛选。采用平台现有 React 技术栈。"
            "所有问题均已答复，采用推荐项，不再追问，整理可确认的最终方案。")
        current = clicked(page, endpoint + "/messages", button(page, "发送"))["session"]
        remember(directory, state, current)
        check_replacement(current)

    check(current["status"] == "pending_confirmation" and not current["questions"], "新方案尚未达到确认条件")
    brief = current["brief"]
    check(brief["kind"] == "site" and not brief["openQuestions"], "网站方向或待确认项不符")
    text = json.dumps(brief, ensure_ascii=False)
    check(all(word in text for word in required), "方案未保留网站关键交互")
    stored = get(page, endpoint)["session"]
    check(stored["brief"] == brief and stored["revision"] == current["revision"], "重读后方案不一致")
    check(not stored.get("needsRevision") and not stored.get("pendingMessage"), "仍有未处理的新需求")
    check(get(page, "/api/projects") == before, "确认前已产生项目或发生扣费")
    expect(panel).to_contain_text("折光之间")
    expect(button(page, "确认开发")).to_be_enabled()
    clean(panel.inner_text())
    page.reload(wait_until="networkidle")
    expect(panel).to_contain_text("折光之间")
    expect(button(page, "确认开发")).to_be_enabled()
    clean(panel.inner_text())
    shot(page, directory, "02-website")
    print("PASS 同一讨论已替换旧方案，重读一致，确认前没有创建项目", flush=True)
    response = clicked(page, endpoint + "/confirm", button(page, "确认开发"))
    check(response["session"]["status"] == "handed_off", "方案未交接")
    state.update(project=response["project"]["id"], run=response["run"]["id"])
    report(directory, state)


def repair(page, directory, state):
    # 仅允许已确认、尚无产物的首次失败项目，通过工作台编辑需求后再试一次。
    session = get(page, ROOT + "/" + state["session"])["session"]
    endpoint = "/api/projects/" + state["project"]
    data = get(page, endpoint)
    check(session["status"] == "handed_off" and session["project"]["id"] == state["project"]
          and session["runId"] == state["run"], "当前项目并非原讨论交接的项目")
    check(not data["versions"] and not data["project"].get("spec") and len(data["runs"]) == 1,
          "只允许在尚未形成任何版本时重新编辑一次")
    failed = data["runs"][0]
    check(failed["id"] == state["run"] and failed["status"] == "failed" and failed["model"] == expected_model(),
          "首个任务并未失败")
    brief = session["brief"]
    clean(brief)
    check(brief == state["turns"][-1]["brief"], "已确认的需求发生变化")
    titles = re.findall(r"《([^》]+)》", " ".join(brief["acceptanceCriteria"]))
    artwork = "直线组：" + "、".join(titles[:2]) + "。圆弧组：" + "、".join(titles[2:]) if len(titles) == 4 else "题名由你原创"
    prompt = (
        "请用平台 React 构建中文原创线上展览网站「折光之间」，暖白底、朱红字，桌面双列手机单列。"
        "内联 SVG 几何作品共四件，每件不同，直线和圆弧各两件。" + artwork + "。"
        "顶部「菜单」按钮展开收起，点「策展说明」读原创展览介绍，点「返回展览」回到列表。"
        "「全部」「直线」「圆弧」按钮筛选，每件有题名与「查看详情」按钮，展示题名、诗意原创阐释，"
        "点「关闭」后保留筛选。请保持以上按钮原文。用一个可复用 SVG 组件，每件只需几条线或弧，"
        "不贴长路径，文案精炼。严格依次返回 json、tsx、css 三个代码块，使用六位十六进制强调色。"
    )
    page.goto(BASE + "/w/" + data["project"]["slug"], wait_until="networkidle")
    page.get_by_label("项目对话").fill(prompt)
    response = clicked(page, endpoint + "/runs", button(page, "发送 ⏎"))
    check(response["run"]["id"] != failed["id"], "未取得新任务")
    state.update(approvedRun=failed["id"], initialStatus=failed["status"], confirmations=1,
                 run=response["run"]["id"], revisionPrompt=prompt)
    report(directory, state)
    print("同一讨论、同一项目，首个任务失败后改用精简指令，未再次确认", flush=True)


def generated(page, directory, state):
    deadline = time.monotonic() + 420
    while time.monotonic() < deadline:
        run = get(page, "/api/runs/" + state["run"])["run"]
        check(run.get("model") == expected_model(), "生成模型与要求不符")
        if run["status"] == "ready":
            break
        check(not run.get("finishedAt"), "生成未成功，终态为 " + run["status"])
        time.sleep(1.5)
    else:
        raise TimeoutError("等待首版超时")
    check(run["source"] == "llm", "生成来源不符")
    result = get(page, "/api/projects/" + state["project"])
    check(len(get(page, "/api/projects")["projects"]) == 1, "项目数量不符")
    check(len(result["versions"]) == 1 and len(result["runs"]) == (2 if "approvedRun" in state else 1),
          "任务数或版本数不符")
    if "approvedRun" in state:
        check(run.get("parentRunId") == state["approvedRun"] and
              any(r["id"] == state["approvedRun"] and r["status"] == "failed" for r in result["runs"]),
              "重试未关联原失败任务")
    project = result["project"]
    check(not project.get("deploymentId") and not project.get("publishedVersionId"), "验收项目不应发布")
    web = project["spec"]["web"]
    check(web["kind"] == "site" and not web.get("template"), "未生成独立网站源码")
    files = result["files"]
    check(files["src/App.tsx"] == web["tsx"] and files["src/styles.css"] == web["css"], "源码不一致")
    clean([project["name"], project["prompt"], web, run.get("summary")])
    state.update(model=run["model"], source=run["source"], title=web["title"],
                 repairs=run.get("repairRound"), published=False, version=project["draftVersionId"],
                 sha256=hashlib.sha256(web["tsx"].encode()).hexdigest())
    report(directory, state)
    print("PASS", run["model"], run["source"], "同一项目，任务数", len(result["runs"]),
          "仅一个可用版本，网站源码无旧词，未发布", flush=True)


def active_titles(page):
    # 取有详情入口的可见作品，兼容标题放在按钮内部、同级标题或作品容器中的布局。
    return page.locator("button:visible").evaluate_all(r"""buttons => buttons
      .filter(b => /查看详情|作品详情/.test(b.innerText)).map(b => {
        for(let el=b.parentElement;el && el.id!=='root';el=el.parentElement){
          if(el.querySelectorAll('button').length>1) break;
          const heading = el.querySelector('h1,h2,h3,h4,h5,strong');
          const caption = (heading?.innerText || el.innerText).split('\n').map(x=>x.trim())
            .find(t=>t && !/查看详情|作品详情|^(直线|圆弧)$/.test(t));
          if(caption) return caption;
        }
        return '';
      })""")


def inspect_site(page, directory, state, mobile):
    label = "mobile" if mobile else "desktop"
    page.set_viewport_size({"width": 375, "height": 812} if mobile else {"width": 1366, "height": 860})
    response = page.goto(BASE + "/api/preview/" + state["project"], wait_until="networkidle")
    check(response.ok and "connect-src 'none'" in response.headers.get("content-security-policy", ""), "预览沙箱策略不符")
    expect(page.locator("#root")).to_contain_text("折光之间")
    clean(page.locator("#root").inner_text())
    check(page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "页面横向溢出")
    title = page.get_by_text("折光之间", exact=True).first.evaluate(
        "el => ({size:getComputedStyle(el).fontSize,left:el.getBoundingClientRect().left})")
    shot(page, directory, label + "-home")
    menu = page.get_by_role("button", name=re.compile("菜单"))
    menu.click()
    intro = page.get_by_role("button", name=re.compile("策展说明"))
    expect(intro).to_be_visible()
    shot(page, directory, label + "-menu")
    menu.click()
    expect(intro).to_be_hidden()
    menu.click()
    expect(intro).to_be_visible()
    intro.click()
    back = page.get_by_role("button", name=re.compile("返回展览"))
    expect(back).to_be_visible()
    introduction = max(page.locator("#root").inner_text().splitlines(), key=len)
    check(len(introduction) > 24, "未展示策展说明正文")
    shot(page, directory, label + "-intro")
    back.click()
    button(page, "全部").click()
    entries = page.get_by_role("button", name=re.compile("查看详情|作品详情"))
    expect(entries).to_have_count(4)
    titles = active_titles(page)
    check(len(set(titles)) == 4 and all(titles), "未找到四个不同题名")
    graphics = page.locator("svg:visible").evaluate_all("""images => images
      .filter(el => el.clientWidth >= 80 && el.clientHeight >= 60)
      .map(el => ({x:el.getBoundingClientRect().x, y:el.getBoundingClientRect().y, drawing:el.innerHTML}))""")
    check(len(graphics) >= 4 and len({g["drawing"] for g in graphics}) >= 4, "未发现四幅不同的内联作品")
    positions = [round(g["x"]) for g in graphics[-4:]]
    check(max(positions) - min(positions) < 30 if mobile else max(positions) - min(positions) > 150,
          "手机单列或桌面分栏未生效")
    groups = {}
    descriptions = {}
    for group in ["直线", "圆弧"]:
        button(page, group).click()
        expect(entries).to_have_count(2)
        current = active_titles(page)
        check(len(current) == 2 and set(current) <= set(titles), "筛选结果与全集不一致")
        groups[group] = current
        for index, work in enumerate(current):
            entries.nth(index).click()
            close = page.get_by_role("button", name=re.compile("关闭"))
            expect(close).to_be_visible()
            detail = close.evaluate(r"""button => {
              for(let el=button.parentElement;el;el=el.parentElement) {
                if(el.innerText.trim().length>12) return el.innerText.trim();
              }
              return '';
            }""")
            check(work in detail and len(detail) > len(work) + 12, "详情与所选作品不对应")
            descriptions[work] = max(detail.splitlines(), key=len)
            shot(page, directory, label + ("-lines" if group == "直线" else "-arcs") + str(index + 1))
            close.click()
            expect(close).to_have_count(0)
            check(active_titles(page) == current, "关闭详情后未保留筛选")
    check(set(groups["直线"]).isdisjoint(groups["圆弧"]) and len(set(descriptions.values())) == 4,
          "两类作品或创作阐释没有实际变化")
    button(page, "全部").click()
    check(active_titles(page) == titles, "全部作品未恢复")
    state[label] = {"titles": titles, "groups": groups, "menu": True, "detail": True, "xPositions": positions,
                    "heading": title, "descriptions": descriptions, "introduction": introduction}
    report(directory, state)
    print("PASS", label, "导航、两类筛选、对应作品详情与关闭恢复", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--live", action="store_true", help="一次新的真实模型验收")
    mode.add_argument("--complete", type=Path, help="在上次未确认的同一讨论中补充一轮答复并确认一次")
    mode.add_argument("--repair", type=Path, help="仅在初次生成失败后，原项目中精简开发指令并重试一次")
    mode.add_argument("--inspect", type=Path, help="仅打开已有隔离项目，不发送讨论或确认请求")
    args = parser.parse_args()
    directory = Path(tempfile.mkdtemp(prefix="atoms-live-site-")) if args.live else (args.inspect or args.complete or args.repair).resolve()
    print("证据目录", directory, flush=True)
    state = {"turns": []} if args.live else json.loads((directory / "result.json").read_text(encoding="utf-8"))
    if args.inspect:
        check("run" in state and "project" in state, "项目尚未确认")
    if args.complete:
        check("run" not in state and "project" not in state, "已有确认结果，禁止重复生成")
    expect.set_options(timeout=10000)
    with sync_playwright() as api:
        context = api.chromium.launch_persistent_context(str(directory / "browser"), headless=True,
                                                        viewport={"width": 1440, "height": 940})
        page = context.pages[0] if context.pages else context.new_page()
        page.set_default_timeout(12000)
        errors, writes = [], []
        page.on("pageerror", lambda error: errors.append(type(error).__name__))
        page.on("request", lambda req: writes.append(urlsplit(req.url).path) if req.method == "POST" else None)
        try:
            page.goto(BASE, wait_until="networkidle")
            expect(page.locator(".engine")).to_have_text(re.compile("^" + re.escape(expected_model()) + r"(?:\s+已配置)?$"))
            if args.repair:
                repair(page, directory, state)
                check(not any(p.endswith("/confirm") for p in writes), "重试不应再次确认")
            elif not args.inspect:
                discuss(page, directory, state, args.live)
                check(writes.count(ROOT + "/" + state["session"] + "/confirm") == 1, "确认次数不符")
                state["confirmations"] = 1
                report(directory, state)
            generated(page, directory, state)
            for mobile in [False, True]:
                inspect_site(page, directory, state, mobile)
            check(state["desktop"]["groups"] == state["mobile"]["groups"], "移动端与桌面内容不一致")
            check(state["desktop"]["descriptions"] == state["mobile"]["descriptions"], "移动端与桌面详情内容不同")
            check(not errors and not any(path.endswith(("/publish", "/share")) for path in writes), "页面异常或发生发布")
            check(not args.inspect or not writes, "复查过程中发生写请求")
            print("PASS 真实网站验收完成，无发布", flush=True)
        except Exception:
            shot(page, directory, "failure")
            raise
        finally:
            context.close()


if __name__ == "__main__":
    main()
