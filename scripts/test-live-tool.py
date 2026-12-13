"""Explicit paid acceptance. Run with --live only against the isolated model instance."""
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model

BASE = "http://127.0.0.1:3060"
INITIAL = (
    "先讨论一个叫「岚屿影展」的中文摄影作品集网站，给观众按风光和人像筛选照片，"
    "点开大图可以左右切换。采用深色画廊风格，不需要其他内容。请先整理方案。"
)
SWITCH = (
    "完全换方向，放弃上个应用及其全部要求，重新整理一份独立的工具方案。"
    "只做中文单页工具「印量计算器」，供文印员计算用纸。"
    "界面简洁明亮，手机可用。按顺序放两个初始为空的输入框「页数」「份数」，均须为正整数。"
    "每份单独装订，每张纸印4页，不足4页也用一张。点击「计算」显示总张数，"
    "公式为页数除以4向上取整后再乘份数，结果显示为“共需 N 张”。"
    "留空、零、负数或小数都在点击计算时显示“请输入正整数”并清除旧结果，改正后可重算。"
    "点击「重置」清空输入、结果和错误。其余细节你帮我决定，请整理为可确认方案。"
)
OLD = re.compile(r"岚屿|影展|摄影|作品集|照片|画廊|人像|风光|相册|大图|灯箱|图集|portfolio|gallery|photo", re.I)
PLAN = BASE + "/api/design-sessions"
TIMEOUT = 150000


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def read(page, url):
    response = page.request.get(url)
    assert response.status == 200, f"GET {urlsplit(url).path} returned {response.status}"
    return response.json()


def post_by_click(page, url, control):
    with page.expect_response(lambda r: r.url == url and r.request.method == "POST", timeout=TIMEOUT) as result:
        control.click()
    response = result.value
    assert response.status == 200, f"POST {urlsplit(url).path} returned {response.status}"
    return response.json()


def shot(page, out, name):
    page.screenshot(path=out / (name + ".png"), animations="disabled")


def inspect_plan(session, sid, report):
    assert session["id"] == sid and session["source"] == "llm"
    assert session.get("model") == expected_model() and not session.get("needsRevision") and not session.get("pendingMessage")
    assert "buildPrompt" not in session
    brief = session["brief"]
    report["plans"].append({
        "revision": session["revision"], "source": session["source"], "model": session["model"],
        "status": session["status"], "brief": brief, "questions": session["questions"],
    })
    assert brief["kind"] == "tool"
    # The old conversation is expected to remain in history, never in the active brief.
    current = json.dumps([brief, session["questions"]], ensure_ascii=False)
    assert not OLD.search(current), "The previous product leaked into the revised plan"
    if session["status"] == "pending_confirmation":
        assert not session["questions"] and not brief["openQuestions"]
        for term in ("页数", "份数", "正整数", "重置"):
            assert term in current, f"Missing requirement: {term}"
        assert re.search(r"向上取整|进一|不足.{0,8}(?:一|1)张|ceil|⌈[^⌉]+⌉", current, re.I)
        assert brief["acceptanceCriteria"]


def check_tool(page, out, report):
    frame = page.frame_locator('iframe[title="应用预览"]')
    root = frame.locator("#root")
    expect(root).to_be_visible()
    expect(root).to_contain_text("页数")
    expect(root).to_contain_text("份数")
    assert not OLD.search(root.inner_text())
    fields = root.locator("input:visible")
    expect(fields).to_have_count(2)
    pages, copies = fields.nth(0), fields.nth(1)
    calculate = root.get_by_role("button", name=re.compile("计算"))
    reset = root.get_by_role("button", name=re.compile("重置"))
    expect(calculate).to_have_count(1)
    expect(reset).to_have_count(1)
    expect(pages).to_have_value("")
    expect(copies).to_have_value("")
    initial = root.inner_text().strip()
    error = re.compile(r"正整数|必填|不能为空|大于\s*0|输入有误|无效|不合法")

    def result(n):
        return re.compile(r"(?<![\d.])" + str(n) + r"\s*张")

    def fill(p, c):
        pages.fill(str(p))
        copies.fill(str(c))

    def valid(p, c):
        fill(p, c)
        calculate.click()
        sheets = ((p + 3) // 4) * c
        expect(root).to_contain_text(result(sheets), use_inner_text=True)
        visible = root.inner_text()
        assert len(error.findall(visible)) <= len(error.findall(initial)), "An error survived correction"
        report["calculations"].append({"pages": p, "copies": c, "sheets": sheets,
                                       "observed": result(sheets).search(visible).group()})
        print(f"PASS {p} 页 × {c} 份 → {sheets} 张", flush=True)
        return sheets

    def clean():
        reset.click()
        expect(pages).to_have_value("")
        expect(copies).to_have_value("")
        expect(root).to_have_text(initial, use_inner_text=True)
        report["resets"] += 1

    valid(16, 2)
    previous = valid(17, 3)
    shot(page, out, "03-calculated")
    for p, c in [("", 3), (0, 4), (8, -2), ("3.5", 2)]:
        fill(p, c)
        if calculate.is_enabled():
            calculate.click()
        expect(root).not_to_contain_text(result(previous), use_inner_text=True)
        text = root.inner_text()
        assert len(error.findall(text)) > len(error.findall(initial)), "No new validation message"
        report["invalid"].append({"pages": p, "copies": c, "feedback": [s for s in text.splitlines()
                                  if error.search(s) and s not in initial.splitlines()]})
        if p == 0:
            shot(page, out, "04-validation")
            clean()
        previous = valid(13, 5)
    clean()
    shot(page, out, "05-reset")
    page.set_viewport_size({"width": 390, "height": 844})
    button(page, "放大 ↗").click()
    valid(1, 7)
    valid(37, 11)
    assert root.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 1")
    shot(page, out, "06-mobile")
    clean()
    print("PASS 空值、零、负数、小数、改正重算、重置及手机布局", flush=True)


def exercise(page, out, report):
    page.set_default_timeout(12000)
    page.goto(BASE, wait_until="networkidle", timeout=30000)
    expect(page.locator(".engine")).to_have_text(re.compile("^" + re.escape(expected_model()) + r"\s*已配置$"))
    assert not read(page, BASE + "/api/projects")["projects"]
    button(page, "需求讨论").click()
    page.get_by_label("应用需求").fill(INITIAL)
    first = post_by_click(page, PLAN, button(page, "开始讨论"))["session"]
    assert first["source"] == "llm" and first.get("model") == expected_model() and first["brief"]["kind"] == "site"
    assert OLD.search(json.dumps(first["brief"], ensure_ascii=False))
    sid = first["id"]
    report["session"] = sid
    report["plans"].append({"revision": first["revision"], "source": first["source"], "model": first["model"],
                            "status": first["status"], "brief": first["brief"]})
    page.wait_for_url(BASE + "/design")
    box = page.get_by_label("讨论回复")
    expect(box).to_be_editable()
    shot(page, out, "01-original")
    print("PASS 初始网站方案由模型生成", flush=True)

    url = PLAN + "/" + sid
    box.fill(SWITCH)
    current = post_by_click(page, url + "/messages", button(page, "发送"))["session"]
    assert current["revision"] > first["revision"]
    inspect_plan(current, sid, report)
    if current["status"] == "clarifying":
        current = post_by_click(page, url + "/plan", button(page, "整理方案"))["session"]
        inspect_plan(current, sid, report)
    confirm_tool(page, out, report, current)


def confirm_tool(page, out, report, current):
    sid = report["session"]
    url = PLAN + "/" + sid
    assert current["status"] == "pending_confirmation"
    page.reload(wait_until="networkidle")
    brief = page.get_by_role("region", name="需求方案")
    expect(brief).to_contain_text(current["brief"]["title"])
    assert not OLD.search(brief.inner_text())
    fresh = read(page, url)["session"]
    assert fresh["brief"] == current["brief"] and fresh["revision"] == current["revision"]
    assert fresh["model"] == expected_model() and fresh["source"] == "llm"
    assert [m["text"] for m in fresh["messages"] if m["role"] == "user"][:2] == [INITIAL, SWITCH]
    assert not read(page, BASE + "/api/projects")["projects"]
    shot(page, out, "02-revised")
    print("PASS 同一讨论切换为工具，方案刷新后无旧需求，确认前项目数为零", flush=True)

    assert not any(path.endswith("/confirm") for path, _ in report["requests"])
    approved = post_by_click(page, url + "/confirm", button(page, "确认开发"))
    assert approved["session"]["status"] == "handed_off" and approved["session"]["id"] == sid
    project = approved["project"]
    report.update(project=project["id"], run=approved["run"]["id"])
    page.wait_for_url(BASE + "/w/" + project["slug"])
    expect(page.locator(".version-card, .preview-empty button").first).to_be_visible(timeout=360000)
    inspect_project(page, report)
    check_tool(page, out, report)


def inspect_project(page, report):
    state = read(page, BASE + "/api/projects/" + report["project"])
    report.update(projectCount=len(read(page, BASE + "/api/projects")["projects"]),
                  runCount=len(state["runs"]), versionCount=len(state["versions"]),
                  published=bool(state.get("deployment")))
    assert report["projectCount"] == 1 and report["runCount"] == 1 and state["runs"][0]["id"] == report["run"]
    run = state["runs"][0]
    report.update(model=run["model"], status=run["status"], source=run.get("source"), repairs=run.get("repairRound"))
    assert run["status"] == "ready" and run["source"] == "llm" and run["model"] == expected_model()
    assert report["versionCount"] == 1 and not report["published"]
    web = state["project"]["spec"]["web"]
    assert web["kind"] == "tool" and not web.get("template")
    assert not OLD.search("\n".join([run["prompt"], web["title"], web["summary"], web["tsx"], web["css"]]))
    assert web["tsx"] == state["files"]["src/App.tsx"]
    report["tsxSha256"] = hashlib.sha256(web["tsx"].encode()).hexdigest()
    report["title"] = web["title"]
    print("PASS", expected_model(), "真实生成，一个首版，无模板，未发布", flush=True)


def verify(report):
    paths = [path for path, _ in report["requests"]]
    assert paths.count(f"/api/design-sessions/{report['session']}/confirm") == 1
    assert not any(path.endswith("/publish") for path in paths)
    assert all(status == 200 for path, status in report["requests"] if path.startswith("/api/design-sessions"))
    assert report["source"] == "llm" and report["model"] == expected_model() and report["status"] == "ready"
    assert report["projectCount"] == report["runCount"] == report["versionCount"] == 1 and not report["published"]
    assert len(report["calculations"]) == 8 and len(report["invalid"]) == 4 and report["resets"] == 3
    report["passed"] = True


def main():
    if sys.argv[1:] != ["--live"] or not __debug__:
        raise SystemExit("该测试会调用已配置的模型 并消耗额度。仅在指定隔离环境使用 --live 执行。")
    if os.environ.get("ATOMS_BASE_URL", BASE).rstrip("/") != BASE:
        raise SystemExit("只允许指定的 3060 隔离验收服务。")
    out = Path(tempfile.mkdtemp(prefix="atoms-live-tool-"))
    print("Evidence", out, flush=True)
    report = {"initial": INITIAL, "change": SWITCH, "plans": [], "calculations": [], "invalid": [],
              "resets": 0, "passed": False, "requests": []}
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 960})
            page.on("response", lambda r: report["requests"].append([urlsplit(r.url).path, r.status])
                    if r.request.method == "POST" and r.url.startswith(BASE + "/api/") else None)
            exercise(page, out, report)
            verify(report)
        finally:
            if not report["passed"] and "page" in locals() and not page.is_closed():
                shot(page, out, "failure")
            (out / "result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            browser.close()


if __name__ == "__main__":
    main()
