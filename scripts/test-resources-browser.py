"""An empty community must not contain built-in projects or runnable samples."""
import os
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost", "::1"}
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    try:
        page = browser.new_page()
        page.set_default_timeout(8000)
        writes, errors = [], []
        page.on("request", lambda r: writes.append(r.url) if r.method == "POST" and "/api/" in r.url else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        for path in ["/templates", "/templates/2048", "/templates/2048/play"]:
            assert page.request.get(base + path).status == 404, path
        for key in ("projects", "resources"):
            result = page.request.get(base + "/api/" + key)
            assert result.ok and result.json()[key] == [], key
        for width in (1366, 390):
            page.set_viewport_size({"width": width, "height": 844})
            page.goto(base + "/resources", wait_until="networkidle")
            expect(page.get_by_text("还没有公开作品", exact=True)).to_be_visible()
            expect(page.locator('.work-card,.example-card,a[href^="/templates"]')).to_have_count(0)
            with page.expect_response("**/api/resources") as response:
                page.get_by_role("button", name="刷新作品").click()
            assert response.value.json()["resources"] == []
            expect(page.locator(".community-empty")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors and not writes, (errors, writes)
        print("PASS 无内置作品，已移除模板路由，空目录刷新与移动端检查通过")
    finally:
        browser.close()
