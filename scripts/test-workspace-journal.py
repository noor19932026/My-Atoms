"""Only disposable loopback projects created by the parent harness."""
import json
import sys
from playwright.sync_api import sync_playwright, expect

data = json.load(sys.stdin)
assert data["base"].startswith("http://127.0.0.1:")
with sync_playwright() as api:
    browser = api.chromium.launch()
    page = browser.new_page(viewport={"width": 1280, "height": 820})
    page.context.add_cookies([dict(name="atoms_author",value=data["raw"],url=data["base"])])
    page.goto(data["base"]+"/w/"+data["slug"])
    for width in [1280,390]:
        page.set_viewport_size({"width":width,"height":820})
        page.reload()
        expect(page.locator(".chat")).to_contain_text("改标题")
        expect(page.locator(".chat")).to_contain_text("草稿已变化")
    if data["live"]:
        page.set_viewport_size({"width":1280,"height":820})
        page.reload(wait_until="networkidle")
        editor = page.locator(".composer-row textarea, .composer textarea").first
        editor.fill("水一般多少度结冰？")
        editor.press("Enter")
        expect(page.locator("[data-turn-progress]")).to_contain_text("已发送", timeout=10000)
        expect(page.locator(".chat")).to_contain_text("通用说明",timeout=20000)
        expect(page.locator("[data-turn-progress]")).to_have_count(0,timeout=20000)
        page.reload()
        expect(page.locator(".chat")).to_contain_text("水一般多少度结冰")
    print("PASS 失败对话刷新后仍在，桌面和窄屏历史可读取", data["live"])
    browser.close()
