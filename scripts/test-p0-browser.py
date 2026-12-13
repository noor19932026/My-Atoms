"""Run from test-m1.mjs against a temporary offline instance."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"]
evidence = os.getenv("ATOMS_TEST_SCREENSHOTS")


def capture(page, name):
    if evidence:
        page.screenshot(path=str(Path(evidence) / (name + ".png")))


def register(app, value):
    app.get_by_placeholder("请输入客户姓名").fill(value)
    app.locator("select").first.select_option(index=1)
    app.locator('input[type="date"]').fill("2026-12-13")
    app.get_by_role("button", name="保存").click()
    expect(app.get_by_text(value, exact=True)).to_be_visible()


with sync_playwright() as p:
    browser = p.chromium.launch()
    try:
        author = browser.new_context(viewport={"width": 1152, "height": 850})
        page = author.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base, wait_until="networkidle")
        capture(page, "home")
        page.get_by_role("button", name="健身房预约").click()
        expect(page.locator("textarea")).to_have_value("做一个健身房预约系统，包含预约记录和会员管理")
        page.get_by_text("开始生成 →").click()
        page.wait_for_url("**/w/*")
        frame = page.frame_locator("iframe")
        expect(frame.get_by_text("最近动态", exact=True)).to_be_visible()
        expect(page.get_by_text("版本 1 ▾")).to_be_visible()
        frame.get_by_role("button", name="新增第一条预约记录").click()
        register(frame, "预约甲")
        page.get_by_text("手机", exact=True).click()
        assert page.locator("iframe").bounding_box()["width"] <= 390
        frame.get_by_text("编辑", exact=True).click()
        register(frame, "预约乙")
        frame.get_by_placeholder("搜索记录").fill("不存在")
        expect(frame.get_by_text("没有匹配的记录")).to_be_visible()
        frame.get_by_text("清除搜索").click()
        page.reload(wait_until="networkidle")
        frame.get_by_text("预约记录", exact=True).first.click()
        expect(frame.get_by_text("预约乙", exact=True)).to_be_visible()
        expect(page.get_by_text("编译通过", exact=True)).to_be_visible()
        page.get_by_text("查看字段", exact=True).click()
        expect(page.get_by_label("项目对话")).to_have_value("这个应用有哪些字段？")
        page.get_by_text("发送 ⏎", exact=True).click()
        expect(page.get_by_text("* 为必填字段。", exact=False)).to_be_visible()
        expect(page.get_by_text("版本 1 ▾")).to_be_visible()
        with page.expect_response("**/publish") as post:
            page.get_by_text("发布草稿").click()
        live = post.value.json()["url"]
        page.get_by_placeholder("继续描述", exact=False).fill("加一个来源字段")
        page.get_by_text("发送 ⏎").click()
        expect(page.get_by_text("加到哪个模块", exact=False)).to_be_visible()
        page.reload(wait_until="networkidle")
        member = page.get_by_role("button", name="会员", exact=True)
        member.click()
        expect(member).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".proposal-card")).to_have_count(0)
        page.get_by_role("button", name="发送", exact=True).click()
        expect(page.get_by_text("会员 · 来源", exact=True)).to_be_visible()
        expect(page.get_by_text("草稿 V1 · 线上 V1")).to_be_visible()
        page.reload(wait_until="networkidle")
        page.get_by_role("button", name="应用到草稿").click()
        expect(page.get_by_text("会员新增 来源", exact=False)).to_be_visible()
        expect(page.get_by_text("草稿 V2 · 线上 V1")).to_be_visible()
        frame.get_by_text("会员", exact=True).first.click()
        frame.get_by_text("+ 新增会员").click()
        expect(frame.get_by_placeholder("请输入来源")).to_be_visible()
        capture(page, "workspace")
        page.get_by_text("放大 ↗", exact=True).click()
        expect(page.locator(".ws-left")).to_be_hidden()
        page.get_by_text("退出放大", exact=True).click()
        page.get_by_text("代码", exact=True).click()
        expect(page.get_by_role("button", name="App.tsx", exact=False)).to_be_visible()
        page.get_by_text("预览", exact=True).click()
        visit = browser.new_context(viewport={"width": 390, "height": 844}).new_page()
        visit.set_default_timeout(8000)
        visit.on("pageerror", lambda error: errors.append(str(error)))
        visit.goto(base + live, wait_until="networkidle")
        visit.get_by_text("会员", exact=True).first.click()
        visit.get_by_text("+ 新增会员").click()
        expect(visit.get_by_placeholder("请输入来源")).to_have_count(0)
        visit.get_by_text("预约记录", exact=True).first.click()
        expect(visit.get_by_text("预约乙")).to_have_count(0)
        visit.get_by_text("+ 新增预约记录").click()
        register(visit, "访客一")
        visit.reload(wait_until="networkidle")
        visit.get_by_text("预约记录", exact=True).first.click()
        expect(visit.get_by_text("访客一", exact=True)).to_be_visible()
        assert visit.evaluate("document.documentElement.scrollWidth") <= 390
        capture(visit, "visitor")
        visit.once("dialog", lambda dialog: dialog.accept())
        visit.get_by_text("删除", exact=True).click()
        expect(visit.get_by_text("访客一", exact=True)).to_have_count(0)
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth") <= 390
        expect(frame.get_by_role("button", name="会员", exact=False)).to_be_visible()
        capture(page, "mobile")
        assert not errors, errors
        print("PASS 1152 工作台、390 访客、搜索编辑删除、问答澄清刷新、版本差异与代码视图")
    finally:
        browser.close()
