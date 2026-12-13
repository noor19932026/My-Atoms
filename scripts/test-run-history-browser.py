"""Run against an isolated offline instance. No writes outside the test project."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost"}
prompt = "给会员加一个可选生日字段"


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def send(page, text):
    page.get_by_label("项目对话").fill(text)
    button(page, "发送 ⏎").click()


def ask_fields(page):
    button(page, "查看字段").click()
    expect(page.get_by_label("项目对话")).to_have_value("这个应用有哪些字段？")
    button(page, "发送 ⏎").click()


def check_history(page, state):
    lines = page.locator(".chat > .msg")
    expect(lines).to_have_count(len(state["history"]))
    versions = {v["runId"]: v["id"] for v in state["versions"]}
    cards = page.locator(".chat .version-card")
    expect(cards).to_have_count(len(versions))
    for i, line in enumerate(state["history"]):
        row = lines.nth(i)
        run = line.get("runId")
        assert row.get_attribute("data-run-id") == run
        reply = bool(run) and line["role"] == "ai"
        expect(row.locator(".task-steps")).to_have_count(int(reply))
        if run:
            assert line.get("versionId") == versions.get(run)
        card = row.locator(".version-card")
        if reply and run in versions:
            expect(card).to_have_attribute("data-version-id", versions[run])
        else:
            expect(card).to_have_count(0)


def replay_stream(route):
    # Replay the entire original stream when the same EventSource reconnects,
    # irrespective of how far its consumer got before the interruption.
    assert route.request.resource_type == "eventsource"
    if not replay:
        stream = route.fetch().text()
        chunks = stream.split("\n\n")
        split = next(i for i, chunk in enumerate(chunks) if '"run.done"' in chunk)
        prefix = "\n\n".join(chunks[1:split]) + "\n\n"
        assert '"preview.ready"' in prefix
        replay.append((route.request.url, stream))
        route.fulfill(content_type="text/event-stream", body="retry: 1800\n\n" + prefix)
    else:
        replay.append((route.request.url, ""))
        route.fulfill(content_type="text/event-stream", body=replay[0][1])


def conflicting_history(route):
    # A controlled GET fixture exercises cancellation/failure without racing
    # the local compiler. Untagged text deliberately matches real task pairs.
    state = route.fetch().json()
    first = state["runs"][0]
    additions = [{"role": "me", "text": first["prompt"]},
                 {"role": "ai", "text": first["summary"]}]
    for status in ("cancelled", "failed"):
        run_id = "fixture-" + status
        state["runs"].insert(0, dict(first, id=run_id, status=status, error="任务结束"))
        additions.extend([{"role": "me", "text": prompt, "runId": run_id},
                          {"role": "ai", "text": "任务结束", "runId": run_id}])
    state["history"][0:0] = additions
    # Force ID matching even when two tasks have identical wording.
    state["history"][len(additions) + 1]["text"] = "重新整理后的回复"
    state["events"] *= 2
    route.fulfill(json=state)


def legacy_history(route):
    state = route.fetch().json()
    for line in state["history"]:
        line.pop("runId", None)
        line.pop("versionId", None)
    for version in state["versions"]:
        version.pop("runId", None)
    route.fulfill(json=state)


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        page = browser.new_page(viewport={"width": 1370, "height": 910})
        page.set_default_timeout(15000)
        errors, replay = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base, wait_until="networkidle")
        button(page, "健身房预约").click()
        button(page, "开始生成 →").click()
        page.wait_for_url("**/w/*")
        expect(page.locator(".version-card")).to_have_count(1)
        project = base + page.locator(".export-btn").get_attribute("href").removesuffix("/export")
        send(page, prompt)
        button(page.get_by_role("region", name="待确认方案"), "取消").click()
        expect(page.locator(".proposal-card")).to_have_count(0)
        send(page, "加一个来源字段")
        expect(page.get_by_text("加到哪个模块", exact=False)).to_be_visible()
        button(page, "暂不回答").click()
        ask_fields(page)
        expect(page.get_by_text("* 为必填字段。", exact=False)).to_be_visible()
        send(page, prompt)
        page.route("**/api/runs/*/stream", replay_stream, times=2)
        button(page, "应用到草稿").click()
        expect(button(page, "重新同步")).to_be_visible()
        button(page, "代码").click()
        expect(page.locator(".version-card")).to_have_count(2, timeout=15000)
        expect(button(page, "代码")).to_have_attribute("aria-pressed", "true")
        assert len(replay) == 2 and replay[0][0] == replay[1][0]
        print("PASS SSE 断开后重连同一任务，重放不切换代码页或重复生成卡片", flush=True)

        button(page, "版本 2 ▾").click()
        button(page, "恢复草稿").click()
        expect(page.locator(".version-card")).to_have_count(3)
        ask_fields(page)
        expect(page.get_by_text("* 为必填字段。", exact=False)).to_have_count(2)
        send(page, prompt)
        button(page, "应用到草稿").click()
        expect(page.locator(".version-card")).to_have_count(4)
        state = page.request.get(project).json()
        assert len([r for r in state["runs"] if r["prompt"] == prompt]) == 2
        assert any(r["mode"] == "restore" for r in state["runs"])
        check_history(page, state)
        page.reload(wait_until="networkidle")
        check_history(page, state)
        print("PASS 取消方案、澄清、问答、重复修改、恢复、首次渲染与项目刷新逐条对应", flush=True)

        page.route(project, conflicting_history, times=1)
        with page.expect_response(project) as data:
            ask_fields(page)
        check_history(page, data.value.json())
        latest = page.locator(".chat .task-steps").last
        latest.locator(".step-toggle").click()
        expect(latest.get_by_text("预览已更新", exact=True)).to_have_count(1)
        page.route(project, legacy_history, times=1)
        with page.expect_response(project):
            ask_fields(page)
        expect(page.locator(".chat > .msg-me[data-run-id]")).to_have_count(0)
        ids = page.locator(".version-card").evaluate_all("cards => cards.map(c => c.dataset.versionId)")
        assert ids == [v["id"] for v in reversed(state["versions"])]
        page.reload(wait_until="networkidle")
        check_history(page, page.request.get(project).json())
        assert not errors, errors
        print("PASS 模拟取消和失败任务、同文问答、重复事件、全量旧格式和恢复正常历史")
    finally:
        browser.close()
