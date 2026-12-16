"""Started only by test-p06-readonly.mjs, with a temporary local author."""
import json
import os
from time import perf_counter
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def check(browser):
    base = os.environ["ATOMS_BASE_URL"]
    url = urlsplit(base)
    assert url.scheme == "http" and url.hostname == "127.0.0.1" and url.port
    live = os.environ["P06_LIVE"] == "1"
    variant = os.environ["P06_VARIANT"] == "1"
    page = browser.new_page(viewport={"width": 1420, "height": 930})
    page.context.add_cookies([dict(name="atoms_author", value=os.environ["P06_AUTHOR"], url=base + "/")])
    page.set_default_timeout(12000)
    page.goto(base + "/w/" + os.environ["P06_SLUG"], wait_until="networkidle")
    page.get_by_role("button", name="查上次任务", exact=True).click()
    box = page.get_by_label("只读追问", exact=True)
    question = "上一个没弄成是咋回事" if variant else "刚才为什么修改失败了？"
    box.fill(question)
    endpoint = base + "/api/agent/requests"
    with page.expect_response(lambda r: r.url == endpoint and r.request.method == "POST") as pending:
        start = perf_counter()
        box.press("Enter")
    response = pending.value
    assert response.status == 202
    ack = response.json()
    receipt_ms = round((perf_counter() - start) * 1000)
    assert ack["lastSeq"] == 1
    progress = endpoint + "/" + ack["requestId"]
    assert urlsplit(progress).path == ack["progressPath"]
    # Repeat the same transport request while the model is still running.
    payload = response.request.post_data_json
    assert page.request.post(endpoint, data=payload).status == 202
    end = page.locator(", ".join('[data-agent-phase="' + state + '"]' for state in
                                 ("completed", "waiting_for_user", "blocked", "failed", "cancelled")))
    end.wait_for(state="visible", timeout=60000)
    visible_ms = round((perf_counter() - start) * 1000)
    snapshot = page.request.get(progress).json()
    print(json.dumps(dict(live=live, variant=variant, receiptMs=receipt_ms, visibleMs=visible_ms,
                          terminal=snapshot["terminal"], error=snapshot.get("code"))), flush=True)
    assert snapshot["terminal"] == ("completed" if live else "blocked")
    if live:
        usage = snapshot["usage"]
        assert usage["requests"] == 1 and usage["stages"] == [{"stage": "TASK", "requests": 1}]
        assert usage["inputTokens"] > 0 and usage["outputTokens"] > 0
        end.locator("[data-turn-usage='1']").click()
        panel = end.locator("[data-turn-usage-details]")
        assert panel.get_attribute("data-input-tokens") == str(usage["inputTokens"])
        assert panel.get_attribute("data-output-tokens") == str(usage["outputTokens"])
        assert snapshot["resultRef"] == os.environ["P06_JOB"]
        assert "出现开放提示" in page.locator("[data-agent-answer]").inner_text()
        assert snapshot["result"]["evidence"]
        evidence = page.locator("[data-agent-evidence]")
        evidence.locator("summary").click()
        assert os.environ["P06_JOB"] in evidence.inner_text()
        assert all(ref in evidence.inner_text() for ref in snapshot["result"]["evidence"])
    else:
        assert "usage" not in snapshot
        assert snapshot["code"] == "model_unavailable" and box.input_value() == question
    assert page.request.post(endpoint, data={**payload, "text": "其它问题"}).status == 409
    visitor = browser.new_context()
    try:
        assert visitor.request.get(progress).status == 404
        assert visitor.request.get(progress + "/stream").status == 404
    finally:
        visitor.close()
    stream = page.request.get(progress + "/stream", headers={"Last-Event-ID": "1"})
    assert stream.status == 200
    events = [json.loads(line[6:]) for line in stream.text().splitlines() if line.startswith("data: ")]
    assert [item["seq"] for item in events] == list(range(2, snapshot["lastSeq"] + 1))
    assert [item["kind"] for item in events] == (
        ["understood", "evidence_ready", "completed"] if live else ["blocked"])
    page.reload(wait_until="networkidle")
    page.get_by_role("button", name="查上次任务", exact=True).click()
    page.locator('[data-agent-phase="' + snapshot["terminal"] + '"]').wait_for(state="visible")
    if live:
        assert "出现开放提示" in page.locator("[data-agent-answer]").inner_text()


if __name__ == "__main__":
    with sync_playwright() as pw:
        client = pw.chromium.launch()
        try:
            check(client)
        finally:
            client.close()
