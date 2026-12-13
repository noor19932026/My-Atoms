"""Opt-in live browser check. Run after npm run build with an isolated model environment.

python -X utf8 scripts/test-generation-repair-live.py --live
Uses a new temporary database and a fresh browser author, never publishes or reuses a project.
"""
import argparse
import json
import os
import re
import socket
import sqlite3
import subprocess
import tempfile
import time
from contextlib import closing
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model

HOST = "127.0.0.1"
PORT = 3114
BASE = f"http://{HOST}:{PORT}"
PROMPT = (
    "做一个极简的开发者 JSON 格式化工具。页面仅含一个空白多行输入框、一个名为「格式化」的按钮和结果区。"
    "点击时直接调用 JSON.parse 解析输入，再用两格缩进输出漂亮的 JSON。"
    "工具用来演示原生解析器的异常传播。输入必须允许任意文本。解析失败时必须让原生 SyntaxError 冒泡到宿主，"
    "禁止使用 try/catch，禁止预先验证，禁止将异常转换为字符串输出。"
    "请保留按钮文字，结果使用 pre 显示。不要加载样例或外部资源。"
)


def run(browser, folder):
    ctx = browser.new_context(viewport={"width": 1440, "height": 920})
    page = ctx.new_page()
    result = ctx.request.post(BASE + "/api/projects", data={"prompt": PROMPT})
    assert result.ok and "project" in result.json(), "未创建项目，检查模型与直接开发入口"
    project = result.json()["project"]
    api = BASE + "/api/projects/" + project["id"]

    def state():
        response = ctx.request.get(api)
        assert response.ok
        return response.json()

    def calls():
        with closing(sqlite3.connect((folder / "platform.sqlite").as_uri() + "?mode=ro", uri=True)) as db:
            return db.execute("SELECT COUNT(*) FROM requests WHERE model=1").fetchone()[0]

    def button(parent, name):
        return parent.get_by_role("button", name=name, exact=True)

    deadline = time.monotonic() + 365
    while time.monotonic() < deadline:
        initial = state()
        if initial["runs"][-1].get("finishedAt"):
            break
        time.sleep(1)
    task = initial["runs"][-1]
    assert task.get("source") == "llm" and task["model"] == expected_model() and len(initial["versions"]) == 1, task.get("error")
    baseline = initial["project"]["draftVersionId"]
    page.goto(BASE + "/w/" + project["slug"], wait_until="networkidle")
    frame = page.frame_locator('iframe[title="应用预览"]')
    field = frame.locator("textarea")
    action = button(frame, "格式化")

    def valid(payload):
        field.fill(json.dumps(payload, separators=(",", ":")))
        action.click()
        output = frame.locator("pre:visible").first
        expect(output).to_contain_text(next(iter(payload)))
        result = output.inner_text()
        assert "\n" in result and json.loads(result) == payload

    valid({"value": 42})
    print("PASS", expected_model(), "直接开发并运行有效输入", flush=True)
    field.fill("{")
    action.click()
    button(page.locator(".tool-list"), "诊断").click()
    logs = page.get_by_role("region", name="运行日志")
    error = logs.locator('li[data-level="error"]').filter(has_text="SyntaxError").first
    if not logs.locator('li[data-level="error"]').count():
        page.wait_for_timeout(750)
    if not error.count():
        raise AssertionError("模型生成的页面没有产生原生 SyntaxError，无法验收该场景，未伪造异常或提交修复")
    expect(error).to_be_visible()
    expect(error.locator('button[title="定位源码"]').first).to_contain_text("src/App.tsx:")
    logs.screenshot(path=folder / "diagnostic.png")
    entry = button(error, "让 AI 修复")
    dialog = page.get_by_role("dialog", name="让 AI 修复")
    generated = calls()
    entry.click()
    assert dialog.locator("pre").text_content() == initial["files"]["src/App.tsx"]
    dialog.screenshot(path=folder / "authorization.png")
    button(dialog, "取消").click()
    assert calls() == generated and not state()["proposal"]

    for bad in ({"consent": False}, {"versionId": "stale"}):
        rejected = ctx.request.post(api + "/diagnostics", data={
            "action": "repair", "consent": True, "versionId": baseline,
            "log": {"level": "error", "kind": "runtime", "message": "SyntaxError", "frames": []}, **bad,
        })
        assert rejected.status == (409 if "versionId" in bad else 400)
    assert calls() == generated and state()["versions"] == initial["versions"]
    print("PASS 复现真实异常，取消授权和过期请求均未调用模型", flush=True)

    entry.click()
    with page.expect_response(lambda r: r.url == api + "/diagnostics" and
                              r.request.post_data_json.get("action") == "repair", timeout=340000) as response:
        button(dialog, "发送并生成修复方案").click()
    reply = response.value
    assert reply.ok, reply.json().get("error")
    params = reply.request.post_data_json
    assert set(params) == {"action", "consent", "versionId", "log"} and params["consent"] is True
    assert set(params["log"]) == {"level", "kind", "message", "frames"}
    assert all(set(f) == {"file", "line", "column"} for f in params["log"]["frames"])
    proposal = reply.json()["proposal"]
    assert proposal["model"] == expected_model() and proposal["repair"]["diff"]["path"] == "src/App.tsx"
    proof = proposal["repair"]["replay"]
    assert proof["status"] == "passed" and proof["detail"], "候选尚无真实的行为复验证据"
    assert "spec" not in proposal and "log" not in proposal and proposal["baseVersionId"] == baseline
    prepared = calls()
    assert prepared > generated
    pending = state()
    for field_name in ("project", "versions", "runs", "balance", "files", "deployment"):
        assert pending[field_name] == initial[field_name]
    # A concurrent repair cannot replace a pending proposal or spend another call.
    assert ctx.request.post(api + "/diagnostics", data=params).status == 409
    assert state()["proposal"]["id"] == proposal["id"] and calls() == prepared
    page.reload(wait_until="networkidle")
    card = page.get_by_role("region", name="待确认方案")
    expect(card).to_contain_text("AI 修复方案")
    card.locator(".changed-file summary").click()
    card.screenshot(path=folder / "proposal.png")
    print("PASS 方案已编译并保存，刷新及重复提交未改草稿或触发模型", flush=True)
    confirm = api + "/proposals/" + proposal["id"]
    with page.expect_response(confirm) as accepted:
        button(card, "应用到草稿").click()
    assert accepted.value.ok
    task_id = accepted.value.json()["run"]["id"]
    expect(page.locator('iframe[title="应用预览"][src*="' + baseline + '"]')).to_have_count(0, timeout=45000)
    expect(field).to_be_visible()
    replay = ctx.request.post(confirm, data={"action": "confirm"}).json()
    assert replay["replay"] and replay["run"]["id"] == task_id
    assert ctx.request.post(api + "/diagnostics", data=params).status == 409
    after = state()
    assert len(after["versions"]) == 2 and not after["proposal"] and not after["deployment"]
    assert after["files"]["src/styles.css"] == initial["files"]["src/styles.css"]
    assert after["files"]["src/App.tsx"] != initial["files"]["src/App.tsx"] and calls() == prepared
    assert after["runs"][-1]["source"] == "llm" and after["runs"][-1]["id"] == task_id
    assert after["runs"][-1]["summary"].splitlines()[0] == "修复已应用 · 已验证"
    errors = []
    page.on("pageerror", lambda e: errors.append(e))
    valid({"value": 42})
    field.fill("{")
    action.click()
    page.wait_for_timeout(500)
    failed = frame.locator("#root").inner_text()
    assert not re.search(r'"value"\s*:\s*42\b', failed), "非法输入后仍可见旧结果"
    assert re.search(r"错误|失败|不合法|不正确|有误|无效|非法|请检查|无法解析|error|invalid|unexpected", failed, re.I)
    valid({"next": 73})
    page.locator(".work-pane").screenshot(path=folder / "retested.png")
    button(page.locator(".tool-list"), "诊断").click()
    expect(logs).to_contain_text("草稿 V2")
    expect(logs.locator('li[data-level="error"]')).to_have_count(0)
    assert not errors
    print(f"PASS V2 预览复测非法与合法输入，重复确认未新建版本。创建调用 {generated}，修复调用 {prepared-generated}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--live", action="store_true", help="使用当前配置的模型，消耗模型额度")
    legacy_flag = "--live-qwen-plus"
    group.add_argument(legacy_flag, dest="legacy", action="store_true", help="仅限旧命令指定的模型")
    args = parser.parse_args()
    model = expected_model()
    if args.legacy and f"--live-{model}" != legacy_flag:
        parser.error("模型与指定验收目标不符，请检查 .env")
    if not Path(".next/BUILD_ID").exists():
        raise SystemExit("需要本地生产构建")
    with socket.socket() as sock:
        sock.bind((HOST, PORT))
    target = Path(tempfile.mkdtemp(prefix="atoms-generation-repair-"))
    print("本机隔离测试目录", target, flush=True)
    env = dict(os.environ, ATOMS_DATA_DIR=str(target), NEXT_TELEMETRY_DISABLED="1")
    server = subprocess.Popen(["node", "node_modules/next/dist/bin/next", "start", "-H", HOST, "-p", str(PORT)],
                              env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        for _ in range(80):
            assert server.poll() is None, "验收实例未启动"
            try:
                with urlopen(BASE + "/api/projects", timeout=2) as response:
                    assert response.status == 200
                break
            except OSError:
                time.sleep(0.2)
        else:
            raise RuntimeError("等待验收实例超时")
        with sync_playwright() as api:
            browser = api.chromium.launch()
            try:
                run(browser, target)
            finally:
                browser.close()
    finally:
        if server.poll() is None:
            server.terminate()
            server.wait(timeout=15)
