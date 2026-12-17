"""专用隔离服务，使用 scripts/test-p04-fixtures.mjs 生成的临时样本。显式授权后才可增加 --live。"""
from urllib.parse import urlsplit
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import os
import sys
import re

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
where = urlsplit(base)
assert where.scheme == "http" and where.hostname == "127.0.0.1" and where.port > 10000
assert os.environ["ATOMS_SHARED_DEMO"] == "1"
folder = Path(os.environ["ATOMS_DATA_DIR"])
assert folder.name.startswith("atoms-p04-")
live = "--live" in sys.argv
pid,slug,version = (folder / "sample.txt").read_text().splitlines()
api = base + "/api/projects/" + pid


def button(area, title):
    return area.get_by_role("button", name=title, exact=True)


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width":1440, "height":930})
    page.set_default_timeout(35000)
    try:
        page.goto(base + "/w/" + slug)
        request = page.request
        service = api + "/runtime-service"
        assert request.post(service,data={"action":"start","versionId":"stale"}).status == 409
        assert request.post(service,data={"action":"restart","versionId":version,"args":"extra"}).status == 400
        button(page,"活动").click()
        panel = page.get_by_role("region", name="草稿运行环境")
        expect(panel).to_contain_text("已停止")
        for action in ["启动","重启","停止"]:
            with page.expect_response(lambda r: r.url == service and r.request.method == "POST") as call:
                button(panel,action).click()
            assert call.value.status == 200, call.value.status
            expect(panel).to_contain_text("已停止" if action == "停止" else "运行中")
            served = request.get(base + "/api/preview/" + pid + "?v=" + version)
            assert served.ok
            assert (served.headers.get("x-atoms-runtime") == "project") == (action != "停止")
        print("PASS 生产构建工作台启动、独立进程真实预览、重启、停止、过期、额外参数",flush=True)
        button(page.get_by_role("dialog"),"关闭").click()
        if live:
            png = page.frame_locator('iframe[title="应用预览"]').locator("main").screenshot()
        with page.expect_response(lambda r: "/visual?" in r.url) as shot:
            button(page,"视觉检查").click()
        assert shot.value.ok, shot.value.status
        capture = shot.value.json()
        assert capture["vision"] == live
        modal=page.get_by_role("dialog")
        expect(modal.get_by_alt_text("草稿首屏截图")).to_be_visible()
        target = next(e for e in capture["elements"] if e["tag"]=="h1")
        assert target["sourceLine"]==1 and target["cssLines"]==[1]
        modal.get_by_label("选择首屏元素").select_option(target["ref"])
        expect(modal.get_by_text("元素层级",exact=True)).to_be_visible()
        body = {"captureId":capture["captureId"],"viewport":"desktop","versionId":version,"prompt":"核对首屏视觉"}
        assert request.post(api+"/visual",data={**body,"ref":"e00000000"}).status == 409
        measured=request.post(api+"/visual",data={**body,"ref":target["ref"],"layoutOnly":True}).json()
        assert measured.get("source")=="layout" and not measured.get("usage")
        assert request.post(api+"/visual",data={**body,"layoutOnly":True,"imageConsent":True}).status==400
        assert request.post(api+"/visual",data={**body,"region":{"x":0,"y":0,"width":1300,"height":10}}).status == 400
        assert request.post(api+"/visual",data={**body,"versionId":"stale"}).status == 409
        modal.get_by_label("视觉检查要求").fill("核对标题清晰度和文字层级，保留原文，简要给出调整建议。")
        if live:
            modal.get_by_label("添加参考截图").set_input_files(dict(name="test.png",mimeType="image/png",buffer=png))
            expect(modal.get_by_text("移除",exact=False).first).to_be_visible()
        with page.expect_response(lambda r:r.url == api + "/visual" and r.request.method == "POST", timeout=80000) as response:
            button(modal,"分析").click()
        report=response.value.json()
        assert report.get("source")==("vision" if live else "layout"),report.get("error")
        page.screenshot(path=str(folder/"review.png"))
        if os.environ.get("ATOMS_LLM_DISABLED")=="1":
            expect(button(modal,"用于修改")).to_be_disabled()
        else:
            expect(button(modal,"用于修改")).to_be_enabled()
            button(modal,"用于修改").click()
            editor=page.get_by_label("项目对话",exact=True)
            assert "核对标题清晰度" in editor.input_value() and "base64" not in editor.input_value()
        after=request.get(api).json()
        assert len(after["versions"])==1 and not after.get("proposal") and not after.get("deployment")
        print("PASS 真实工作台、选区校验、建议回填、无自动修改或发布",report["source"],report.get("model",""),str(folder/"review.png"))
        if live and "--edit" in sys.argv:
            editor.fill("")
            button(page,"视觉检查").click()
            modal=page.get_by_role("dialog")
            modal.get_by_label("选择首屏元素").select_option(target["ref"])
            modal.get_by_label("视觉检查要求").fill("请只把这个主标题文字颜色改成深蓝色 #123456，保留文字。")
            with page.expect_response(lambda r:r.url==api+"/runs" and r.request.method=="POST",timeout=160000) as submitted:
                button(modal,"直接修改").click()
            assert submitted.value.ok,submitted.value.json().get("error")
            button(page,"对比修改前后截图").click(timeout=140000)
            dialog=page.get_by_role("dialog",name="视觉对比")
            with page.expect_response(lambda r:r.url==api+"/visual/compare",timeout=75000) as comparison:
                button(dialog,"同意并对比").click()
            data=comparison.value.json()
            assert comparison.value.ok and not data["same"],data.get("error")
            expect(dialog.get_by_alt_text("修改后")).to_be_visible()
            state=request.get(api).json()
            assert state.get("proposal") and len(state["versions"])==1 and not state.get("deployment")
            assert request.post(api+"/visual/compare",data={"versionId":version,"proposalId":state["proposal"]["id"],"viewport":"desktop"}).status==400
            print("PASS Flash 定位、直接修改、同视口截图复核、拒绝未授权对比，保留原草稿")
    finally:
        browser.close()
