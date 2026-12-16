"""Chromium contract tests for the real Workspace. Local UI fixtures only, no model or project DB."""
import json
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

BUILD = """
require("esbuild").buildSync({
 stdin:{contents:process.argv[1],resolveDir:process.cwd(),loader:"tsx"},
 outfile:process.argv[2],jsx:"automatic",bundle:true,minify:true,loader:{".module.css":"local-css"},
 define:{"process.env.NEXT_PUBLIC_ATOMS_BASE_PATH":"window.prefix","process.env.NODE_ENV":'"production"'}
});
"""
ENTRY = """
import React from "react";
import {createRoot} from "react-dom/client";
import Workspace from "./src/components/Workspace";
import "./src/app/globals.css";
import "./src/app/workspace.css";
import "./src/app/web-ui.css";
import "./src/app/design.css";
const data=window.fixture;
createRoot(document.getElementById("root")).render(<Workspace project={data.project} initialFiles={{}}
 initialVersions={data.versions} initialRuns={[]} initialRun={null} initialHistory={[]} initialEvents={[]}
 initialProposal={data.proposal} capabilities={data.capabilities} initialDiagnostics={[]}
 initialPreviewUrl={null} modelEnabled={true}/>);
"""


def check(browser, bundle, kind, prefix, width):
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.set_default_timeout(5500)
    host = "http://127.0.0.1:3113"
    root = prefix + "/api/projects/project"
    path = prefix + "/w/workspace"
    sent, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    spec = {"appName": "验收工作台", "collections": [], "pages": []}
    if kind != "data":
        spec["web"] = {"kind": kind, "title": "验收工作台"}
    state = dict(project=dict(id="project", name="当前项目", slug="workspace", spec=spec,
                              draftVersionId="v1", prompt="浏览列表"),
                 versions=[dict(id="v1", label="首版")], proposal=None, files={}, runs=[], history=[],
                 capabilities=dict(diagnostics=True, compare=True), events=[], diagnostics=[])
    plan = dict(goal="筛选", steps=[dict(action="click", target="筛选")], viewport="desktop",
                checks=[dict(id="a", title="更新列表", role="goal", required=True),
                        dict(id="b", title="清空筛选", role="regression", required=True)])
    before = [dict(id="a", actual="八项", expected="三项", detail="列表未变", status="failed")]
    job = None
    reads = 0
    def route(handler):
        nonlocal job, reads
        req = handler.request
        url = urlsplit(req.url)
        assert req.url.startswith(host + "/"), req.url
        if url.path == path:
            # Match production standards mode. Quirks mode conflates scoped CSS classes such as .e and .E.
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};window.prefix=' + json.dumps(prefix)
            doc += ";window.fixture=" + json.dumps(state) + ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(body=doc, content_type="text/html")
        elif url.path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif url.path == prefix + "/api/preview/project":
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        elif url.path == root:
            handler.fulfill(json=state)
        elif url.path == root + "/protection":
            handler.fulfill(json={"protection": {"revision": 0, "rules": [], "pending": None}})
        elif req.method == "GET" and url.path in (root + "/debug", root + "/debug/job"):
            reads += 1
            handler.fulfill(json={"debugJob": job})
        elif req.method == "POST":
            body = req.post_data_json
            sent.append((url.path, body))
            if url.path == root + "/debug/job/cancel":
                job.update(status="cancelled", message="任务已取消")
            elif url.path == root + "/proposals/offer":
                assert body["action"] == "confirm"
                job.update(status="applied", versionId="v2", message="已应用到新草稿")
                state["project"]["draftVersionId"] = "v2"
                state["versions"].insert(0, dict(id="v2", label="新草稿"))
                state["proposal"] = None
                handler.fulfill(json={"replay": True})
                return
            elif url.path in (root + "/debug", root + "/runs"):
                job = dict(id="job", issueId="issue", baseVersionId="v1", status="planning",
                           message="隔离运行中", prompt=body["prompt"], attempts=[], startedAt=1000, plan=plan)
            else:
                raise AssertionError(url.path)
            handler.fulfill(json={"debugJob": job})
        else:
            handler.fulfill(status=404)

    page.route("**/*", route)
    page.goto(host + path, wait_until="networkidle")
    box = page.get_by_label("项目对话", exact=True)
    mode = page.get_by_label("调试模式")
    card = page.get_by_role("region", name="调试报告")
    send = page.locator(".composer-row .btn-primary")
    try:
        expect(mode).to_be_visible()
        box.fill("筛选后数量没有变化，请修复")
        send.click()
        expect(card).to_contain_text("制定复现步骤")
        assert sent[0][0] == root + "/runs"
        assert sent[0][1]["debug"] is True and sent[0][1]["baseVersionId"] == "v1"
        page.reload(wait_until="networkidle")
        card.get_by_role("button", name="取消调试").click()
        expect(card).to_contain_text("调试已取消")
        assert len(sent) == 2
        mode.select_option("reproduce")
        box.fill("检查筛选后列表数量")
        box.press("Enter")
        assert len(sent) == 2
        send.click()
        expect(card).to_contain_text("制定复现步骤")
        assert sent[-1][0] == root + "/debug" and sent[-1][1]["mode"] == "reproduce"
        assert sent[0][1]["requestId"] != sent[-1][1]["requestId"]
        job.update(status="needs_review", baseline=before, message="已复现，未修改")
        expect(card).to_contain_text("八项", timeout=5500)
        expect(card).to_contain_text("未验证")
        card.get_by_role("button", name="继续修复").click()
        expect(mode).to_have_value("repair")
        assert len(sent) == 3
        send.click()
        expect(card).to_contain_text("制定复现步骤")
        assert sent[-1][1]["issueId"] == "issue"
        job.update(status="pending_confirmation", baseline=before, proposalId="offer",
                   message="复验结束", finishedAt=6000, attempts=[dict(round=1, cause="筛选无变化", result="复验结束",
                   change="变更筛选", checks=[dict(id="b", actual="八项", status="passed"),
                                            dict(id="a", actual="三项", status="passed")])])
        state["proposal"] = dict(id="offer", debugJobId="job", source="llm", model="UI 契约测试", baseVersionId="v1",
                                 changes=[], unchanged=[], impacts=[], prompt="修正筛选", createdAt=6000)
        expect(card).to_contain_text("等待确认")
        expect(card.locator("details").first).to_contain_text("三项")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
        assert card.evaluate("el=>el.scrollWidth <= el.clientWidth+1")
        page.get_by_role("button", name="应用到草稿", exact=True).click()
        expect(card).to_contain_text("当前预览已加载对应版本")
        assert len(sent) == 5 and reads >= 4
        assert "v=v2" in page.locator('iframe[title="应用预览"]').get_attribute("src")
        page.reload(wait_until="networkidle")
        expect(card).to_contain_text("当前预览已加载对应版本")
        job["versionId"] = "old"
        page.reload(wait_until="networkidle")
        expect(card).to_contain_text("历史调试")
        expect(card).not_to_contain_text("当前预览已加载")
        if kind == "site":
            job.update(status="failed", baseVersionId="v2", message="候选与已有尝试重复",
                       plan={**plan, "checks": [plan["checks"][0],
                            dict(plan["checks"][1], target="@page", expected="3", **{"assert": "count"})]},
                       attempts=[dict(round=1, digest="abc", result="复测", checks=[
                           dict(id="a", actual="列表三项", status="passed"),
                           dict(id="b", actual="可见数量 1", status="failed")]),
                           dict(round=2, digest="abc", result="候选重复", checks=[])])
            page.reload(wait_until="networkidle")
            expect(card).to_contain_text("旧检查选错了计数对象")
            compare = card.locator("details").first
            expect(compare).to_contain_text("以下为第 1 轮实测结果")
            expect(compare).to_contain_text("列表三项")
            expect(compare).not_to_contain_text("可见数量 1")
            job["attempts"][-1]["digest"] = "def"
            page.reload(wait_until="networkidle")
            expect(card).to_contain_text("原版检查")
            expect(card).not_to_contain_text("以下为第 1 轮实测结果")
        assert not errors, errors
        print("PASS UI contract", kind, width, prefix or "/", "auto, cancel, reproduce, resume, review, preview, stale")
    except Exception:
        print("UI error", errors, page.locator("body").inner_text()[-460:])
        raise
    finally:
        page.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="atoms-debug-ui-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", BUILD, ENTRY, str(bundle)], env=env, check=True)
        browser = pw.chromium.launch(headless=True)
        try:
            for i, kind in enumerate(["game", "site", "tool", "data", "general"]):
                check(browser, bundle, kind, "/atoms-mini" if i % 2 else "", [1440, 390, 320, 390, 1280][i])
        finally:
            browser.close()
