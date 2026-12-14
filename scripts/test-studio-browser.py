"""Exercise the studio shell against an isolated local, offline build."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost", "::1"}
screens = os.getenv("ATOMS_UI_SCREENSHOTS")


def shot(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / (name + ".png")))


def fits(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


with sync_playwright() as p:
    browser = p.chromium.launch()
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 960})
        page.set_default_timeout(10000)
        errors, writes = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: writes.append(r.url) if r.method == "POST" and "/api/" in r.url else None)
        page.goto(base, wait_until="networkidle")
        shot(page, "home")
        nav = page.get_by_role("navigation", name="主导航")
        prompt = page.get_by_role("textbox", name="应用需求")
        prompt.fill("管理我的课程")
        repository = "https://github.com/noor19932026/My-Atoms"
        page.context.route(repository, lambda route: route.fulfill(body="My-Atoms source"))
        button(page, "使用帮助").click()
        workspace = page.get_by_role("dialog", name="个人工作区")
        source = workspace.get_by_role("link", name="查看 GitHub 源码")
        expect(source).to_have_attribute("href", repository)
        with page.expect_popup() as opened:
            source.press("Enter")
        opened.value.wait_for_url(repository)
        assert opened.value.evaluate("window.opener === null")
        opened.value.close()
        page.keyboard.press("Escape")
        expect(workspace).to_have_count(0)
        expect(prompt).to_have_value("管理我的课程")
        button(page, "整理需求").click()
        page.get_by_placeholder("用户角色和使用场景").fill("授课老师")
        button(page, "填入输入框").click()
        expect(prompt).to_have_value("管理我的课程\n使用者：授课老师")
        nav.get_by_text("我的项目").click()
        expect(page.get_by_text("创建你的第一个应用")).to_be_visible()
        nav.get_by_text("首页").click()
        expect(prompt).to_have_value("管理我的课程\n使用者：授课老师")
        button(page, "收起侧栏").click()
        expect(nav).to_be_hidden()
        button(page, "展开侧栏").click()
        nav.get_by_text("资源库").click()
        expect(page.locator(".community-empty")).to_be_visible()
        expect(nav.get_by_text("模板", exact=True)).to_have_count(0)
        expect(page.locator(".work-card,.example-card")).to_have_count(0)
        shot(page, "empty-community")
        fits(page)
        nav.get_by_text("首页").click()
        expect(prompt).to_have_value("管理我的课程\n使用者：授课老师")
        button(page, "需求讨论").click()
        prompt.fill("先讨论游戏玩法")
        button(page, "直接开发").click()
        expect(prompt).to_have_value("管理我的课程\n使用者：授课老师")
        button(page, "需求讨论").click()
        expect(prompt).to_have_value("先讨论游戏玩法")
        page.set_viewport_size({"width": 390, "height": 844})
        fits(page)
        page.get_by_title("查看当前工作区说明").click()
        expect(source).to_be_visible()
        workspace.get_by_role("button", name="关闭", exact=True).click()
        other = browser.new_page()
        other.goto(base + "/projects", wait_until="networkidle")
        expect(other.get_by_text("创建你的第一个应用")).to_be_visible()
        expect(other.locator(".project-card,.recent a")).to_have_count(0)
        assert not writes, writes
        assert not errors, errors
        print("PASS 首页两种输入独立、空资源库、空项目与新访客隔离")
    finally:
        browser.close()
