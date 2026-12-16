"""Offline S2 input contracts on the real project composer and workbench. No model or project DB."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


HOME = """
import React, { useState } from "react";
import {createRoot} from "react-dom/client";
import NewProject from "./src/components/NewProject";
import "./src/app/globals.css";
function Home() {
  const [input, edit] = useState("");
  const [plan, change] = useState(false);
  return <NewProject prompt={input} update={edit} modelName="UI" planning={plan} changeMode={change}
    clearSubmitted={()=>edit("")}/>;
}
createRoot(document.getElementById("root")).render(<Home/>);
"""


def button(root, name):
    return root.get_by_role("button", name=name, exact=True)


def check(browser, bundle, kind):
    home = kind in ("create", "discuss")
    page = browser.new_page(viewport={"width": 390 if home or kind == "history" else 1440, "height": 860})
    page.set_default_timeout(5000)
    host = "http://127.0.0.1:3113"
    prefix = "/atoms-mini"
    index = prefix + ("/" if home else "/w/ui")
    projects = prefix + "/api/projects"
    project = projects + "/project"
    spec = dict(appName="页面", collections=[], pages=[], web=dict(kind="site", title="页面"))
    proposal = dict(id="offer", baseVersionId="v2", source="llm", prompt="上次调整", model="UI",
                    createdAt=2000, changes=[], unchanged=[], impacts=[]) if kind == "candidate" else None
    state = dict(project=dict(id="project", slug="ui", prompt="调整", name="页面", draftVersionId="v2", spec=spec),
                 versions=[dict(id="v2", label="最新", createdAt=2), dict(id="v1", label="首版", createdAt=1)],
                 proposal=proposal, files={}, runs=[], history=[], events=[], diagnostics=[],
                 capabilities=dict(diagnostics=True, compare=True))
    calls, sessions, errors = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route(handler):
        req = handler.request
        assert req.url.startswith(host + "/")
        path = urlsplit(req.url).path
        if path == index:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};'
            doc += 'window.prefix="/atoms-mini";window.fixture=' + json.dumps(state)
            doc += ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(content_type="text/html", body=doc)
        elif path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(path).suffix))
        elif req.method == "POST" and path == prefix + "/api/design-sessions":
            sessions.append(req.post_data_json)
            handler.fulfill(json={"session": {"id": "plan"}})
        elif req.method == "POST" and path == (projects if home else project + "/runs"):
            calls.append(req.post_data_json)
            if len(calls) == 1:
                handler.fulfill(status=502, body="lost response")
            elif len(calls) == 2:
                handler.fulfill(status=409, json={"code": "in_progress", "error": "上次请求尚在处理。"})
            elif kind == "discuss":
                handler.fulfill(json={"clarification": {"question": "补充要求"}})
            elif kind == "create":
                handler.fulfill(json={"project": {"slug": "created"}})
            else:
                handler.fulfill(json={"exchange": {"kind": "answer"}})
        elif req.method == "GET" and path == project:
            handler.fulfill(json=state)
        elif req.method == "GET" and path == project + "/debug":
            handler.fulfill(json={"debugJob": None})
        elif req.method == "GET" and path in (prefix + "/api/preview/project", project + "/versions/v1/preview"):
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        else:
            assert req.method == "GET", req.url
            handler.fulfill(status=404)

    page.route("**/*", route)
    try:
        page.goto(host + index, wait_until="networkidle")
        field = page.get_by_label("应用需求" if home else "项目对话", exact=True)
        text = "创建一个计时器" if home else "这个版本和原来有什么不同？"
        field.fill(text)
        if kind == "history":
            page.locator(".history-btn").click()
            button(page, "只读预览").click()
            dialog = page.get_by_role("dialog", name="历史版本 V1 · 只读预览")
            assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            button(dialog, "引用此版本").click()
            expect(page.locator("[data-message-reference=history]")).to_contain_text("历史版本 V1")
            expect(page.get_by_label("调试模式")).to_be_disabled()
            expect(button(page, "视觉检查")).to_be_disabled()
            assert not calls
        submit = button(page, "开始生成 →" if home else "发送 ⏎")
        for i in range(3):
            expect(field).to_have_value(text)
            submit.click()
            if i < 2:
                expect(submit).to_be_enabled()
        assert len(calls) == 3 and calls[0] == calls[1] == calls[2]
        first = calls[0]
        assert first["prompt"] == text and first["requestId"]
        if home:
            assert set(first) == {"prompt", "requestId"}
            if kind == "discuss":
                expect(page.locator("body")).to_have_attribute("data-next", "/design")
                assert len(sessions) == 1 and sessions[0]["prompt"] == text
                assert sessions[0]["requestId"] != first["requestId"]
            else:
                expect(page.locator("body")).to_have_attribute("data-next", "/w/created")
                assert not sessions
        else:
            expect(field).to_have_value("")
            assert first["view"] == dict(kind=kind, ref="v1" if kind == "history" else "offer")
            if kind == "history":
                assert "debug" not in first and "baseVersionId" not in first
                button(page, "移除引用").click()
            field.fill(text)
            submit.click()
            expect(field).to_have_value("")
            assert len(calls) == 4 and calls[-1]["requestId"] != first["requestId"]
            assert calls[-1]["view"] == (dict(kind="draft", ref="v2") if kind == "history" else first["view"])
            assert calls[-1]["baseVersionId"] == "v2"
        assert not errors, errors
        print("PASS", kind, "unknown outcome and in-progress replay, current object and intent handoff")
    finally:
        page.close()


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    with tempfile.TemporaryDirectory(prefix="atoms-p06-input-") as tmp, sync_playwright() as pw:
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        # Replace only Next navigation in the standalone home page, keep its real component and HTTP behavior.
        router = Path(tmp) / "router.js"
        router.write_text("export const useRouter=()=>({push:path=>document.body.dataset.next=path});", encoding="utf8")
        home_build = fixture["BUILD"].replace("bundle:true", 'bundle:true,alias:{"next/navigation":process.argv[3]}')
        browser = pw.chromium.launch()
        try:
            for entry, build, cases in [(HOME, home_build, ["create", "discuss"]),
                                         (fixture["ENTRY"] + '\nimport "./src/app/protection.css";',
                                          fixture["BUILD"], ["history", "candidate"])]:
                bundle = Path(tmp) / "ui.js"
                subprocess.run(["node", "-e", build, entry, str(bundle), str(router)], env=env, check=True)
                for scenario in cases:
                    check(browser, bundle, scenario)
        finally:
            browser.close()
