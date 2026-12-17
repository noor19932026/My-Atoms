"""Offline Workspace contract checks only. No model, project storage, or network access."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def check(browser, bundle, width, kind):
    page = browser.new_page(viewport={"width": width, "height": 920})
    page.set_default_timeout(6000)
    host = "http://127.0.0.1:3113"
    project = "/atoms-mini/api/projects/project"
    proposal = project + "/proposals/offer"
    path = "/atoms-mini/w/workspace"
    errors, writes, previews = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    spec = dict(appName="排版检查", collections=[], pages=[])
    if kind != "data":
        spec["web"] = dict(kind="site", title="排版检查")
    prompt = "让标题在浅色背景上容易辨认"
    offer = dict(id="offer", source="llm", model="离线界面契约", baseVersionId="v1", changes=[],
                 unchanged=[], impacts=[], prompt=prompt, createdAt=5000)
    if kind in ("data", "web"):
        offer["verification"] = dict(digest="fixture", outcome="checked" if kind == "web" else "partial",
                                     message="工作台检查结果占位")
    job = None
    if kind in ("manual", "adjust", "unresolved"):
        job = dict(id="job", baseVersionId="v1", status="pending_confirmation", prompt=prompt,
                   attempts=[], startedAt=1000, finishedAt=5000, message="", modelCalls=3, callLimit=10)
        if kind == "unresolved":
            job.update(status="needs_review", message="无法安全复测：缺少条件（checks.1.target）。")
            job["diagnosis"] = dict(reproduction="unverified", next=job["message"], evidence=[], findings=[])
            offer = None
        else:
            offer.update(debugJobId="job", manualReview="颜色变化需要在预览中确认。")
            job.update(proposalId="offer", manualReview=offer["manualReview"])
    state = dict(project=dict(id="project", name="排版检查", prompt=prompt, slug="workspace",
                              spec=spec, draftVersionId="v1"),
                 versions=[dict(id="v1", label="首版")], proposal=offer, files={}, runs=[], history=[],
                 capabilities=dict(diagnostics=True, compare=True), events=[], diagnostics=[])

    def frame(handler, label):
        handler.fulfill(content_type="text/html", body='<meta charset="utf-8"><button onclick="this.textContent=1">' +
                        label + '</button><script>parent.postMessage({type:"atoms:ready"},"*")</script>')

    def route(handler):
        req = handler.request
        url = urlsplit(req.url)
        assert req.url.startswith(host + "/")
        if url.path == path:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};window.prefix="/atoms-mini"'
            doc += ';window.fixture=' + json.dumps(state) + ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(body=doc, content_type="text/html")
        elif url.path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif url.path == "/atoms-mini/api/preview/project":
            frame(handler, parse_qs(url.query)["v"][0])
        elif url.path == project:
            handler.fulfill(json=state)
        elif url.path == project + "/debug":
            handler.fulfill(json={"debugJob": job})
        elif url.path == project + "/protection":
            handler.fulfill(json={"protection": {"revision": 0, "rules": [], "pending": None}})
        elif url.path == proposal + "/preview":
            assert req.method == "GET"
            previews.append(url.path)
            if kind == "manual" and len(previews) == 1:
                handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:error"},"*")</script>')
            else:
                frame(handler, "试用")
        elif req.method == "POST":
            assert url.path == proposal
            action = req.post_data_json["action"]
            writes.append(action)
            state["proposal"] = None
            if action == "confirm":
                state["project"]["draftVersionId"] = "v2"
                state["versions"].insert(0, dict(id="v2", label="第二版"))
                if job:
                    job.update(status="applied", versionId="v2")
            elif job:
                job.update(status="cancelled")
            handler.fulfill(json={"replay": True})
        else:
            handler.fulfill(status=404)

    page.route("**/*", route)
    page.goto(host + path, wait_until="networkidle")
    editor = page.get_by_label("项目对话", exact=True)
    card = page.get_by_role("region", name="待确认方案")
    report = page.get_by_role("region", name="调试报告")
    draft = page.frame_locator('iframe[title="应用预览"]')
    try:
        discuss = button(page, "先讨论")
        expect(discuss).to_be_visible()
        discuss.click()
        expect(page.locator(".discussion-mode")).to_contain_text("仅分析")
        expect(page.get_by_label("调试模式")).to_have_count(0)
        discuss.click()
        assert not writes
        editor.fill("字" * 4001)
        expect(editor).to_have_value("字" * 4001)
        expect(page.locator(".composer-row .btn-primary")).to_be_disabled()
        editor.fill("")
        if kind == "unresolved":
            expect(report).to_contain_text("检查条件待确认")
            expect(report).to_contain_text("尚未生成修改")
            assert "待人工复测" not in report.inner_text() and "checks.1.target" not in report.inner_text()
            expect(card).to_have_count(0)
            assert not writes and not previews
            return
        if kind == "adjust":
            button(card, "取消并调整").click()
            expect(editor).to_have_value(prompt)
            expect(card).to_have_count(0)
            assert writes == ["cancel"]
            return
        if offer.get("verification"):
            check_result = offer["verification"]
            expect(card.locator('[data-verification="' + check_result["outcome"] + '"]')).to_contain_text(check_result["message"])
        button(draft, "v1").click()
        button(card, "预览修改").click()
        modal = page.get_by_role("dialog", name="修改预览 · 基于 V1")
        frame_ref = modal.locator('iframe[title="修改预览"]')
        expect(frame_ref).to_have_attribute("sandbox", "allow-scripts")
        target = button(modal, "确认试用结果并应用" if kind == "manual" else "应用到草稿")
        if kind == "manual":
            expect(modal).to_contain_text("预览异常")
            expect(target).to_be_disabled()
            button(modal, "重新加载").click()
        if kind == "data":
            expect(modal).to_contain_text("不读取或修改已有数据")
        button(modal.frame_locator("iframe"), "试用").click()
        expect(target).to_be_enabled()
        button(modal, "手机").click()
        assert frame_ref.bounding_box()["width"] <= 390
        assert modal.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert not writes
        if folder := os.environ.get("ATOMS_AGENT_UI_SCREENSHOTS"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=Path(folder) / f"preview-{kind}-{width}.png")
        button(modal, "返回方案").click()
        expect(modal).to_have_count(0)
        expect(button(draft, "1")).to_be_visible()
        assert not writes
        button(card, "预览修改").click()
        expect(button(modal.frame_locator("iframe"), "试用")).to_be_visible()
        target.click()
        expect(card).to_have_count(0)
        expect(button(draft, "v2")).to_be_visible()
        assert writes == ["confirm"]
    finally:
        page.close()
        assert not errors, errors
    print("PASS", kind, width, "independent preview, mobile, apply and load v2")


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    entry = fixture["ENTRY"] + '\nimport "./src/app/protection.css";'
    with tempfile.TemporaryDirectory(prefix="atoms-agent-ui-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", fixture["BUILD"], entry, str(bundle)], env=env, check=True)
        browser = pw.chromium.launch()
        try:
            for screen, scenario in [(1440, "web"), (320, "manual"), (390, "data"), (1280, "adjust"), (390, "unresolved")]:
                check(browser, bundle, screen, scenario)
            print("PASS debug cancellation, edit, no false candidate, no silent truncation")
        finally:
            browser.close()
