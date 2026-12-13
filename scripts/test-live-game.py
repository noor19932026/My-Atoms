"""Opt-in local E2E. Uses the configured model; no route interception or fake responses."""
import argparse
import json
import re
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model

parser = argparse.ArgumentParser()
parser.add_argument("--live", action="store_true", required=True)
parser.add_argument("--base", default="http://127.0.0.1:3060")
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--short-change-only", action="store_true",
                    help="只发送用户原始短句，核对换题和确认冲突，不生成新应用")
args = parser.parse_args()
base = args.base.rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost"}
out = args.output
out.mkdir(exist_ok=True, parents=True)
started = time.monotonic()


def log(*values):
    print(round(time.monotonic() - started, 1), *values, flush=True)


def button(scope, label):
    return scope.get_by_role("button", name=label, exact=True)


def photo(page, name):
    page.screenshot(path=out / (name + ".png"), animations="disabled", timeout=8000)


def data(response):
    result = response.json()
    assert response.ok, (response.status, result.get("error"))
    return result


def check_plan(response):
    session = data(response)["session"]
    assert session["source"] == "llm" and session["model"] == expected_model()
    assert "buildPrompt" not in session
    log("PLAN", session["revision"], session["model"], session["status"], session["brief"]["title"],
        session["brief"]["goal"], session["brief"]["openQuestions"])
    return session


def reply(page, text):
    page.get_by_label("讨论回复").fill(text)
    with page.expect_response("**/messages", timeout=115000) as response:
        button(page, "发送").click()
    return check_plan(response.value)


def run(browser):
    page = browser.new_page(viewport={"width": 1376, "height": 910})
    page.set_default_timeout(16000)
    page.goto(base, wait_until="networkidle")
    expect(page.locator(".engine")).to_contain_text(expected_model())
    button(page, "需求讨论").click()
    page.get_by_label("应用需求").fill(
        "我想做一款贪吃蛇游戏，手机滑动或方向键移动，吃到食物增长并计分，撞墙结束，支持暂停和重开。"
        "这是首版方案，其他非关键细节你决定。请直接整理成待确认的需求，暂不开发。")
    with page.expect_response("**/api/design-sessions", timeout=100000) as first:
        button(page, "开始讨论").click()
    original = check_plan(first.value)
    page.wait_for_url("**/design")
    if original["status"] != "pending_confirmation":
        original = reply(page, "经典单人贪吃蛇，确认上述需求，其他都用你的合理默认值，请给出可确认方案。")
    assert original["status"] == "pending_confirmation"
    assert "贪吃蛇" in json.dumps(original["brief"], ensure_ascii=False)
    expect(button(page, "确认开发")).to_be_enabled()
    photo(page, "01-before")
    switch = "我改了需求内容，想生成雷霆战机游戏"
    detail = (
        "。换成完全不同的原创竖屏飞行街机，"
        "只参考纵向飞行的通用玩法，不复刻任何已有游戏的角色、名称、素材和关卡。"
        "新游戏名为「星港极光」。玩家驾驶青色飞船在深蓝星空左右移动，自动发出光脉冲清除坠落晶体，"
        "命中加分，碰撞扣生命。手机拖动和键盘左右键控制，画面有星尘、极光、粒子爆散。"
        "使用 Canvas，显示真实的得分和生命数字，HTML 按钮含开始游戏、暂停、继续、重新开始。"
        "无音乐，不联网，不存储。其他你决定，直接整理为可确认的首版方案。")
    changed = reply(page, switch if args.short_change_only else switch + detail)
    assert changed["id"] == original["id"] and changed["revision"] > original["revision"]
    old_words = re.compile(r"贪吃蛇|蛇身|蛇头|蛇尾|吃食物|吃到食物|撞墙|snake", re.I)

    def verify_change(result):
        assert result["brief"]["kind"] == "game"
        summary = json.dumps([result["brief"], result["questions"], result["messages"][-1]["text"]], ensure_ascii=False)
        assert not old_words.search(summary), summary
        assert re.search("飞行|飞船|战机|飞机|空战", summary), summary

    verify_change(changed)
    if not args.short_change_only and changed["status"] != "pending_confirmation":
        changed = reply(page, "单人纵向飞行，3点生命，按推荐的默认参数处理，直接整理方案供我确认。")
    verify_change(changed)
    page.reload(wait_until="networkidle")
    expect(page.locator(".brief-scroll")).to_contain_text(re.compile("飞行|飞船|战机|飞机|空战"))
    if not args.short_change_only:
        assert changed["status"] == "pending_confirmation"
        expect(button(page, "确认开发")).to_be_enabled()
    assert not old_words.search(page.locator(".brief-scroll").inner_text())
    photo(page, "02-after")
    endpoint = base + "/api/design-sessions/" + changed["id"]
    stale = page.request.post(endpoint + "/confirm", data={"requestId": str(uuid.uuid4()),
                              "expectedRevision": original["revision"]})
    assert stale.status == 409, stale.status
    assert not data(page.request.get(base + "/api/projects"))["projects"]
    log("PASS 同一讨论更换目标、刷新、旧修订拒绝，未提前创建项目")
    if args.short_change_only:
        return
    with page.expect_response("**/confirm") as confirmed:
        button(page, "确认开发").click()
    bound = data(confirmed.value)
    project = bound["project"]
    log("CONFIRMED", project["slug"], bound["run"]["id"])
    page.wait_for_url(base + "/w/" + project["slug"], timeout=30000)
    end = time.monotonic() + 380
    while time.monotonic() < end:
        task = data(page.request.get(base + "/api/runs/" + bound["run"]["id"]))["run"]
        if task.get("finishedAt"):
            break
        page.wait_for_timeout(1500)
    assert task["status"] == "ready", (task["status"], task.get("error"))
    state = data(page.request.get(base + "/api/projects/" + project["id"]))
    web = state["project"]["spec"]["web"]
    assert len(state["runs"]) == len(state["versions"]) == 1
    assert task["source"] == "llm" and task["model"] == expected_model()
    assert web["kind"] == "game" and not web.get("template") and not old_words.search(web["tsx"])
    assert "canvas" in web["tsx"].lower()
    files = state["files"]
    for name in ["src/main.tsx", "src/App.tsx", "src/styles.css"]:
        (out / Path(name).name).write_text(files[name], encoding="utf8")
    preview = page.request.get(base + "/api/preview/" + project["id"])
    assert preview.ok and 'window.__ATOMS__' not in preview.text()
    (out / "preview.html").write_text(preview.text(), encoding="utf8")
    (out / "evidence.json").write_text(json.dumps({
        "discussion": changed["id"], "initial": original["brief"], "approved": changed["brief"],
        "approvedRevision": changed["revision"], "model": task["model"], "run": task["id"],
        "version": state["versions"][0]["id"], "source": task["source"],
        "draftVersionId": state["project"]["draftVersionId"], "csp": preview.headers["content-security-policy"],
    }, ensure_ascii=False, indent=2), encoding="utf8")
    log("PASS 真实模型已生成首版", web["title"], len(web["tsx"]), len(web["css"]))
    frame = page.frame_locator('iframe[title="应用预览"]')
    expect(frame.locator("#root")).to_be_visible(timeout=25000)
    photo(page, "03-ready")
    log("PREVIEW", frame.locator("#root").inner_text()[:340])
    start = frame.get_by_role("button", name=re.compile("开始游戏|开始飞行|启动|出发|开始挑战|开始$")).first
    start.click()
    page.keyboard.down("ArrowLeft")
    page.wait_for_timeout(350)
    page.keyboard.up("ArrowLeft")
    expect(frame.locator("canvas").first).to_be_visible()
    photo(page, "04-playing")
    frame.get_by_role("button", name=re.compile("暂停")).first.click()
    expect(frame.get_by_role("button", name=re.compile("继续")).first).to_be_visible()
    photo(page, "05-paused")
    frame.get_by_role("button", name=re.compile("继续")).first.click()
    expect(frame.get_by_role("button", name=re.compile("暂停")).first).to_be_visible()
    log("PASS 真实工作台飞行游戏开始、键盘、暂停和继续")


with sync_playwright() as playwright:
    app = playwright.chromium.launch()
    try:
        run(app)
    except Exception:
        if app.contexts and app.contexts[0].pages:
            photo(app.contexts[0].pages[0], "error")
        raise
    finally:
        app.close()
