"""Browser checks against the disposable instance started by test-invite.mjs."""
import os
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"]
assert urlsplit(base).hostname == "127.0.0.1"
slug = os.environ["TEST_SLUG"]
code = sys.stdin.read()
shots = Path(tempfile.mkdtemp(prefix="atoms-invite-ui-"))
print("UI", shots, flush=True)

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width in [1440, 360]:
        ctx = browser.new_context(viewport={"width": width, "height": 860})
        page = ctx.new_page()
        page.set_default_timeout(8000)
        def button(label):
            return page.get_by_role("button", name=label, exact=True)
        def visit(path):
            page.goto(base + path, wait_until="networkidle")
        def click_reload(label):
            with page.expect_navigation(wait_until="networkidle"):
                button(label).click()
        visit("")
        expect(button("输入邀请码")).to_be_visible()
        expect(page.locator("textarea")).to_have_count(0)
        page.screenshot(path=shots / f"home-{width}.png")
        button("输入邀请码").click()
        box = page.get_by_label("邀请码", exact=True)
        box.fill("wrong")
        button("验证并开启编辑").click()
        expect(page.locator(".invite-form").get_by_role("alert")).to_contain_text("无效")
        button("取消").click()
        visit("/projects")
        expect(page.locator(".project-card").first).to_be_visible()
        expect(page.locator(".project-share")).to_have_count(0)
        visit("/w/" + slug + "?share=1")
        expect(button("输入邀请码")).to_be_visible()
        expect(page.locator(".composer")).to_have_count(0)
        expect(page.locator(".share-btn, .publish-btn")).to_have_count(0)
        expect(page.locator(".preview-slot iframe")).to_be_visible()
        page.screenshot(path=shots / f"workspace-{width}.png")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        button("输入邀请码").click()
        box.fill(code)
        click_reload("验证并开启编辑")
        expect(page.locator(".composer")).to_be_visible()
        expect(page.locator(".publish-btn")).to_be_visible()
        visit("")
        expect(button("退出编辑")).to_be_visible()
        button("退出编辑").click()
        click_reload("确认退出")
        expect(button("输入邀请码")).to_be_visible()
        assert not any(c["name"] == "atoms_edit" for c in ctx.cookies())
        ctx.close()
        print("PASS", width, "home, project, preview, verification and logout", flush=True)
    browser.close()
