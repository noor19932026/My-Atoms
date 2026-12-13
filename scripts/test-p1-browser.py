"""Browser regression for author review, version comparison and preview diagnostics."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"]
evidence = os.getenv("ATOMS_P1_SCREENSHOTS")


def capture(page, name):
    if evidence:
        page.screenshot(path=str(Path(evidence) / (name + ".png")))


with sync_playwright() as p:
    browser = p.chromium.launch()
    try:
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base, wait_until="networkidle")
        page.get_by_role("button", name="健身房预约").click()
        page.get_by_text("开始生成 →").click()
        page.wait_for_url("**/w/*")
        frame = page.frame_locator("iframe")
        frame.get_by_text("会员", exact=True).first.click()
        frame.get_by_text("+ 新增会员").click()
        frame.get_by_placeholder("请输入姓名").fill("体验会员")
        frame.get_by_placeholder("请输入手机号").fill("123")
        frame.get_by_text("保存", exact=True).click()
        expect(frame.get_by_text("体验会员", exact=True)).to_be_visible()
        composer = page.get_by_role("textbox", name="项目对话")

        def send(text):
            composer.fill(text)
            page.get_by_text("发送 ⏎").click()

        send("删除会员手机号")
        card = page.get_by_role("region", name="待确认方案")
        expect(card.get_by_text("1 条有值", exact=False)).to_be_visible()
        expect(page.get_by_text("版本 1 ▾")).to_be_visible()
        capture(page, "review")
        card.get_by_text("调整方案").click()
        expect(composer).to_have_value("删除会员手机号")
        send("给会员加一个可选生日字段")
        expect(card.get_by_text("会员 · 生日")).to_be_visible()
        card.get_by_text("取消", exact=True).click()
        expect(card).to_have_count(0)
        page.reload(wait_until="networkidle")
        expect(card).to_have_count(0)
        send("给会员加一个可选生日字段")
        page.set_viewport_size({"width": 390, "height": 844})
        expect(card.get_by_text("应用到草稿")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth") <= 390
        capture(page, "mobile")
        card.get_by_text("应用到草稿").click()
        expect(page.get_by_text("版本 2 ▾")).to_be_visible()
        page.set_viewport_size({"width": 1360, "height": 900})
        page.get_by_text("对比", exact=True).click()
        expect(page.get_by_text("会员 · 生日", exact=True)).to_be_visible()
        page.locator("summary").filter(has_text="MembersPage.tsx").click()
        expect(page.locator(".changed-file .plus").filter(has_text="生日").first).to_be_visible()
        capture(page, "compare")
        page.get_by_role("button", name="交换版本").click()
        expect(page.get_by_text("移除", exact=True).first).to_be_visible()
        page.get_by_text("预览", exact=True).click()
        frame.get_by_text("会员", exact=True).first.click()
        frame.get_by_text("编辑", exact=True).click()
        frame.get_by_placeholder("请输入手机号").fill("x" * 2001)
        with page.expect_response("**/diagnostics"):
            frame.get_by_text("保存", exact=True).click()
        page.get_by_text("查看诊断", exact=True).click()
        expect(page.get_by_text("预览数据请求返回 HTTP 400")).to_be_visible()
        expect(page.get_by_text("字段内容超过 2000 个字符。", exact=False)).to_be_visible()
        capture(page, "diagnosis")
        page.get_by_text("带入对话", exact=True).click()
        expect(page.locator(".bubble").filter(has_text="字段内容超过 2000")).to_be_visible()
        page.reload(wait_until="networkidle")
        page.get_by_text("诊断", exact=True).click()
        expect(page.get_by_role("heading", name="表单校验未通过")).to_be_visible()
        send("为什么保存失败？")
        expect(page.locator(".bubble").filter(has_text="HTTP 400")).to_have_count(2)
        expect(page.get_by_text("版本 2 ▾")).to_be_visible()
        assert not errors, errors
        print("PASS 提案调整、取消、窄屏确认、双向版本对比、预览校验和诊断追问")
    finally:
        browser.close()
