"""Use a fresh local offline instance. Also run with each optional feature disabled."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost"}
screens = os.getenv("ATOMS_UI_SCREENSHOTS")
compare = os.getenv("ATOMS_DISABLE_COMPARE") != "1"
diagnostics = os.getenv("ATOMS_DISABLE_DIAGNOSTICS") != "1"


def shot(page, name):
    if screens and compare and diagnostics:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / (name + ".png")))


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def assert_tools(page):
    expect(button(page.locator(".tool-list"), "对比")).to_have_count(int(compare))
    expect(button(page.locator(".tool-list"), "诊断")).to_have_count(int(diagnostics))


def unchanged(before, after):
    for key in ["project", "versions", "balance", "deployment", "runs", "diagnostics", "history"]:
        assert before.get(key) == after.get(key), key


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 940})
        page.set_default_timeout(15000)
        errors, writes, calls = [], [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: calls.append(urlsplit(r.url).path))
        page.on("request", lambda r: writes.append(r.url) if r.method in ["POST", "PATCH", "DELETE"] else None)
        page.goto(base, wait_until="networkidle")
        button(page, "健身房预约").click()
        button(page, "开始生成 →").click()
        page.wait_for_url("**/w/*")
        expect(page.locator(".version-card")).to_have_count(1)
        project = base + page.locator(".export-btn").get_attribute("href").removesuffix("/export")
        assert_tools(page)
        button(page, "发布草稿").click()
        expect(button(page, "已发布")).to_be_visible()
        page.get_by_label("项目对话").fill("给会员加一个可选生日字段")
        button(page, "发送 ⏎").click()
        button(page, "应用到草稿").click()
        expect(page.locator(".version-card")).to_have_count(2)
        draft = page.frame_locator('iframe[title="应用预览"]')
        draft.get_by_text("会员", exact=True).first.click()
        draft.get_by_text("+ 新增会员").click()
        draft.get_by_placeholder("请输入姓名").fill("体验会员")
        draft.get_by_placeholder("请输入手机号").fill("123")
        draft.locator('input[type="date"]').fill("2000-01-20")
        button(draft, "保存").click()
        expect(draft.get_by_text("2000-01-20", exact=True)).to_be_visible()
        data = page.request.get(project).json()
        assert data["capabilities"] == {"compare": compare, "diagnostics": diagnostics}
        assert_tools(page)
        path = project + "/versions/" + data["versions"][-1]["id"] + "/preview"
        other = browser.new_context()
        assert other.request.get(path).status == 404
        other.close()
        writes.clear()
        old = page.locator(".version-card").first
        if compare:
            button(old, "只读预览 V1").click()
        else:
            expect(old).not_to_contain_text("对比")
            old.locator("button").first.click()
        modal = page.get_by_role("dialog", name="历史版本 V1 · 只读预览")
        expect(modal).to_be_visible()
        previous = modal.frame_locator("iframe")
        expect(modal.locator("iframe")).to_have_attribute("sandbox", "allow-scripts")
        previous.get_by_text("会员", exact=True).first.click()
        expect(previous.get_by_text("体验会员", exact=True)).to_be_visible()
        expect(previous.get_by_text("生日", exact=True)).not_to_be_visible()
        expect(previous.get_by_text("2000-01-20")).not_to_be_visible()
        for name in ("编辑", "删除", "+ 新增会员"):
            expect(previous.get_by_text(name, exact=True)).not_to_be_visible()
        shot(page, "history-preview")
        button(modal, "手机").click()
        assert modal.locator("iframe").bounding_box()["width"] <= 390
        button(modal, "返回版本历史").click()
        menu = page.get_by_role("dialog", name="版本历史")
        expect(button(menu, "对比")).to_have_count(int(compare))
        page.set_viewport_size({"width": 390, "height": 844})
        button(menu, "只读预览").click()
        expect(previous.get_by_text("最近动态", exact=True)).to_be_visible()
        assert modal.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        shot(page, "history-mobile")
        button(modal, "返回工作台").click()
        expect(modal).to_have_count(0)
        expect(draft.get_by_text("2000-01-20", exact=True)).to_be_visible()
        unchanged(data, page.request.get(project).json())
        assert not writes, writes
        assert calls.count(urlsplit(path).path) == 2
        print("PASS 版本卡及历史菜单、只读字段投影、作者隔离、保留草稿操作位置、历史浏览零写入", flush=True)

        # Trigger genuine draft validation. When diagnostics are off, neither
        # the report request nor the jump to diagnostics should be available.
        page.set_viewport_size({"width": 1280, "height": 870})
        draft.get_by_text("编辑", exact=True).click()
        draft.get_by_placeholder("请输入手机号").fill("x" * 2001)
        button(draft, "保存").click()
        expect(page.locator(".frame-wrap").get_by_text("数据请求失败", exact=True)).to_be_visible()
        expect(button(page, "查看诊断")).to_have_count(int(diagnostics))
        if diagnostics:
            button(page, "查看诊断").click()
            expect(page.get_by_role("heading", name="表单校验未通过")).to_be_visible()
            if compare:
                expect(button(page, "对比最近版本").first).to_be_visible()
            else:
                expect(button(page, "对比最近版本")).to_have_count(0)
        else:
            assert not any(url.endswith("/diagnostics") for url in calls), calls
        if not compare:
            assert not any(url.endswith("/compare") for url in calls), calls
        page.reload(wait_until="networkidle")
        assert_tools(page)
        assert not errors, errors
        print("PASS SSR、项目刷新、诊断上报和入口，compare=%s diagnostics=%s" % (compare, diagnostics))
    finally:
        browser.close()
