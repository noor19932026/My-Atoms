"""Explicit opt-in. Creates and publishes a synthetic local project using the configured AI."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"localhost", "127.0.0.1"}
shots = os.getenv("ATOMS_TEST_SCREENSHOTS")


def shot(page, name):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(shots) / f"ai-{name}.png"), animations="disabled")


def button(page, label):
    return page.get_by_role("button", name=label, exact=True)


def check_step(app, step):
    button(app, "记一笔").click()
    expect(app.get_by_text(str(step), exact=True)).to_be_visible()
    button(app, "记一笔").click()
    expect(app.get_by_text(str(2 * step), exact=True)).to_be_visible()
    button(app, "归零").click()
    expect(app.get_by_text("0", exact=True)).to_be_visible()


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 960})
        page.goto(base, wait_until="networkidle")
        expect(page.locator(".engine")).to_contain_text("已配置")
        prompt = ("做一个中文的极简计数工具，标题「七步」，奶油白背景，靛蓝色大号数字独立显示，初始 0。"
                  "两个按钮的文字必须分别为「记一笔」和「归零」。记一笔每次加 7，归零回到 0。"
                  "只需这两项操作，无其他数值，手机适配。")
        page.get_by_label("应用需求").fill(prompt)
        with page.expect_response("**/api/projects") as first:
            button(page, "开始生成 →").click()
        project = base + "/api/projects/" + first.value.json()["project"]["id"]
        page.wait_for_url("**/w/*")
        expect(page.locator(".version-card")).to_have_count(1, timeout=350000)
        before = page.request.get(project).json()
        assert before["runs"][0]["source"] == "llm"
        assert not before["project"]["spec"]["web"].get("template")
        frame = page.frame_locator('iframe[title="应用预览"]')
        check_step(frame, 7)
        shot(page, "first")
        print("PASS 真实模型经首页生成未预置应用，0 → 7 → 14 → 0", flush=True)
        edit = "把每次加 7 改成每次加 9，标题改为「九步」，保留「记一笔」和「归零」两个按钮的原文字与归零功能。"
        page.get_by_label("项目对话").fill(edit)
        button(page, "发送 ⏎").click()
        card = page.get_by_role("region", name="待确认方案")
        expect(card).to_contain_text(edit, timeout=350000)
        expect(page.locator(".version-card")).to_have_count(1)
        check_step(frame, 7)
        shot(page, "review")
        button(card, "应用到草稿").click()
        expect(page.locator(".version-card")).to_have_count(2, timeout=20000)
        expect(frame.locator("#root")).to_contain_text("九步")
        after = page.request.get(project).json()
        assert after["runs"][-1]["source"] == "llm"
        assert after["files"]["src/App.tsx"] != before["files"]["src/App.tsx"]
        check_step(frame, 9)
        shot(page, "revised")
        with page.expect_response("**/publish") as publishing:
            button(page, "发布草稿").click()
        url = base + publishing.value.json()["url"]
        guest = browser.new_page(viewport={"width": 390, "height": 844})
        guest.goto(url)
        expect(guest.locator("#root")).to_contain_text("九步")
        check_step(guest, 9)
        shot(guest, "visitor")
        print("PASS 确认前保持 7，确认后与独立访客均为 0 → 9 → 18 → 0", url, flush=True)
    finally:
        browser.close()
