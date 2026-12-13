"""Optional end-to-end check. Run through npm run test:m1 -- --browser."""
import os
from playwright.sync_api import sync_playwright, expect


def add_booking(page, name):
    page.get_by_text("预约记录", exact=True).first.click()
    page.get_by_text("+ 新增预约记录", exact=True).click()
    page.get_by_placeholder("请输入客户姓名").fill(name)
    page.locator("select").first.select_option(index=1)
    page.locator('input[type="date"]').fill("2026-12-13")
    page.get_by_role("button", name="保存").click()
    expect(page.get_by_text(name, exact=True)).to_be_visible()


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1440, "height": 960})
    page = ctx.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda err: print("page error", str(err)[:160]))
    page.on("console", lambda msg: print(msg.text[:180]) if msg.type == "error" else None)
    base = os.environ["ATOMS_BASE_URL"]
    page.goto(base, wait_until="networkidle")
    page.locator("textarea").fill("做一个健身房预约系统")
    page.get_by_text("开始生成 →").click()
    page.wait_for_url("**/w/*")
    frame = page.frame_locator("iframe")
    add_booking(frame, "预览样例")
    page.reload(wait_until="networkidle")
    expect(frame.get_by_text("预览样例", exact=True)).to_be_visible()
    with page.expect_response("**/publish") as pub:
        page.get_by_text("发布草稿", exact=True).click()
    url = pub.value.json()["url"]
    page.get_by_placeholder("继续描述", exact=False).fill("给预约记录加一个来源字段")
    page.get_by_text("发送 ⏎").click()
    page.get_by_role("button", name="应用到草稿").click()
    expect(page.get_by_text("版本 2 ▾")).to_be_visible()
    frame.get_by_text("预约记录", exact=True).first.click()
    frame.get_by_text("+ 新增预约记录").click()
    expect(frame.get_by_placeholder("请输入来源")).to_be_visible()
    page.get_by_text("版本 2 ▾").click()
    page.get_by_text("恢复草稿", exact=True).click()
    expect(page.get_by_text("版本 3 ▾")).to_be_visible()
    frame.get_by_text("预约记录", exact=True).first.click()
    frame.get_by_text("+ 新增预约记录").click()
    expect(frame.get_by_placeholder("请输入来源")).to_have_count(0)
    expect(frame.get_by_text("预览样例")).to_be_visible()
    print("PASS 工作台对话迭代、版本菜单和恢复草稿")
    for host in [base, base.replace("127.0.0.1", "localhost")]:
        page.goto(host + url, wait_until="networkidle")
        expect(page.get_by_text("预览样例")).to_have_count(0)
        add_booking(page, "线上样例")
        page.reload(wait_until="networkidle")
        expect(page.get_by_text("线上样例", exact=True)).to_be_visible()
        print("PASS 预览和发布独立，刷新后可见", host)
    browser.close()
