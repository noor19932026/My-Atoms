"""Offline S4 browser contract for active revisions, cancellation, recovery and separate proposals."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def check(browser, bundle, width, prefix):
    page = browser.new_page(viewport={"width": width, "height": 880})
    page.set_default_timeout(7000)
    host = "http://127.0.0.1:3113"
    path = prefix + "/w/test"
    api = prefix + "/api/projects/project"
    errors, posts, cancels, deferred, reads = [], [], [], [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    spec = dict(appName="测试", web=dict(kind="site", title="测试"), collections=[], pages=[])
    data = dict(project=dict(id="project", slug="test", spec=spec, prompt="测试", name="测试", draftVersionId="v1"),
                versions=[dict(id="v1", label="草稿")], proposal=None, files={}, runs=[], history=[],
                events=[], diagnostics=[], capabilities=dict(diagnostics=True, compare=True))
    active = None
    partial = dict(ref="part_01", passed=["标题字号"], failed=["详情弹层"], unverified=["窄屏"],
                   keep=["放大标题", "保留导航"], exclude=["修改详情"])
    state = "initial"

    def task(key, n, text, status="running"):
        return dict(requestId=key, revision=n, baseVersionId="v1", prompt=text, status=status, summary="正在检查目标")

    def offer(text):
        return dict(id="offer", source="llm", model="离线核对", baseVersionId="v1", changes=[], unchanged=[],
                    impacts=[], prompt=text, createdAt=1234)

    def route(handler):
        nonlocal active
        req = handler.request
        assert req.url.startswith(host + "/")
        url = urlsplit(req.url)
        if url.path == path:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};'
            doc += 'window.prefix=' + json.dumps(prefix) + ";window.fixture=" + json.dumps(data)
            doc += ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(content_type="text/html", body=doc)
        elif url.path in ("/ui.js", "/ui.css"):
            handler.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif url.path == api + "/activity" and req.method == "GET":
            reads.append(state)
            report = dict(partial, keep=[]) if state == "inseparable" else None
            handler.fulfill(json=dict(activity=active, partial=report))
        elif url.path == api + "/activity" and req.method == "POST":
            cancels.append(req.post_data_json)
            assert cancels[-1] == dict(requestId=active["requestId"], revision=active["revision"])
            active.update(status="cancelled", summary="已停止接收结果，原草稿保留。")
            handler.fulfill(json=dict(activity=active))
        elif url.path == api + "/runs" and req.method == "POST":
            body = req.post_data_json
            posts.append(body)
            key, text = body["requestId"], body["prompt"]
            assert body["baseVersionId"] == "v1"
            if state == "initial":
                active = task(key, 1, text)
                deferred.append(handler)
            elif state in ("ask", "correct"):
                assert set(body) == {"requestId", "baseVersionId", "prompt", "parent"}
                assert body["parent"] == dict(requestId=posts[0]["requestId"], revision=1)
                if state == "ask":
                    handler.fulfill(json=dict(exchange=dict(kind="answer", text="原任务正在核对标题，草稿未改变。")))
                else:
                    active = task(key, 2, text)
                    deferred.append(handler)
            elif state == "partial":
                handler.fulfill(status=422, json=dict(error="有项目未通过，保留原稿。", partial=partial))
            elif state == "rebuild":
                assert body == dict(requestId=key, baseVersionId="v1", prompt="\n".join(partial["keep"]),
                                    partialRef=partial["ref"])
                data["proposal"] = offer(text)
                handler.fulfill(json=dict(proposal=data["proposal"]))
            else:
                raise AssertionError(("unexpected user message", state))
        elif req.method == "GET" and url.path == api:
            handler.fulfill(json=data)
        elif req.method == "GET" and url.path == api + "/debug":
            handler.fulfill(json=dict(debugJob=None))
        elif req.method == "GET" and url.path == prefix + "/api/preview/project":
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        else:
            assert req.method == "GET", url.path
            handler.fulfill(status=404)

    page.route("**/*", route)
    active_panel = page.get_by_role("region", name="在途任务")
    result = page.get_by_role("region", name="任务结果")
    progress = page.get_by_role("region", name="部分成果")
    candidate = page.get_by_role("region", name="待确认方案")
    extra = page.get_by_label("补充或追问", exact=True)
    original = page.get_by_label("项目对话", exact=True)
    try:
        page.goto(host + path, wait_until="networkidle")
        assert reads == ["initial"]
        original.fill("让标题加粗")
        original.press("Enter")
        expect(active_panel).to_contain_text("让标题加粗")
        expect(original).to_be_hidden()
        state = "ask"
        extra.fill("现在做到哪了")
        button(page, "发送补充").click()
        expect(active_panel).to_contain_text("原任务正在核对标题")
        assert len(posts) == 2 and active["revision"] == 1
        state = "correct"
        extra.fill("改成只放大字号")
        extra.press("Enter")
        expect(active_panel).to_contain_text("改成只放大字号")
        expect(active_panel).to_contain_text("第 2 版要求")
        expect(extra).to_have_value("")
        assert len(set(row["requestId"] for row in posts)) == 3
        deferred.pop(0).fulfill(status=409, json=dict(error="不得展示过期错误"))
        assert active_panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        button(page, "停止任务").click()
        expect(result).to_contain_text("已停止接收结果")
        deferred.pop(0).fulfill(json=dict(exchange=dict(text="不得展示迟到答复")))
        expect(original).to_be_enabled()
        assert cancels == [dict(requestId=posts[-1]["requestId"], revision=2)]
        idle = len(reads)
        page.wait_for_timeout(1800)
        assert len(reads) == idle and "不得展示" not in page.locator("body").inner_text()
        assert not errors
        print("PASS", width, "ask, corrected revision, exact cancellation, no late response or idle polling")

        state = "recovered"
        active = task("saved", 3, "恢复的任务", "checking")
        page.reload(wait_until="networkidle")
        expect(active_panel).to_contain_text("恢复的任务")
        expect(button(page, "发送补充")).to_be_disabled()
        active.update(status="running")
        expect(extra).to_be_editable()
        data["proposal"] = offer("恢复后可核对的目标")
        active.update(status="completed", summary="处理完毕。")
        expect(candidate).to_contain_text("恢复后可核对的目标")
        expect(active_panel).to_have_count(0)
        assert len(posts) == 3 and not errors
        print("PASS", width, "reload recovers paused work and refreshes the proposal without reposting")

        state = "inseparable"
        data["proposal"] = None
        active.update(status="failed", summary="任务未完成。")
        page.reload(wait_until="networkidle")
        expect(progress).to_contain_text("无法单独交付")
        expect(button(page, "按保留目标重新生成")).to_have_count(0)
        state = "partial"
        original.fill("修改详情和标题，保留导航")
        original.press("Enter")
        expect(progress).to_contain_text("有项目未通过")
        expect(original).to_have_value("修改详情和标题，保留导航")
        for line in ("已通过 · 1 项", "未通过 · 1 项", "未验证 · 1 项", *partial["keep"], *partial["exclude"]):
            expect(progress).to_contain_text(line)
        assert len(posts) == 4
        assert progress.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        state = "rebuild"
        button(page, "按保留目标重新生成").click()
        expect(candidate).to_contain_text("放大标题")
        expect(candidate).not_to_contain_text("修改详情")
        expect(button(candidate, "应用到草稿")).to_be_enabled()
        assert len(posts) == 5 and len(set(row["requestId"] for row in posts)) == 5
        assert len(data["versions"]) == 1 and not errors
        print("PASS", width, "partial and inseparable results, independent proposal requires separate confirmation")
    finally:
        page.close()


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    with tempfile.TemporaryDirectory(prefix="atoms-p06-activity-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", fixture["BUILD"], fixture["ENTRY"], str(bundle)], env=env, check=True)
        browser = pw.chromium.launch()
        try:
            check(browser, bundle, 1440, "")
            check(browser, bundle, 320, "/atoms-mini")
        finally:
            browser.close()
