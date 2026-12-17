"""Paid only on an explicitly selected local QA instance. No publication or project creation."""
import sys
import json
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

if sys.argv[1:] != ["--live"] or not __debug__:
    raise SystemExit("仅在 3060 隔离服务中使用 --live，调用百炼产生费用。")
base = "http://127.0.0.1:3060"
folder = Path(tempfile.mkdtemp(prefix="atoms-research-"))
print(folder, flush=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1350, "height": 940})
    page.goto(base, wait_until="networkidle")
    assert not page.request.get(base + "/api/projects").json()["projects"]
    page.set_default_timeout(7000)
    research = page.get_by_role("button", name="联网调研", exact=True)
    modal = page.get_by_role("dialog", name="联网调研")
    research.click()
    modal.get_by_label("调研方式").select_option("off")
    expect(modal.get_by_text("已关闭调研", exact=False)).to_be_visible()
    modal.get_by_label("调研方式").select_option("auto")
    results = []
    try:
        for mode, query, label in [
            ("search", "联网搜索 Playwright Python 截取完整网页的参数，优先官方来源", "联网搜索"),
            ("read", "读取 https://playwright.dev/python/docs/screenshots 总结标题和主要参数", "读取网页"),
            ("screen", "分析 https://playwright.dev/python/docs/screenshots 的布局、配色、移动端差异", "截图分析"),
        ]:
            if mode != "search":
                modal.get_by_text("清空", exact=True).click()
            modal.locator("textarea").fill(query)
            if mode == "screen":
                modal.get_by_label("截图范围").select_option("both")
            with page.expect_response("**/api/research", timeout=55000) as event:
                modal.get_by_text("开始" + label, exact=True).click()
            response = event.value
            assert response.ok
            modal.locator("article, [role=alert]").first.wait_for(timeout=55000)
            assert not modal.locator("[role=alert]").count(), modal.inner_text()
            report = modal.locator("article")
            text = report.inner_text()
            sources = report.locator("a").evaluate_all("links => links.map(link => link.href)")
            print(mode, text[:210], sources[:1], flush=True)
            results.append({"mode": mode, "report": text, "sources": sources})
            assert label in text and "估算 ¥" in text and sources
            if mode == "search":
                assert "搜索 0 次" not in text and "full_page" in text
            if mode == "read":
                assert "抓取 0 次" not in text and "playwright.dev/python/docs/screenshots" in sources[0]
            if mode == "screen":
                expect(modal.locator("article img")).to_have_count(2)
            expect(modal.locator("article a").first).to_have_attribute("href", sources[0])
            modal.locator("article").screenshot(path=folder / (mode + ".png"))
        modal.get_by_text("同时附上截图").click()
        expect(page.locator(".file-strip img")).to_have_count(2)
        expect(page.locator(".file-strip")).to_contain_text("联网调研.md")
        page.set_viewport_size({"width": 390, "height": 844})
        page.screenshot(path=folder / "mobile.png")
        assert page.evaluate("document.documentElement.scrollWidth") <= 390
        print("PASS 引用图文、来源和手机布局")
    finally:
        (folder / "usage.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf8")
        page.screenshot(path=folder / "last.png")
        browser.close()
