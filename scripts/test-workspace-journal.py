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
    page.goto(data["base"]+"/w/"+data["activeSlug"],wait_until="domcontentloaded")
    page.get_by_role("button",name="补充或更正本轮要求").click(timeout=12000)
    page.get_by_label("修订后的完整要求").fill("只调整按钮颜色")
    page.get_by_role("button",name="停止旧任务并取回输入框").click()
    expect(page.get_by_label("项目对话",exact=True)).to_have_value("只调整按钮颜色")
    print("PASS 调试中修改要求，旧任务停止后保留修改文字，未自动执行")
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
        history=page.locator(".turn-history").last
        history.locator("summary").click()
        expect(history).to_contain_text("Token")
        print("PASS 会话完成后重读实际步骤与 Token")
        page.route("**/api/projects/*/runs",lambda route:route.abort())
        editor.fill("网络断开时保留这条输入")
        editor.press("Enter")
        expect(page.locator("[data-unconfirmed]")).to_contain_text("未确认服务器收到")
        page.reload(wait_until="networkidle")
        expect(page.locator("[data-unconfirmed]")).to_contain_text("网络断开时保留这条输入")
        page.get_by_role("button",name="取回原文").click()
        expect(editor).to_have_value("网络断开时保留这条输入")
        page.get_by_role("button",name="移除本地记录").click()
        expect(page.locator("[data-unconfirmed]")).to_have_count(0)
        print("PASS 模拟断网，刷新后可取回原文，未自动重发")
    print("PASS 失败对话刷新后仍在，桌面和窄屏历史可读取", data["live"])
    browser.close()
