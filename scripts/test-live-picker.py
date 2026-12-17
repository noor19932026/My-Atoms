"""Run through node scripts/test-visual-server.mjs --pick [--live]."""
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"]
folder = Path(os.environ["ATOMS_DATA_DIR"])
assert urlsplit(base).hostname == "127.0.0.1" and folder.name.startswith("atoms-p04-")
pid, slug, version = (folder / "sample.txt").read_text().splitlines()
api = base + "/api/projects/" + pid


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 930})
    page.set_default_timeout(10000)
    page.on("pageerror", lambda error: print(str(error)[:200], flush=True))
    page.goto(base + "/w/" + slug)
    frame = page.frame_locator('iframe[title="应用预览"]')
    field = frame.get_by_label("留言")
    field.fill("secret-value")
    button(frame, "进入详情").click()
    button(page, "点选元素").click()
    back = button(frame, "返回首页")
    back.click()
    expect(back).to_be_visible()
    level = page.get_by_label("选择元素层级")
    expect(level).to_be_visible()
    page.keyboard.press("Escape")
    expect(button(page, "点选元素")).to_be_visible()
    back.click()
    field.fill("secret-value")
    button(frame, "开放时间").click()
    frame.locator("main").evaluate("""el => {
        el.style.minHeight = '150vh';
        window.scrollTo(0, 30);
    }""")
    button(page, "视觉检查").click()
    button(page, "在当前预览中点选弹窗或页面元素").click()
    expect(button(page, "退出点选")).to_be_visible()
    close = frame.locator(".close")
    close.locator("span").click()
    expect(close).to_be_visible()
    expect(level).to_be_visible()
    idx = int(level.input_value())
    level.select_option(str(idx - 1))
    expect(frame.get_by_role("dialog")).to_have_css("outline-style", "solid")
    level.select_option(str(idx))
    expect(close).to_have_css("outline-style", "solid")
    with page.expect_response(lambda r: r.url == api + "/visual" and r.request.method == "POST") as call:
        button(page, "引用到对话").click()
    res = call.value
    assert res.ok, res.text()
    body = res.request.post_data_json
    assert "secret-value" not in res.request.post_data and "关闭时间表" not in res.request.post_data
    assert any(n["y"] == -30 for n in body["nodes"])
    assert body["nodes"][-1]["tag"] == "button" and body["nodes"][-2]["dialog"] and body["trail"]
    assert "弹窗内的按钮" in res.json()["scope"]
    expect(page.get_by_text("弹窗内的按钮", exact=False).first).to_be_visible()
    expect(field).to_have_value("secret-value")
    assert page.request.post(api + "/visual", data={**body, "versionId": "old"}).status == 409
    assert page.request.post(api + "/visual", data={**body, "text": "forged"}).status == 400
    for patch in [{"width": -1}, {"height": -1}, {"x": -100001}, {"y": -100001},
                  {"x": -body["nodes"][-1]["width"]}, {"y": body["height"]}]:
        changed = [*body["nodes"][:-1], {**body["nodes"][-1], **patch}]
        assert page.request.post(api + "/visual", data={**body, "nodes": changed}).status == 400
    close.click()
    expect(close).to_have_count(0)
    print("PASS 页面切换、Esc、弹窗、层级、引用、恢复交互、隐私与版本校验", flush=True)
    if "--live" in sys.argv:
        page.get_by_label("项目对话", exact=True).fill("请只把选中的按钮背景色改为 #123456，保留文字和交互。")
        with page.expect_response(lambda r: r.url == api + "/runs" and r.request.method == "POST", timeout=160000) as run:
            button(page, "发送 ⏎").click()
        assert run.value.ok, (run.value.status, run.value.json().get("error"))
        assert run.value.request.post_data_json["visualContext"] == res.json()["context"]
        button(page, "对比修改前后截图").wait_for(timeout=150000)
        state = page.request.get(api).json()
        assert state.get("proposal") and len(state["versions"]) == 1 and not state.get("deployment")
        button(page, "预览修改").click()
        candidate = page.frame_locator('iframe[title="修改预览"]')
        opener = button(candidate, "开放时间")
        opener.click()
        updated = button(candidate, "关闭时间表")
        expect(updated).to_have_css("background-color", "rgb(18, 52, 86)")
        expect(opener).not_to_have_css("background-color", "rgb(18, 52, 86)")
        updated.click()
        expect(updated).to_have_count(0)
        print("PASS 真实修改方案仅命中弹窗按钮，交互正常")
    else:
        page.set_viewport_size({"width": 390, "height": 844})
        button(page, "手机").click()
        button(frame, "开放时间").click()
        frame.locator("main").evaluate("""el => {
            el.style.minHeight = '150vh';
            el.style.width = '150vw';
            el.querySelector('section').style.width = '200px';
            window.scrollTo(20, 30);
        }""")
        origin = frame.locator("main").evaluate("el => [el.getBoundingClientRect().x, el.getBoundingClientRect().y]")
        assert origin == [-20, -30], origin
        button(page, "点选元素").click()
        close.click()
        expect(level).to_be_visible()
        close.evaluate("node => node.remove()")
        button(page, "引用到对话").click()
        expect(page.get_by_text("此元素不可用", exact=False)).to_be_visible()
        frame.locator("section p").click()
        with page.expect_response(lambda r: r.url == api + "/visual") as mobile:
            button(page, "引用到对话").click()
        positions = [(n["x"], n["y"]) for n in mobile.value.request.post_data_json["nodes"]]
        assert (-20, -30) in positions, positions
        assert mobile.value.json()["context"]["viewport"] == "mobile"
        print("PASS 手机横纵滚动、目标移除后拒绝过期节点并可重选")
    browser.close()
