"""Offline browser contract for visual selection and service controls. No model or local servers."""
import base64
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def button(root, label):
    return root.get_by_role("button", name=label, exact=True)


def check(browser, bundle, png, jpeg, width, vision, model=True):
    page = browser.new_page(viewport={"width": width, "height": 900}, has_touch=width < 500)
    page.set_default_timeout(5000)
    host = "http://127.0.0.1:3113"
    path = "/atoms-mini/w/workspace"
    project = "/atoms-mini/api/projects/project"
    spec = dict(appName="对齐检查", collections=[], pages=[])
    if vision:
        spec["web"] = dict(title="对齐检查", kind="site")
    state = dict(project=dict(id="project", slug="workspace", prompt="检查布局", spec=spec,
                              name="对齐检查", draftVersionId="v1"), versions=[dict(id="v1")],
                 files={}, runs=[], events=[], diagnostics=[], proposal=None, history=[],
                 capabilities=dict(diagnostics=True, compare=True))
    posts, services, views, errors, messages = [], [], [], [], []
    reference = dict(ref="vis_" + "a" * 32, versionId="v1", viewport="mobile", adoption="reference")
    screenshots = 0
    image = "data:image/png;base64," + base64.b64encode(png).decode()
    service = dict(status="stopped")
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route(handler):
        nonlocal screenshots
        req = handler.request
        url = urlsplit(req.url)
        assert req.url.startswith(host + "/")
        if url.path == path:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};window.prefix="/atoms-mini";'
            doc += "window.hasModel=" + json.dumps(model) + ";window.fixture=" + json.dumps(state)
            doc += ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(content_type="text/html", body=doc)
        elif url.path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif url.path == "/atoms-mini/api/preview/project":
            views.append(parse_qs(url.query)["v"][0])
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        elif url.path == project:
            handler.fulfill(json=state)
        elif url.path == project + "/acceptance" and req.method == "GET":
            handler.fulfill(json={"report": None})
        elif url.path == project + "/progress" and req.method == "GET":
            handler.fulfill(status=204)
        elif url.path == project + "/debug":
            handler.fulfill(json={"debugJob": None})
        elif url.path == project + "/activity":
            handler.fulfill(json={"activity": None})
        elif url.path == project + "/protection":
            handler.fulfill(json={"protection": {"revision": 0, "rules": [], "pending": None}})
        elif url.path == project + "/visual" and req.method == "GET":
            screenshots += 1
            query = parse_qs(url.query)
            assert query["versionId"] == ["v1"] and query["viewport"][0] in ("desktop", "mobile")
            elements = [dict(ref="e00000001", tag="section", x=0, y=0, width=400, height=200),
                        dict(ref="e00000002", tag="button", x=70, y=30, width=80, height=40)]
            handler.fulfill(json=dict(versionId="v1", width=400, height=200, image=image, elements=elements,
                                      captureId="shot" + str(screenshots), vision=vision))
        elif url.path == project + "/visual":
            posts.append(req.post_data_json)
            if len(posts) == 1:
                handler.fulfill(status=409, json=dict(error="截图过期"))
            else:
                handler.fulfill(json=dict(source="vision" if vision else "layout", text="离线界面检查文字",
                                          observations=["离线界面检查文字"], suggestions=["这条建议不能进入用户原话"],
                                          visualContext=reference))
        elif url.path == project + "/runs" and req.method == "POST":
            messages.append(req.post_data_json)
            if len(messages) == 1:
                handler.fulfill(status=502, body="request interrupted")
            else:
                handler.fulfill(json={"exchange": {"kind": "answer"}})
        elif url.path == project + "/runtime-service":
            if req.method == "POST":
                body = req.post_data_json
                assert body["versionId"] == "v1"
                services.append(body["action"])
                service.update(status="stopped" if services[-1] == "stop" else "running", versionId="v1")
            handler.fulfill(json={"service": service})
        else:
            errors.append(req.url)
            handler.fulfill(status=404)

    page.route("**/*", route)
    page.goto(host + path, wait_until="networkidle")
    try:
        editor = page.get_by_label("项目对话", exact=True)
        if model:
            editor.fill("标题靠左")
        button(page, "视觉检查").click()
        modal = page.get_by_role("dialog", name="视觉检查 · 草稿 V1")
        screenshot = modal.get_by_alt_text("草稿首屏截图")
        expect(screenshot).to_be_visible()
        area = screenshot.bounding_box()
        x, y = area["x"] + area["width"] / 4, area["y"] + area["height"] / 4
        if width < 500:
            page.touchscreen.tap(x, y)
        else:
            page.mouse.click(x, y)
        expect(modal.get_by_label("选择首屏元素")).to_have_value("e00000002")
        assert not posts
        button(modal, "分析").click()
        expect(modal.get_by_role("alert")).to_contain_text("过期")
        expect(button(modal, "分析")).to_be_disabled()
        assert posts[0]["ref"] == "e00000002" and posts[0]["captureId"] == "shot1"
        assert "image" not in posts[0] and "region" not in posts[0]
        with page.expect_response(lambda r: "/visual?" in r.url):
            button(modal, "手机").click()
        expect(modal.get_by_label("选择首屏元素")).to_have_value("")
        area = screenshot.bounding_box()
        page.mouse.move(area["x"] + area["width"] * .8, area["y"] + area["height"] * .9)
        page.mouse.down()
        page.mouse.move(area["x"] + area["width"] * .1, area["y"] + area["height"] * .2, steps=4)
        page.mouse.up()
        expect(modal).to_contain_text("选区 · ")
        field = modal.get_by_label("视觉检查要求")
        field.fill("字" * 4001)
        expect(button(modal, "分析")).to_be_disabled()
        field.fill("对齐卡片")
        file = modal.get_by_label("添加参考截图")
        if vision:
            expect(modal).to_contain_text("敏感信息")
            file.set_input_files(dict(name="large.png", mimeType="image/png", buffer=bytes(2 * 1024 * 1024 + 1)))
            expect(modal.get_by_role("alert")).to_contain_text("2 MiB")
            file.set_input_files(dict(name="ref.jpg", mimeType="image/jpeg", buffer=jpeg))
            expect(modal.get_by_alt_text("参考截图，仅保存在本页")).to_be_visible()
        else:
            expect(file).to_have_count(0)
            expect(modal).to_contain_text("未配置视觉模型")
        assert len(posts) == 1
        button(modal, "分析").click()
        expect(modal).to_contain_text("离线界面检查文字")
        assert len(posts) == 2
        post = posts[-1]
        assert post["captureId"] == "shot2" and post["viewport"] == "mobile" and "ref" not in post
        assert post["prompt"] == ("标题靠左\n对齐卡片" if model else "对齐卡片")
        assert image not in post.values()
        if vision:
            assert post.get("imageConsent") is True
            assert post["image"] == "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()
        else:
            assert "image" not in post and "imageConsent" not in post
        for key, value in dict(x=40, y=40, width=280, height=140).items():
            assert abs(post["region"][key] - value) < 4, post["region"]
        assert modal.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        if width < 500:
            assert field.bounding_box()["y"] > screenshot.bounding_box()["y"] + screenshot.bounding_box()["height"]
        if folder := os.environ.get("ATOMS_VISUAL_UI_SCREENSHOTS"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=Path(folder) / f"visual-{width}.png")
        if model:
            adopt = modal.get_by_label("采纳全部建议")
            assert not adopt.is_checked()
            if vision:
                adopt.check()
            button(modal, "用于修改").click()
            prompt = "标题靠左\n对齐卡片"
            expect(editor).to_have_value(prompt)
            context = page.locator('[data-message-reference="visual"]')
            expect(context).to_contain_text("采纳全部建议" if vision else "仅作参考")
            expect(context).to_contain_text("手机首屏")
            assert not messages
            editor.press("Enter")
            expect(page.locator(".request-error")).to_be_visible()
            expect(editor).to_have_value(prompt)
            expect(context).to_be_visible()
            editor.press("Enter")
            expect(context).to_have_count(0)
            assert len(messages) == 2 and messages[0] == messages[1]
            expected = dict(reference, adoption="all" if vision else "reference")
            assert messages[0] == dict(prompt=prompt, requestId=messages[0]["requestId"], debug=True, discuss=False,
                                       view=dict(kind="draft", ref="v1"), baseVersionId="v1", visualContext=expected)
            expect(button(page, "视觉检查")).to_be_enabled()
            editor.fill(prompt)
            with page.expect_response(lambda r: r.url.endswith("/runs")):
                editor.press("Enter")
            assert messages[-1]["requestId"] != messages[0]["requestId"] and "visualContext" not in messages[-1]
            print("PASS", width, "explicit visual consent, attachment only, user text and replay keys")
            if width < 500:
                button(page, "收起对话").click()
        else:
            expect(button(modal, "用于修改")).to_be_disabled()
            button(modal, "关闭").click()
        assert not errors and len(posts) == 2
        button(page, "活动").click()
        panel = page.get_by_role("region", name="草稿运行环境")
        expect(panel).to_contain_text("已停止")
        for action, status in [("启动", "运行中"), ("重启", "运行中"), ("停止", "已停止")]:
            with page.expect_response(lambda r: r.url.endswith("/runtime-service") and r.request.method == "POST"):
                button(panel, action).click()
            expect(panel).to_contain_text(status)
        assert services == ["start", "restart", "stop"]
        page.wait_for_load_state("networkidle")
        assert views == ["v1", "v1", "v1"], views
        assert not errors, errors
        print("PASS", width, "upload consent" if vision else "layout only", "selection, preview service")
    finally:
        page.close()


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    entry = fixture["ENTRY"].replace("modelEnabled={true}", "modelEnabled={window.hasModel}")
    entry += '\nimport "./src/app/protection.css";'
    with tempfile.TemporaryDirectory(prefix="atoms-visual-ui-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", fixture["BUILD"], entry, str(bundle)], env=env, check=True)
        browser = pw.chromium.launch()
        try:
            target = browser.new_page(viewport={"width": 400, "height": 200})
            target.set_content('<button style="position:absolute;left:70px;top:30px;width:80px;height:40px">查看</button>')
            png = target.screenshot()
            jpeg = target.screenshot(type="jpeg")
            target.close()
            for screen, vision, model in [(1440, True, True), (390, False, True), (320, False, False)]:
                check(browser, bundle, png, jpeg, screen, vision, model)
        finally:
            browser.close()
