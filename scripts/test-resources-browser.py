"""Exercise built-in works through Templates. No build, publish or model calls."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
screens = os.environ.get("ATOMS_UI_SCREENSHOTS")


def capture(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / (name + ".png")))


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def open_link(page, locator):
    with page.expect_popup() as popup:
        locator.click()
    new = popup.value
    new.wait_for_load_state("networkidle")
    return new


def open_beside(page):
    return open_link(page, page.get_by_role("link", name="独立打开"))


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        ctx = browser.new_context(viewport={"width": 1440, "height": 970})
        ctx.set_default_timeout(12000)
        errors, writes = [], []
        ctx.on("page", lambda tab: tab.on("pageerror", lambda e: errors.append(str(e))))
        ctx.on("request", lambda req: writes.append(req.url) if req.method == "POST" and "/api/" in req.url else None)
        shelf = ctx.new_page()
        shelf.goto(base + "/templates", wait_until="networkidle")
        expect(shelf.locator(".example-card")).to_have_count(9)
        capture(shelf, "templates")
        button(shelf, "游戏").click()
        game = open_link(shelf, shelf.locator(".example-card"))
        expect(game).to_have_url(base + "/templates/2048")
        game.keyboard.press("ArrowLeft")
        expect(game.locator("[data-score]")).to_have_text("4")
        button(game, "撤销一步").click()
        expect(game.locator("[data-score]")).to_have_text("0")
        button(game, "向右").click()
        expect(game.locator("[data-score]")).to_have_text("4")
        for key in ["w", "a", "s", "a", "w", "d"] * 5:
            game.keyboard.press(key)
        before = game.locator(".number-board span").all_text_contents()
        game.reload(wait_until="networkidle")
        assert game.locator(".number-board span").all_text_contents() == before
        button(game, "收藏作品").click()
        capture(game, "merge-detail")
        full = open_beside(game)
        expect(full).to_have_url(base + "/templates/2048/play")
        assert full.locator(".number-board span").all_text_contents() == before
        capture(full, "merge-play")
        button(full, "新游戏").click()
        expect(game.locator("[data-score]")).to_have_text("0")
        full.set_viewport_size({"width": 390, "height": 844})
        board = full.locator(".number-board").bounding_box()
        full.mouse.move(board["x"] + 160, board["y"] + 75)
        full.mouse.down()
        full.mouse.move(board["x"] + 30, board["y"] + 75, steps=4)
        full.mouse.up()
        expect(full.locator("[data-score]")).to_have_text("4")
        expect(game.locator("[data-score]")).to_have_text("4")
        assert full.evaluate("document.documentElement.scrollWidth <= innerWidth")
        full.close()
        game.close()
        button(shelf, "全部").click()
        button(shelf, "已收藏").click()
        expect(shelf.locator(".example-card")).to_have_count(1)
        button(shelf, "已收藏").click()
        print("PASS 游戏移动、合并计分、撤销、重开、拖动、刷新、收藏与独立页同步")
        cards = shelf.locator("a.example-card")
        for i in range(1, 9):
            app = open_link(shelf, cards.nth(i))
            if app.url.endswith("/shop"):
                capture(app, "shop-detail")
            tabs = app.locator(".trial-tabs button")
            for tab in tabs.all():
                tab.click()
                count = app.locator("tbody tr").count()
                app.locator(".trial-toolbar button").click()
                form = app.get_by_role("dialog")
                for j, field in enumerate(form.locator("input").all()):
                    field.fill("12" if field.get_attribute("type") == "number" else "体验样例" + str(j))
                button(form, "保存").click()
                expect(app.locator("tbody tr")).to_have_count(count + 1)
                button(app, "编辑").first.click()
                form.locator("input").first.fill("已修改")
                button(form, "保存").click()
                expect(app.get_by_text("已修改", exact=True)).to_be_visible()
                if app.url.endswith("/shop") and tab.inner_text() == "商品":
                    other = open_beside(app)
                    expect(other.get_by_text("已修改", exact=True)).to_be_visible()
                    other.reload(wait_until="networkidle")
                    expect(other.get_by_text("已修改", exact=True)).to_be_visible()
                    other.close()
                button(app, "删除").first.click()
                button(form, "确认删除").click()
                expect(app.locator("tbody tr")).to_have_count(count)
                button(app, "重置示例").click()
                button(form, "确认重置").click()
                expect(app.get_by_text("已重置示例")).to_be_visible()
            app.set_viewport_size({"width": 390, "height": 844})
            assert app.evaluate("document.documentElement.scrollWidth <= innerWidth"), app.url
            if app.url.endswith("/gym"):
                capture(app, "mobile-trial")
            app.close()
        button(shelf, "自定义模板").click()
        shelf.locator(".example-card").first.click()
        original = open_link(shelf, shelf.get_by_role("link", name="体验原应用"))
        expect(original.locator(".trial-table")).to_be_visible()
        original.close()
        assert not errors, errors
        assert not writes, writes
        print("PASS 8 个作品、11 个数据模块的增改删、重置、独立页同步、窄屏布局与零 API 写入")
    finally:
        browser.close()
