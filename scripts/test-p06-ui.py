"""S1-04 offline browser contract. Intercept all traffic, never invoke a model or a live project."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def check(browser, bundle, prefix, width, kind, gate=None):
    page = browser.new_page(viewport={"width": width, "height": 820})
    page.set_default_timeout(5500)
    host = "http://127.0.0.1:3113"
    workspace = prefix + "/w/ui"
    agent = prefix + "/api/agent/requests"
    project = prefix + "/api/projects/project"
    spec = dict(appName="查证", collections=[], pages=[])
    if kind != "data":
        spec["web"] = dict(kind=kind, title="查证")
    state = dict(project=dict(id="project", slug="ui", name="查证", spec=spec, draftVersionId="v1", prompt="检查"),
                 versions=[dict(id="v1", label="草稿")], proposal=None, files={}, runs=[], history=[],
                 capabilities=dict(diagnostics=True, compare=True), events=[], diagnostics=[])
    state["allowReproduction"] = gate != "disabled"
    state["modelEnabled"] = gate != "offline"
    if gate == "proposal":
        state["proposal"] = dict(id="offer", baseVersionId="v1", source="llm", prompt="调整", model="UI",
                                 createdAt=1, changes=[], unchanged=[], impacts=[])
    if gate == "clarify":
        state["history"] = [dict(role="ai", exchangeKind="clarify", text="请选择区域", choices=["上", "下"])]
    job = dict(id="busy", baseVersionId="v1", prompt="检查", attempts=[], status="planning",
               startedAt=1000) if gate == "busy" else None
    errors, posts, streams, reads, cancels, reproductions = [], [], [], [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    query = "刚才怎么没改好？"
    task = "job_" + "x" * 80
    answer = "上次构建没有完成，草稿未改变。"
    identity = dict(protocol="p06.v1")

    def snapshot(terminal=None):
        status = {None: "investigating", "completed": "delivered", "cancelled": "cancelled", "blocked": "blocked"}
        view = dict(**identity, task=dict(taskId="t8", state=status[terminal], revision=1, lastMessageSeq=1,
                                          baseVersionId="v1"), terminal=terminal, lastSeq=4 if terminal else 2,
                    summary="正在查询失败记录。", actions=["reply"] if terminal else ["cancel"])
        if terminal == "completed":
            view.update(resultRef=task, result=dict(text=answer, evidence=["e1", "e2"]), summary="已查明。")
        elif terminal == "blocked":
            view.update(code="model_unavailable", summary="模型未启用，问题已保留。", actions=["retry"])
        elif terminal == "cancelled":
            view.update(summary="已停止接收结果。")
        return view

    def event(seq, name, message):
        payload = dict(**identity, taskId="t8", seq=seq, revision=1, at=1000, kind=name, summary=message)
        return f"id: {seq}\ndata: {json.dumps(payload)}\n\n"

    def route(handler):
        req = handler.request
        url = urlsplit(req.url)
        assert req.url.startswith(host + "/"), req.url
        if url.path == workspace:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};window.prefix='
            doc += json.dumps(prefix) + ";window.fixture=" + json.dumps(state)
            doc += ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(body=doc, content_type="text/html")
        elif url.path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif req.method == "POST" and url.path == agent:
            payload = req.post_data_json
            posts.append(payload)
            identity["requestId"] = payload["requestId"]
            assert payload == dict(**identity, conversationRef="project", view=dict(kind="draft", ref="v1"), text=query)
            if len(posts) == 4:
                handler.fulfill(status=502, body="unavailable")
            else:
                handler.fulfill(status=202, json=dict(**identity, receivedAt=1, lastSeq=4 if gate or len(posts) >= 5 else 1,
                                                      progressPath=agent + "/" + payload["requestId"]))
        elif url.path.startswith(agent + "/"):
            base = agent + "/" + identity["requestId"]
            if url.path == base + "/stream":
                assert req.method == "GET"
                streams.append((int(parse_qs(url.query)["after"][0]), handler))
            elif url.path == base + "/cancel":
                assert req.method == "POST"
                body = req.post_data_json
                cancels.append(body)
                assert body["expectedRevision"] == 1 and body["requestId"] != identity["requestId"]
                handler.fulfill(json=snapshot("cancelled"))
            else:
                assert req.method == "GET" and url.path == base
                reads.append(handler)
        elif req.method == "GET" and url.path == project:
            handler.fulfill(json=state)
        elif req.method == "GET" and url.path in (project + "/debug", project + "/debug/busy"):
            handler.fulfill(json={"debugJob": job})
        elif req.method == "POST" and url.path == project + "/debug":
            reproductions.append(req.post_data_json)
            handler.fulfill(status=503, json={"error": "离线测试未执行复现。"})
        elif req.method == "GET" and url.path == project + "/protection":
            handler.fulfill(json={"protection": {"revision": 0, "rules": [], "pending": None}})
        elif req.method == "GET" and url.path == prefix + "/api/preview/project":
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        else:
            assert req.method == "GET", (req.method, url.path)
            handler.fulfill(status=404)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def take(queue):
        for _ in range(80):
            if queue:
                return queue.pop(0)
            page.wait_for_timeout(50)
        raise AssertionError((errors, page.locator("body").inner_text()[-300:]))

    def stream(seq, body):
        after, response = take(streams)
        assert seq == after
        response.fulfill(content_type="text/event-stream", body=body)

    page.route("**/*", route)
    editor = page.get_by_label("只读追问", exact=True)
    card = page.get_by_role("region", name="上次任务查证")
    content = page.locator("[data-agent-answer]")
    original = page.get_by_label("项目对话", exact=True)
    transfer = button("转到仅复现")
    mode = page.get_by_label("调试模式", exact=True)
    no_record = dict(code="tool_unavailable", summary="缺少复现记录。")
    try:
        page.goto(host + workspace, wait_until="networkidle")
        if not gate:
            original.fill("不能误发这条编辑指令")
        button("查上次任务").click()
        expect(original).to_be_hidden()
        if gate:
            editor.fill(query)
            editor.press("Enter")
            take(reads).fulfill(json={**snapshot("blocked"), **no_record})
            expect(card).to_contain_text(no_record["summary"])
            expect(transfer).to_have_count(0)
            assert len(posts) == 1 and not reproductions and not errors, errors
            print("PASS", gate, "no reproduction shortcut when unavailable")
            return
        editor.fill("字" * 4001)
        expect(button("发送追问")).to_be_disabled()
        editor.fill(query)
        editor.press("Enter")
        expect(card).to_contain_text("已受理")
        expect(button("停止追问")).to_be_visible()
        expect(content).to_have_count(0)
        # Replay and gap. Recover the authoritative cursor before opening the next stream.
        stream(1, event(2, "understood", "已理解你的追问。") + event(2, "understood", "重复项") +
               event(4, "completed", "缺失事件"))
        expect(card).to_contain_text("已理解你的追问。")
        expect(card).not_to_contain_text("重复项")
        take(reads).fulfill(json=snapshot())
        stream(2, event(3, "evidence_ready", "已有报告"))
        # A closed stream without a terminal event must recover via GET, never POST.
        take(reads).fulfill(json=snapshot("completed"))
        expect(content).to_have_text(answer)
        expect(card).to_contain_text("已理解你的追问。")
        evidence = card.locator("details[data-agent-evidence]")
        summary = evidence.locator("summary")
        expect(summary).to_have_text("草稿 V1 · 查看 2 条证据")
        expect(evidence.locator("span").first).to_be_hidden()
        summary.click()
        expect(evidence.get_by_text("任务 " + task, exact=True)).to_be_visible()
        expect(evidence.get_by_text("[证据 e1]", exact=True)).to_be_visible()
        expect(evidence.get_by_text("[证据 e2]", exact=True)).to_be_visible()
        assert card.evaluate("""el => el.offsetWidth <= el.parentElement.clientWidth
            && [el,...el.querySelectorAll('*')].every(n=>n.scrollWidth <= n.clientWidth+1 || !n.clientWidth)""")
        assert query not in page.evaluate("JSON.stringify(sessionStorage)")
        assert len(posts) == 1
        print("PASS", kind, width, "receipt, progress, replay, gap, reconnect, evidence and layout")
        transfer.click()
        expect(mode).to_have_value("reproduce")
        expect(original).to_be_focused()
        expect(original).to_have_value("不能误发这条编辑指令")
        expect(page.locator(".chat-box")).to_contain_text("点击「发送」后才会开始")
        assert len(posts) == 1 and not reproductions
        page.reload(wait_until="networkidle")
        button("查上次任务").click()
        take(reads).fulfill(json=snapshot("completed"))
        expect(content).to_have_text(answer)
        assert len(posts) == 1
        editor.fill(query)
        button("发送追问").click()
        stream(1, event(2, "understood", "已理解第二次问题") + event(4, "completed", "缺失事件"))
        late = take(reads)
        button("停止追问").click()
        expect(card).to_contain_text("已停止接收结果")
        late.fulfill(json=snapshot("completed"))
        expect(content).to_have_count(0)
        expect(editor).to_have_value(query)
        assert len(cancels) == 1 and posts[0]["requestId"] != posts[1]["requestId"]
        editor.press("Enter")
        stream(1, event(2, "failed", "缺少错误码"))
        take(reads).fulfill(json=snapshot("blocked"))
        expect(card).to_contain_text("模型未启用")
        expect(transfer).to_have_count(0)
        expect(editor).to_have_value(query)
        editor.press("Enter")
        expect(card).to_contain_text("未收到受理回执")
        editor.press("Enter")
        take(reads).fulfill(json=snapshot("completed"))
        expect(content).to_have_text(answer)
        assert len(posts) == 5 and posts[-1] == posts[-2] and posts[-2] != posts[-3]
        button("返回对话").click()
        original.fill("未发送的编辑草稿")
        button("查上次任务").click()
        editor.fill(query)
        editor.press("Enter")
        take(reads).fulfill(json={**snapshot("blocked"), **no_record, "actions": []})
        expect(card).to_contain_text(no_record["summary"])
        expect(transfer).to_have_count(0)
        editor.press("Enter")
        take(reads).fulfill(json={**snapshot("blocked"), **no_record})
        transfer.click()
        expect(mode).to_have_value("reproduce")
        expect(original).to_be_focused()
        expect(original).to_have_value("未发送的编辑草稿")
        original.fill("开始后没有响应")
        original.press("Enter")
        assert len(posts) == 7 and not reproductions
        button("发送").click()
        expect(page.locator(".request-error")).to_contain_text("离线测试未执行复现。")
        assert len(reproductions) == 1 and reproductions[0]["mode"] == "reproduce"
        assert reproductions[0]["prompt"] == "开始后没有响应" and "issueId" not in reproductions[0]
        expect(mode).to_have_value("reproduce")
        assert not streams and not reads and not errors, errors
        print("PASS", kind, width, "draft isolation, reload, cancellation, late result, failure and idempotent retry")
        print("PASS", kind, width, "reproduction requires explicit send, no auto mode or draft replacement")
    finally:
        page.close()


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    entry = fixture["ENTRY"].replace("modelEnabled={true}",
            "modelEnabled={data.modelEnabled} readOnlyAgent={true} allowReproduction={data.allowReproduction}")
    entry = entry.replace("initialHistory={[]}", "initialHistory={data.history}")
    with tempfile.TemporaryDirectory(prefix="atoms-p06-ui-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", fixture["BUILD"], entry, str(bundle)], check=True, env=env)
        browser = pw.chromium.launch()
        try:
            for path, width, kind in [("", 1440, "site"), ("/atoms-mini", 320, "data")]:
                check(browser, bundle, path, width, kind)
            for gate in ["proposal", "clarify", "disabled", "offline", "busy"]:
                check(browser, bundle, "/atoms-mini", 390, "game", gate)
        finally:
            browser.close()
