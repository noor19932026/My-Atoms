"""Browser stages for test-p06-s5-game.mjs. Replays only the disposable local project."""
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"]
folder = Path(os.environ["ATOMS_DATA_DIR"])
origin = urlsplit(base)
assert origin.scheme == "http" and origin.hostname == "127.0.0.1" and origin.port
assert folder.name.startswith("atoms-p04-")
path = base + "/api/projects/" + os.environ["P06_GAME_PROJECT"]
slug = os.environ["P06_GAME_SLUG"]
public = base + "/p/" + slug
phase = sys.argv[1]
previous = int(os.environ["P06_GAME_FROM"])
assert previous in (1, 2)
assert phase in ("draft", "candidate", "visitors")


def button(root, name):
    return root.get_by_role("button", name=name, exact=True)


def play(page, game, revised, label, touch=False):
    root = game.locator("#root")
    def press(name):
        element = button(game, name)
        expect(element).to_be_visible()
        # Click where a player can see the control. Do not recenter overflow-hidden game layers.
        box = element.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        assert 0 < x < page.viewport_size["width"] and 0 < y < page.viewport_size["height"], name
        if touch:
            page.touchscreen.tap(x, y)
        else:
            page.mouse.click(x, y)

    def score(n):
        value = re.compile(r"得分\s*[：:]\s*" + str(n))
        expect(root).to_contain_text(value)
        expect(game.get_by_text(value).first).to_be_in_viewport()

    def restart():
        press("重新开始")
        score(0)
        # Some generated games reset to the ready state. Keep this discrepancy in the test report.
        if button(game, "开始游戏").is_visible():
            print("GAP", label, "restart cleared score but requires an additional start click", flush=True)
            assert previous == 1
            press("开始游戏")
        expect(button(game, "左跳")).to_be_visible()

    try:
        expect(game.get_by_text("星桥小跳", exact=True).first).to_be_visible()
        expect(button(game, "开始游戏")).to_be_visible()
        score(0)
        if revised:
            line = re.compile("路线[：:]\\s*左、右、左")
            expect(root).not_to_contain_text(line)
            press("查看路线")
            expect(root).to_contain_text(line)
            page.screenshot(path=folder / (label + "-hint.png"))
            press("收起路线")
            expect(root).not_to_contain_text(line)
            expect(button(game, "查看路线")).to_be_visible()
        else:
            expect(button(game, "查看路线")).to_have_count(0)
        press("开始游戏")
        press("左跳")
        score(1)
        press("暂停")
        expect(button(game, "继续")).to_be_visible()
        score(1)
        press("继续")
        press("右跳")
        score(2)
        press("左跳")
        score(3)
        expect(root).to_contain_text("闯关成功")
        page.screenshot(path=folder / (label + "-won.png"))
        restart()
        press("右跳")
        expect(root).to_contain_text("落水失败")
        score(0)
        restart()
        if touch:
            press("左跳")
        else:
            page.keyboard.press("ArrowLeft")
        score(1)
        if revised and not touch:
            page.wait_for_timeout(600)
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(600)
            if game.get_by_text("落水失败", exact=True).is_visible():
                print("GAP", label, "keyboard did not advance to second step", flush=True)
                page.screenshot(path=folder / (label + "-keyboard-loss.png"))
                assert previous == 1 or label == "before-v2", "键盘第二步仍失败"
            else:
                assert label != "before-v2", "旧版本无法复现键盘故障，停止重新生成"
                score(2)
                page.keyboard.press("ArrowLeft")
                score(3)
                expect(root).to_contain_text("闯关成功")
                print("PASS", label, "keyboard Left, Right, Left", flush=True)
        assert root.evaluate("el => el.ownerDocument.documentElement.scrollWidth <= el.ownerDocument.documentElement.clientWidth+1")
        print("PASS", label, "hint" if revised else "original", "start, 0-1, pause, continue, 2-3, win, restart, loss, restart, 1", flush=True)
    except Exception:
        page.screenshot(path=folder / (label + "-error.png"))
        print("FAIL", label, root.inner_text(timeout=3000)[:360], flush=True)
        raise


def check(browser):
    ctx = browser.new_context(viewport={"width": 1440, "height": 930})
    ctx.add_cookies([dict(name="atoms_author", value=os.environ["P06_GAME_AUTHOR"], url=base + "/")])
    current = ctx.request.get(path).json()
    page = ctx.new_page()
    page.set_default_timeout(14000)
    page.goto(base + "/w/" + slug, wait_until="networkidle")
    draft = page.frame_locator('iframe[title="应用预览"]')
    if phase == "draft":
        assert len(current["versions"]) == previous and not current["proposal"]
        assert bool(current["deployment"]) == (previous == 2)
        play(page, draft, previous == 2, "before-v2" if previous == 2 else "v1")
    elif phase == "candidate":
        pid = os.environ["P06_GAME_PROPOSAL"]
        target = path + "/proposals/" + pid
        if len(current["versions"]) == previous:
            assert current["proposal"]["id"] == pid
            if previous == 1:
                play(page, draft, False, "v1-check")
            newcomer = browser.new_context()
            assert newcomer.request.get(target + "/preview").status == 404
            assert newcomer.request.get(public).status == (200 if previous == 2 else 404)
            newcomer.close()
            card = page.get_by_role("region", name="待确认方案")
            button(card, "预览修改").click()
            modal = page.get_by_role("dialog", name=f"修改预览 · 基于 V{previous}")
            play(page, modal.frame_locator("iframe"), True, "trial")
            expect(button(draft, "查看路线")).to_have_count(1 if previous == 2 else 0)
            assert len(ctx.request.get(path).json()["versions"]) == previous
            confirm = modal.get_by_role("button", name=re.compile("^(确认试用结果并应用|应用到草稿)$"))
            with page.expect_response(lambda r: r.url == target and r.request.method == "POST") as pending:
                confirm.click()
            assert pending.value.ok
            expect(page.locator(".history-btn")).to_contain_text("版本 " + str(previous + 1), timeout=60000)
            expect(button(draft, "查看路线")).to_be_visible(timeout=60000)
        play(page, draft, True, "v" + str(previous + 1))
        saved = ctx.request.get(path).json()
        assert len(saved["versions"]) == previous + 1 and not saved["proposal"]
        assert bool(saved["deployment"]) == (previous == 2)
        if previous == 2:
            assert saved["project"]["publishedVersionId"] == saved["versions"][1]["id"]
        assert ctx.request.get(target + "/preview").status == 404
    else:
        assert len(current["versions"]) == previous + 1
        if current["project"].get("publishedVersionId") != current["versions"][0]["id"]:
            with page.expect_response(lambda r: r.url == path + "/publish" and r.request.method == "POST") as done:
                button(page, "发布草稿").click()
            assert done.value.ok and done.value.json()["versionId"] == current["versions"][0]["id"]
        saved = ctx.request.get(path).json()
        assert saved["project"]["publishedVersionId"] == current["versions"][0]["id"]
        for w, h in [(1280, 850), (390, 844)]:
            touch = w < 500
            visitor = browser.new_context(viewport={"width": w, "height": h}, has_touch=touch, is_mobile=touch)
            assert visitor.request.get(path).status == 404
            assert visitor.request.get(base + "/api/preview/" + os.environ["P06_GAME_PROJECT"]).status == 404
            guest = visitor.new_page()
            guest.set_default_timeout(12000)
            assert guest.goto(public, wait_until="networkidle").ok
            play(guest, guest, True, "guest-" + str(w), touch)
            visitor.close()
    ctx.close()


with sync_playwright() as pw:
    app = pw.chromium.launch()
    try:
        check(app)
    finally:
        app.close()
