"""Verify the real model-disabled UI and saved previews in test-m1's temporary server."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"localhost", "127.0.0.1", "::1"}
assert os.environ["ATOMS_LLM_DISABLED"] == "1"
author = os.environ["ATOMS_M1_AUTHOR"]
expect.set_options(timeout=10000)


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def read(page, path):
    response = page.request.get(base + path)
    assert response.status == 200, (path, response.status)
    return response.json()


def check_disabled(page, width):
    page.set_viewport_size({"width": width, "height": 844})
    page.goto(base, wait_until="networkidle")
    expect(page.locator(".offline-note")).to_contain_text("模型未配置")
    expect(button(page, "直接开发")).to_have_attribute("aria-pressed", "true")
    box = page.get_by_label("应用需求")
    direct = "做一个可以重置的计数器"
    idea = "我还没有想好玩法，先讨论"
    for mode, prompt, submit in [
        ("直接开发", direct, "开始生成 →"),
        ("需求讨论", idea, "开始讨论"),
    ]:
        button(page, mode).click()
        expect(button(page, mode)).to_have_attribute("aria-pressed", "true")
        box.fill(prompt)
        expect(button(page, submit)).to_be_disabled()
        box.press("Control+Enter")
        expect(box).to_have_value(prompt)
        expect(page.locator(".offline-note")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    button(page, "直接开发").click()
    expect(box).to_have_value(direct)
    expect(page).to_have_url(base + "/")
    expect(page.locator('a[href^="/templates"]')).to_have_count(0)
    expect(page.locator(".web-starters,.data-starters")).to_have_count(0)


def check_previous(page, visitor, old):
    # The saved artifact is built by the compiler test before starting this service.
    page.set_viewport_size({"width": 1440, "height": 940})
    page.goto(base + "/w/" + old["slug"], wait_until="networkidle")
    expect(page.get_by_label("项目对话")).to_be_disabled()
    expect(page.locator(".composer-row")).to_contain_text("未配置模型")
    frame = page.frame_locator('iframe[title="应用预览"]')
    frame.get_by_role("button", name="计数 0").click()
    expect(frame.get_by_role("button", name="计数 1")).to_be_visible()
    assert visitor.request.get(base + "/api/preview/" + old["id"]).status == 404
    visitor.goto(base + "/p/" + old["slug"], wait_until="networkidle")
    button(visitor, "计数 0").click()
    expect(button(visitor, "计数 1")).to_be_visible()
    assert visitor.evaluate("typeof window.__ATOMS__") == "undefined"


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    try:
        ctx = browser.new_context()
        ctx.add_cookies([{"name": "atoms_author", "value": author, "url": base + "/"}])
        main, stranger = ctx.new_page(), browser.new_page()
        errors, writes = [], []
        for tab in (main, stranger):
            tab.set_default_timeout(12000)
            tab.on("pageerror", lambda error: errors.append(str(error)))
            tab.on("request", lambda req: writes.append(urlsplit(req.url).path)
                   if req.method == "POST" and urlsplit(req.url).path.startswith(("/api/projects", "/api/design-sessions"))
                   else None)
        before = read(main, "/api/projects")
        assert len(before["projects"]) == 2
        assert not read(main, "/api/design-sessions")["sessions"]
        for width in (1440, 390):
            check_disabled(main, width)
        assert not writes, writes
        print("PASS 桌面和手机清楚提示模型未配置，直接开发和需求讨论均不可提交，快捷键不绕过限制", flush=True)
        web = next(p for p in before["projects"] if p["spec"].get("web"))
        check_previous(main, stranger, web)
        assert read(main, "/api/projects") == before
        assert not read(main, "/api/design-sessions")["sessions"]
        assert not writes, writes
        assert not errors, errors
        print("PASS 无模型仍可操作已存 Web 草稿和独立访客发布页，无新建或迭代请求", flush=True)
    finally:
        browser.close()
