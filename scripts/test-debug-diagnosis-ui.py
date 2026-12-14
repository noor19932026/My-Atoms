"""Browser regression for the diagnosis report, using local UI fixtures."""
import json
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ENTRY = """
import {createRoot} from "react-dom/client";
import DebugCard from "./src/components/debug/DebugCard";
import Workspace from "./src/components/Workspace";
import "./src/app/globals.css";
import "./src/app/workspace.css";
import "./src/app/web-ui.css";
import "./src/app/design.css";
const report = document.querySelector("main");
const root = createRoot(report);
window.workbench = data => root.render(<Workspace project={data.project} initialFiles={data.files}
  initialVersions={data.versions} initialRun={null} initialRuns={[]} initialHistory={[]} initialProposal={null}
  capabilities={data.capabilities} initialDiagnostics={[]} modelEnabled={false} initialEvents={[]}
  initialPreviewUrl={null}/>);
window.render = (diagnosis, version = "v2") => root.render(<DebugCard
  job={{diagnosis, id:"job", baseVersionId:"v2", status:"needs_review", prompt:"列表没有变化",
    startedAt:0, finishedAt:2000, attempts:[]}} version={version} name={id=>id}
  blocked={false} cancel={()=>{}} cancelling={false} resume={()=>{}} sync={()=>{}}
  locate={location=> document.querySelector("output").textContent = location.file + ":" + location.line}
  canLocate={location=> location.line === 2}
  ask={()=>document.querySelector("textarea").value="本次调试的故障是什么原因？"}/>);
"""
BUILD = """
require("esbuild").buildSync({stdin:{contents:process.argv[1],resolveDir:process.cwd(),loader:"tsx"},
 outfile:process.argv[2],jsx:"automatic",bundle:true,loader:{".module.css":"local-css"},
 define:{"process.env.NODE_ENV":'"production"'}});
"""
DIAGNOSIS = {
    "reproduction": "reproduced",
    "evidence": [
        {"id": "run", "source": "browser", "summary": "列表仍为八项", "step": 1,
         "location": {"file": "src/App.tsx", "line": 2}},
        {"id": "preview", "source": "preview", "summary": "预览上报异常",
         "location": {"file": "src/App.tsx", "line": 200}},
    ],
    "findings": [
        {"status": "confirmed", "summary": "列表没有变化", "evidenceIds": ["run"]},
        {"status": "suspected", "summary": "可能漏掉事件", "evidenceIds": ["preview"]},
        {"status": "insufficient", "summary": "刷新还需复测", "evidenceIds": []},
    ],
    "next": "核对点击后的数量",
}


def check_workbench(browser, bundle):
    page = browser.new_page(viewport={"width": 390, "height": 900})
    page.set_default_timeout(6000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(r.url))
    pending = {"id": "debug_ui", "issueId": "issue", "baseVersionId": "v2", "status": "needs_review",
               "prompt": "列表没有变化", "startedAt": 1000, "finishedAt": 2000, "attempts": [], "diagnosis": DIAGNOSIS}
    project = {"id": "ui", "slug": "ui", "name": "列表", "prompt": "创建可筛选的列表", "draftVersionId": "v2",
               "spec": {"appName": "列表", "web": {"kind": "site"}, "collections": [], "pages": []}}
    state = {"project": project, "files": {"src/App.tsx": "const count=8;\nconst expected=3;"},
             "versions": [{"id": "v2"}], "runs": [], "events": [], "history": [], "diagnostics": [],
             "proposal": None, "capabilities": {"diagnostics": True, "compare": True}}
    writes, preview_reports = [], []

    def route(handler):
        req = handler.request
        path = urlsplit(req.url).path
        if path == "/w/ui":
            handler.fulfill(content_type="text/html", body='<meta charset="utf-8"><main></main>'
                            '<script>window.process={env:{}}</script><link rel="stylesheet" href="/ui.css">'
                            '<script src="/ui.js"></script><script>workbench(' + json.dumps(state) + ')</script>')
        elif path == "/ui.css" or path == "/ui.js":
            handler.fulfill(path=bundle.with_suffix(Path(path).suffix))
        elif path == "/api/projects/ui/debug" and req.method == "GET":
            handler.fulfill(json={"debugJob": pending})
        elif path == "/api/projects/ui":
            handler.fulfill(json=state)
        elif path == "/api/projects/ui/runs" and req.method == "POST":
            writes.append(req.post_data_json)
            state["history"] = [{"role": "ai", "text": "证据 1 显示列表仍为八项。", "exchangeKind": "answer"}]
            handler.fulfill(json={"exchange": {}})
        elif path == "/api/projects/ui/diagnostics" and req.method == "POST":
            preview_reports.append(req.post_data_json)
            handler.fulfill(json={"diagnostics": []})
        else:
            handler.fulfill(status=404)

    page.route("**/*", route)
    page.add_init_script("""sessionStorage.setItem("atoms.preview.logs:ui:v2", JSON.stringify([{
      ts: Date.now(), level:"error", kind:"runtime", message:"这段日志原文不能上报",
      frames:[{file:"src/App.tsx",line:2,column:1,name:"不能上报的函数名"}]}]));""")
    page.goto("http://127.0.0.1/w/ui", wait_until="networkidle")
    ask = page.get_by_role("button", name="在对话中询问原因")
    try:
        ask.click()
    except Exception as error:
        raise AssertionError((errors, requests, page.locator("body").inner_text()[-650:])) from error
    expect(page.get_by_label("项目对话")).to_have_value("本次调试的故障是什么原因？请只读分析已有证据，先不改。")
    assert not writes and not preview_reports
    page.get_by_role("button", name="发送 ⏎", exact=True).click()
    expect(page.get_by_text("证据 1 显示列表仍为八项。", exact=True)).to_be_visible()
    assert len(writes) == 1 and writes[0]["debug"] and writes[0]["baseVersionId"] == "v2" and not writes[0]["discuss"]
    assert preview_reports == [{"action": "runtime-report", "versionId": "v2", "kind": "runtime",
                                "frames": [{"file": "src/App.tsx", "line": 2, "column": 1}]}]
    print("PASS 模型关闭时的工作台诊断问题只带入对话，手动发送后显示只读答复")
    page.close()


with tempfile.TemporaryDirectory(prefix="atoms-diagnosis-ui-") as tmp, sync_playwright() as pw:
    bundle = Path(tmp) / "ui.js"
    subprocess.run(["node", "-e", BUILD, ENTRY, str(bundle)], check=True,
                   env=dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp))
    browser = pw.chromium.launch()
    try:
        for width in (1440, 390):
            page = browser.new_page(viewport={"width": width, "height": 900})
            page.set_content('<meta charset="utf-8"><main style="width:min(100%,460px)"></main><output></output><textarea></textarea>'
                             '<script>window.process={env:{}}</script>')
            page.add_style_tag(path=bundle.with_suffix(".css"))
            page.add_script_tag(path=bundle)
            page.evaluate("render", DIAGNOSIS)
            report = page.get_by_role("group", name="故障诊断")
            expect(report.get_by_text("原版已复现", exact=True)).to_be_visible()
            for text in ["已证实", "推测", "证据不足", "核对点击后的数量"]:
                expect(report).to_contain_text(text)
            report.locator("summary").click()
            for text in ["隔离浏览器", "作者预览", "步骤 1", "证据 1"]:
                expect(report).to_contain_text(text)
            report.get_by_role("button", name="定位源码 src/App.tsx:2").click()
            expect(page.locator("output")).to_have_text("src/App.tsx:2")
            expect(report.get_by_role("button", name="定位源码 src/App.tsx:200")).to_have_count(0)
            report.get_by_role("button", name="在对话中询问原因").click()
            expect(page.locator("textarea")).to_have_value("本次调试的故障是什么原因？")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if folder := os.environ.get("ATOMS_DIAGNOSIS_SCREENSHOTS"):
                Path(folder).mkdir(parents=True, exist_ok=True)
                report.screenshot(path=Path(folder) / f"diagnosis-{width}.png")
            for value, label in [("not_reproduced", "本次未复现"), ("unverified", "原版未验证")]:
                page.evaluate("render", dict(DIAGNOSIS, reproduction=value))
                expect(report).to_contain_text(label)
            page.evaluate("diagnosis=>render(diagnosis,'old')", DIAGNOSIS)
            expect(report.get_by_role("button", name="在对话中询问原因")).to_have_count(0)
            expect(report.get_by_role("button", name="定位源码 src/App.tsx:2")).to_have_count(0)
            page.evaluate("render", None)
            expect(report).to_have_count(0)
            expect(page.get_by_role("region", name="调试报告")).to_be_visible()
            print(f"PASS 原版结论、证据与源码位置、只读询问、历史和旧报告 {width}px")
            page.close()
        check_workbench(browser, bundle)
    finally:
        browser.close()
