"""独立浏览器内加载实际预览响应与前端组件，不启动站点。"""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright, expect

data = json.load(sys.stdin)
output = Path(os.environ["ATOMS_DATA_DIR"])
base = "https://test.invalid"
shell = """<html><head><meta charset="utf-8"><style>
*{box-sizing:border-box} body{font-family:system-ui;margin:0}
#test{position:relative;display:flex;height:88vh}button{cursor:pointer}
</style><link rel="stylesheet" href="/layout.css"></head><body>
<div class="web-workspace"><div id="test" class="work-pane"></div></div><textarea></textarea><script src="/bundle.js"></script></body></html>"""
blocked = []


def route(req):
    path = req.request.url
    if path == base + "/":
        req.fulfill(body=shell,content_type="text/html")
    elif path == base + "/bundle.js":
        req.fulfill(body=data["js"],content_type="application/javascript")
    elif path == base + "/layout.css":
        req.fulfill(body=data["css"],content_type="text/css")
    elif path.startswith(base + "/draft?"):
        req.fulfill(body=data["html"],headers=data["headers"])
    elif path == base + "/api/projects/local/insights":
        body = req.request.post_data_json
        assert set(body) == {"version", "query"} and body["query"] in ("", "更新")
        req.fulfill(json=data["search" if body["query"] else "info"])
    else:
        blocked.append(path)
        req.abort()


with sync_playwright() as engine:
    browser = engine.chromium.launch()
    page = browser.new_page(offline=True, viewport={"width":800,"height":760})
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(exc.name))
    page.route("**/*",route)
    page.goto(base)
    frame = page.frame_locator("iframe")
    expect(page.get_by_text("已就绪")).to_be_visible()
    page.evaluate("""() => { window.samples = []; addEventListener("message", e=>{
      if(e.data?.type==="atoms:inspection") samples.push(e.data)
    }) }""")
    frame.locator("input").first.fill("private-marker")
    frame.locator("input[type=password]").fill("private-password")
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    btn("项目洞察").click()
    expect(page.get_by_text("项目流程图")).to_be_visible()
    expect(page.locator(".pi-preview")).to_contain_text("按钮 2")
    page.locator(".pi-panel nav button").last.click()
    expect(page.locator(".pi-panel")).to_contain_text("同名控件")
    expect(page.locator(".pi-panel")).to_contain_text("横向溢出")
    page.locator(".pi-panel").screenshot(path=output / "checks.png")
    btn("交互路径").click()
    expect(page.locator(".pi-panel")).to_contain_text("update → 写入状态 qty")
    page.locator(".pi-effect button").last.click()
    expect(page.locator("body")).to_have_attribute("data-source", "src/App.tsx:4")
    page.locator(".pi-panel").screenshot(path=output / "paths.png")
    btn("知识检索").click()
    page.get_by_label("检索项目知识").fill("更新")
    btn("检索").click()
    expect(page.locator(".pi-panel article")).to_have_count(len(data["search"]["results"]))
    expect(page.locator(".pi-panel article").first).to_contain_text("更新")
    btn("选取组件").click()
    box = frame.get_by_role("button",name="更新").bounding_box()
    page.mouse.click(box["x"]+8,box["y"]+8)
    expect(page.locator(".pi-preview")).to_contain_text("第 1 个按钮")
    expect(page.locator(".pi-preview")).to_contain_text("更新")
    expect(frame.locator("input").first).to_have_value("private-marker")
    page.locator(".pi-preview").get_by_text("提问").click()
    assert "第 1 个按钮" in page.locator("textarea").input_value()
    assert "private" not in page.evaluate("JSON.stringify(samples)") + page.locator("textarea").input_value()
    frame.get_by_role("button",name="更新").click()
    expect(frame.locator("input").first).to_have_value("42")
    print("PASS 真实沙箱捕获布局及控件、检索、点选不触发事件、不读取输入、退出后交互恢复")
    page.set_viewport_size({"width":320,"height":630})
    btn("项目洞察").click()
    btn("结构").click()
    page.locator(".pi-branches button").last.click()
    expect(page.locator(".pi-node").first).to_be_visible()
    assert page.locator(".pi-panel").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    page.locator(".pi-panel").screenshot(path=output / "modules-320.png")
    page.locator(".pi-node").first.get_by_text("修改").click()
    assert "请修改" in page.locator("textarea").input_value()
    assert not blocked and not errors, (blocked,errors)
    print("PASS 320px 模块切换、修改引用只填入输入框，无额外发送和外部请求")
    browser.close()
