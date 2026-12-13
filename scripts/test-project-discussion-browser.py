"""Opt in to one real model project discussion in the isolated QA service."""
import argparse
import json
import os
import re
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model


BASE = os.environ.get("ATOMS_BASE_URL", "http://127.0.0.1:3063").rstrip("/")
PROMPTS = {
    "tool": "做一个中文秒数换算工具。输入非负整数秒，点击换算显示几分几秒，初始为空，支持清空。",
    "game": "做一个单屏反应力小游戏，点击开始，随机等待后变色，玩家点击后显示反应毫秒数，可重新开始。",
    "site": "制作中文个人作品集网站，含姓名介绍、可切换的作品分类和可展开关闭的项目详情。",
    "general": "创建一个中文单页写作应用，添加短句、按顺序逐条阅读、返回编辑、删除短句，初始为空。",
    "data": "做一个图书借阅登记系统，包含图书和借阅人两个模块，可以增删改查，初始无记录。",
}
CHANGE = "想修改应用的视觉和文案。请按顺序一次问我三个问题，每题给两个选项。第一题是新标题，第二题是主题色，第三题是副标题。保留原有功能。"
NOTE = "请保留原有功能，按这些选择整理修改提案。"
SUBTITLE = "副标题改为「每一天都值得记录」。"


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def click_post(page, control, url):
    with page.expect_response(lambda r: r.url == url and r.request.method == "POST", timeout=360000) as response:
        control.click()
    assert response.value.ok, (response.value.status, url)
    return response.value.json()


def create(page, kind):
    page.goto(BASE, wait_until="networkidle")
    expect(page.locator(".engine")).to_have_text(re.compile("^" + re.escape(expected_model()) + r"\s*已配置$"))
    assert not page.request.get(BASE + "/api/projects").json()["projects"]
    page.get_by_label("应用需求").fill(PROMPTS[kind])
    project = click_post(page, button(page, "开始生成 →"), BASE + "/api/projects")["project"]
    page.wait_for_url(BASE + "/w/" + project["slug"])
    expect(page.locator(".version-card")).to_have_count(1, timeout=360000)
    url = BASE + "/api/projects/" + project["id"]
    state = page.request.get(url).json()
    assert state["runs"][0]["model"] == expected_model() and state["runs"][0]["source"] == "llm"
    assert state["project"]["spec"].get("web", {}).get("kind", "data") == kind
    return url


def ask(page, url, posts):
    field = page.get_by_label("项目对话")
    toggle = button(page, "先讨论")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    field.fill(CHANGE)
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    assert not posts
    note = click_post(page, button(page, "发送"), url + "/runs")["exchange"]
    assert len(posts) == 1 and posts[0] == {"prompt": CHANGE, "discuss": True}
    assert note["kind"] == "clarify" and note["model"] == expected_model()
    assert len(note["questions"]) == 3
    expect(page.locator(".design-question")).to_have_count(3)
    page.reload(wait_until="networkidle")
    expect(page.locator(".design-question")).to_have_count(3)
    return note


def choose(page, note, posts, out):
    groups = page.locator(".design-question")
    questions = note["questions"]
    send = button(page, "发送")
    counter = page.locator(".answer-progress")
    field = page.get_by_label("项目对话")

    def option(i, n):
        return button(groups.nth(i), questions[i]["options"][n])

    expect(send).to_be_disabled()
    option(0, 0).click()
    expect(counter).to_have_text("已答 1/3 题")
    expect(send).to_be_enabled()
    option(0, 1).click()
    expect(option(0, 0)).to_have_attribute("aria-pressed", "false")
    option(0, 1).click()
    expect(send).to_be_disabled()
    option(0, 0).click()
    button(page, "其余请 AI 决定").click()
    button(page, "其余请 AI 决定").click()
    button(page, "暂不回答").click()
    expect(groups).to_have_count(0)
    button(page, "继续回答").click()
    expect(option(0, 0)).to_have_attribute("aria-pressed", "true")
    option(1, 1).click()
    option(2, 0).click()
    expect(counter).to_have_text("已答 3/3 题")
    assert len(posts) == 1
    button(groups.nth(2), "自己填写").click()
    page.get_by_label("第 3 题的回答").fill(SUBTITLE)
    field.fill("甲" * 4000)
    expect(send).to_be_disabled()
    field.fill(NOTE)
    field.press("Enter")
    expect(field).to_have_value(NOTE + "\n")
    expect(send).to_be_enabled()
    for width in (1440, 320, 390):
        page.set_viewport_size({"width": width, "height": 900})
        expect(counter).to_have_text("已答 3/3 题")
        groups.first.scroll_into_view_if_needed()
        assert page.evaluate("""[document.documentElement,...document.querySelectorAll(
            '.panel-body,.chat-box,.project-answers,.project-questions')].every(e => e.scrollWidth <= e.clientWidth + 1)""")
        page.screenshot(path=out / f"answers-{width}.png")
    button(page, "展开对话").click()
    expect(counter).to_have_text("已答 3/3 题")
    page.screenshot(path=out / "expanded.png")
    assert len(posts) == 1, "Selection or typing sent a request"


def answer(page, url, note, posts, out):
    before = page.request.get(url).json()
    assert before["history"][-1]["exchangeId"] == note["id"]
    result = click_post(page, button(page, "发送"), url + "/runs")
    assert len(posts) == 2 and posts[1]["replyTo"] == note["id"]
    prompt = posts[1]["prompt"]
    questions = note["questions"]
    for text in (questions[0]["options"][0], questions[1]["options"][1], SUBTITLE, NOTE):
        assert text in prompt
    assert all(q["question"] in prompt for q in questions)
    expect(page.locator(".design-option[aria-pressed=true]")).to_have_count(0)
    after = page.request.get(url).json()
    assert after["versions"] == before["versions"] and after["files"] == before["files"]
    assert not after.get("deployment") and len(after["runs"]) == 1
    assert len(page.request.get(BASE + "/api/projects").json()["projects"]) == 1
    assert not any(line.get("exchangeId") == note["id"] for line in after["history"])
    if "proposal" in result:
        assert result["proposal"]["source"] == "llm" and result["proposal"]["model"] == expected_model()
        expect(page.get_by_role("region", name="待确认方案")).to_be_visible()
        expect(page.locator(".design-question")).to_have_count(0)
    else:
        assert result["exchange"]["questions"] and result["exchange"]["id"] != note["id"]
        expect(page.locator(".answer-progress")).to_contain_text("已答 0/")
    page.set_viewport_size({"width": 1440, "height": 960})
    page.screenshot(path=out / "after-send.png")
    return "proposal" if "proposal" in result else "follow-up"


def confirm(page, url, posts, out):
    page.reload(wait_until="networkidle")
    expect(page.locator(".design-question")).to_have_count(0)
    button(page, "应用到草稿").click()
    expect(page.locator(".version-card")).to_have_count(2, timeout=60000)
    state = page.request.get(url).json()
    assert len(posts) == 2 and not state.get("deployment") and not state.get("proposal")
    assert len(state["versions"]) == len(state["runs"]) == 2
    assert state["runs"][-1]["status"] == "ready"
    page.screenshot(path=out / "confirmed.png")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Calls the configured model and consumes model credits")
    parser.add_argument("--kind", choices=PROMPTS, required=True)
    parser.add_argument("--confirm", action="store_true", help="Apply the proposed edits to the private test draft")
    args = parser.parse_args()
    if not args.live or not __debug__:
        parser.error("This test requires --live and assertions enabled")
    if BASE not in {"http://127.0.0.1:3062", "http://127.0.0.1:3063"}:
        parser.error("Point ATOMS_BASE_URL at the isolated 3062 or 3063 QA service")
    out = Path(tempfile.mkdtemp(prefix="atoms-project-answers-"))
    print(out, flush=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 960})
        posts, errors = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: posts.append(r.post_data_json)
                if r.method == "POST" and r.url.endswith("/runs") else None)
        try:
            url = create(page, args.kind)
            note = ask(page, url, posts)
            choose(page, note, posts, out)
            outcome = answer(page, url, note, posts, out)
            if args.confirm:
                assert outcome == "proposal", "Further clarification needed. No automatic answer or retry."
                confirm(page, url, posts, out)
            assert not errors, errors
            print("PASS", args.kind, outcome, "one discussion, one reply", "V2" if args.confirm else "V1")
        finally:
            (out / "requests.json").write_text(json.dumps(posts, ensure_ascii=False, indent=2), encoding="utf-8")
            browser.close()


if __name__ == "__main__":
    main()
