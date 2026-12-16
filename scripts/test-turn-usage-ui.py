"""Offline usage disclosure checks for live React components. No provider, DB or public service."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def usage(input_tokens, output_tokens, missing_in=0, missing_out=0, **counts):
    return dict(requests=sum(counts.values()), inputTokens=input_tokens, outputTokens=output_tokens,
                missingInput=missing_in, missingOutput=missing_out,
                stages=[dict(stage=name, requests=count) for name, count in counts.items()])


full = usage(1234567, 640, TASK=1, WEB_GENERATE=1, ACCEPTANCE=1)
partial = usage(125, None, 1, 2, INTENT=1, QUESTION=1)
missing = usage(None, None, 1, 1, WEB_EDIT=1)
debug = usage(1234, 56, 0, 1, PLAN=1, DIAGNOSIS=2, REPAIR=1, DIAGNOSTICS=1)
design = usage(50, 6, ITERATION=1, VISION=1, DEVELOPMENT=2, DEFAULT=1)
zero = usage(0, 0)
stamp = 1800000000000
host = "http://127.0.0.1:3113"


def inspect(row, record):
    count = record["requests"]
    trigger = row.get_by_role("button", name=f"LLM {count} 次，查看用量明细", exact=True)
    expect(trigger).to_have_attribute("data-turn-usage", str(count))
    expect(trigger).to_have_attribute("aria-expanded", "false")
    trigger.press("Enter")
    panel = row.get_by_role("region", name="LLM 用量明细")
    expect(panel).to_be_visible()
    expect(panel).to_have_attribute("data-turn-usage-details", "")
    opened = row.locator("[data-turn-usage]")
    expect(opened).to_have_attribute("aria-expanded", "true")
    assert opened.get_attribute("aria-controls") == panel.get_attribute("id")
    for key, attr in [("inputTokens", "input-tokens"), ("outputTokens", "output-tokens"),
                      ("missingInput", "missing-input"), ("missingOutput", "missing-output")]:
        expect(panel).to_have_attribute("data-" + attr, str(record[key]) if record[key] is not None else "unknown")
    for idx, side in enumerate(("Input", "Output")):
        tokens = record[side.lower() + "Tokens"]
        gap = record["missing" + side]
        detail = panel.locator("dl").first.locator("div").nth(idx)
        expect(detail).to_contain_text(("输入" if idx == 0 else "输出") + " Token")
        expect(detail).to_contain_text("未返回" if tokens is None else ("已知 " if gap else "") + f"{tokens:,}")
        if gap:
            expect(detail).to_contain_text(f"缺少 {gap} 次记录")
    expect(panel.locator("[data-usage-stage]")).to_have_count(len(record["stages"]))
    for stage in record["stages"]:
        line = panel.locator('[data-usage-stage="' + stage["stage"] + '"]')
        expect(line).to_have_attribute("data-requests", str(stage["requests"]))
        expect(line).to_contain_text(f'{stage["requests"]} 次')
        expect(line).not_to_contain_text("其他阶段")
    assert row.evaluate("el=>[el,...el.querySelectorAll('*')].every(n=>!n.clientWidth || n.scrollWidth<=n.clientWidth+1)")
    opened.click()
    expect(panel).to_have_count(0)


def check(browser, bundle, width, discussion):
    page = browser.new_page(viewport={"width": width, "height": 870})
    page.set_default_timeout(6000)
    errors, writes = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    prefix = "/atoms-mini" if width < 500 else ""
    index = prefix + ("/design" if discussion else "/w/ui")
    project = prefix + "/api/projects/project"
    spec = dict(appName="核对", collections=[], pages=[], web=dict(kind="tool", title="核对"))
    run = dict(id="create", status="ready", projectId="project", prompt="创建应用", model="离线核对", mode="create",
               startedAt=stamp, finishedAt=stamp + 119000, source="llm", summary="创建完成", usage=full)
    history = [dict(role="me", text="创建应用", runId="create"),
               dict(role="ai", text="创建完成", runId="create", versionId="v1"),
               dict(role="ai", text="无历史统计", finishedAt=stamp),
               dict(role="ai", text="已有答复", finishedAt=stamp, exchangeKind="answer", usage=partial)]
    offer = dict(id="offer", source="llm", model="离线核对", baseVersionId="v1", changes=[], unchanged=[], impacts=[],
                 createdAt=stamp, preparationMs=3000, usage=missing, prompt="调整颜色")
    job = dict(id="job", baseVersionId="v1", status="needs_review", message="待验证", startedAt=stamp,
               finishedAt=stamp + 18000, prompt="检查", attempts=[], modelCalls=74, usage=debug)
    state = dict(project=dict(id="project", name="核对", slug="ui", spec=spec, draftVersionId="v1", prompt=run["prompt"]),
                 versions=[dict(id="v1", label="首版", runId=run["id"])], proposal=offer, files={}, runs=[run],
                 history=history, capabilities=dict(diagnostics=True, compare=True), events=[], diagnostics=[])
    brief = dict(title="讨论", kind="tool", goal="讨论", audience="", features=[], design="", constraints=[],
                 assumptions=[], outOfScope=[], acceptanceCriteria=[], openQuestions=[])
    session = dict(id="desk", revision=1, status="clarifying", brief=brief, questions=[], source="llm",
                   createdAt=stamp, updatedAt=stamp, messages=[
                       dict(id="m1", role="user", text="讨论需求", ts=stamp),
                       dict(id="m2", role="assistant", text="已整理", ts=stamp + 2000, usage=design),
                       dict(id="m3", role="assistant", text="已有记录", ts=stamp + 3000, usage=zero)])

    def serve(handler):
        req = handler.request
        assert req.url.startswith(host + "/")
        path = urlsplit(req.url).path
        if req.method == "POST":
            writes.append(path)
            assert path == project + "/runs"
            handler.fulfill(status=422, json=dict(error="未通过校验", usage=partial))
        elif path == index:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};'
            doc += 'window.prefix=' + json.dumps(prefix) + ';window.fixture=' + json.dumps(state)
            doc += ';sessionStorage.setItem("studio.design.id","desk");</script>'
            doc += '<link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            handler.fulfill(content_type="text/html", body=doc)
        elif path in ("/ui.css", "/ui.js"):
            handler.fulfill(path=bundle.with_suffix(Path(path).suffix))
        elif path == project:
            handler.fulfill(json=state)
        elif path == project + "/activity":
            handler.fulfill(json={"activity": None})
        elif path == project + "/debug":
            handler.fulfill(json={"debugJob": job})
        elif path == prefix + "/api/design-sessions/desk":
            handler.fulfill(json={"session": session})
        elif path == prefix + "/api/preview/project":
            handler.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:ready"},"*")</script>')
        else:
            handler.fulfill(status=404)

    page.route("**/*", serve)
    try:
        page.goto(host + index, wait_until="networkidle")
        if discussion:
            rows = page.locator(".design-line.assistant [data-turn-footer]")
            expect(rows).to_have_count(2)
            inspect(rows.first, design)
            inspect(rows.last, zero)
            assert not writes
            print("PASS", width, "discussion, stage names, explicit zero")
        else:
            messages = page.locator(".msg:not(.msg-me) [data-turn-footer]")
            expect(messages).to_have_count(3)
            expect(messages.first.locator("[data-duration-ms]")).to_have_attribute("data-duration-ms", "119000")
            expect(messages.first.locator("time")).to_contain_text("完成")
            inspect(messages.first, full)
            expect(messages.nth(1).locator("[data-turn-usage]")).to_have_count(0)
            inspect(messages.last, partial)
            inspect(page.get_by_role("region", name="待确认方案").locator("[data-turn-footer]"), missing)
            report = page.get_by_role("region", name="调试报告")
            inspect(report.locator("[data-turn-footer]"), debug)
            expect(report).not_to_contain_text("74 次")
            assert not writes
            editor = page.get_by_label("项目对话", exact=True)
            editor.fill("请只调整标题")
            editor.press("Enter")
            inspect(page.locator("[data-failed-turn]"), partial)
            assert writes == [project + "/runs"]
            print("PASS", width, "run, legacy, reply, proposal, debug, rejected response and no extra writes")
        assert not errors, errors
    finally:
        page.close()


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    entry = fixture["ENTRY"].replace("initialRuns={[]}", "initialRuns={data.runs}")
    entry = entry.replace("initialHistory={[]}", "initialHistory={data.history}")
    discussion = entry.split("const data=")[0] + """
import DesignDesk from "./src/components/design/DesignDesk";
createRoot(document.getElementById("root")).render(<DesignDesk modelName="离线测试"/>);
"""
    with tempfile.TemporaryDirectory(prefix="atoms-usage-ui-") as tmp, sync_playwright() as pw:
        router = Path(tmp) / "router.js"
        router.write_text("export const useRouter=()=>({});", encoding="utf8")
        stub = fixture["BUILD"].replace("bundle:true", 'bundle:true,alias:{"next/navigation":process.argv[3]}')
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        browser = pw.chromium.launch()
        try:
            for desk in [False, True]:
                bundle = Path(tmp) / "ui.js"
                subprocess.run(["node", "-e", stub if desk else fixture["BUILD"], discussion if desk else entry,
                                str(bundle), str(router)], env=env, check=True)
                for width in (1440, 320):
                    check(browser, bundle, width, desk)
        finally:
            browser.close()
