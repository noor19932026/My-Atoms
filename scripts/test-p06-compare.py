"""Measure one submission in Chromium. Only counters, durations and checks leave this process."""
import json
import os
import sys
from time import perf_counter
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


# Capture frames, not the arrival of an SSE packet. The server can complete all three
# transitions between paints. A spinner, generic acknowledgement or placeholder cannot qualify.
OBSERVE = r"""() => {
  const times = window.p06times = {};
  function visible(node) {
    if (!node || !node.innerText.trim()) return false;
    const r = node.getBoundingClientRect();
    return r.height && r.width && r.top < innerHeight && r.bottom > 0 &&
      r.left < innerWidth && r.right > 0 && getComputedStyle(node).visibility === 'visible';
  }
  function frame() {
    const panel = document.querySelector('[data-agent-phase]');
    const phase = panel?.dataset.agentPhase;
    if (visible(panel)) {
      const now = performance.now();
      const understanding = phase === 'understood' ? panel.querySelector('p') :
        panel.querySelector('[data-agent-understood]');
      if (visible(understanding) && /失败|未能|未完成|原因|没.*成|没.*好|没.*成功|未成功|为何|为什么/.test(understanding.innerText))
        times.understandingMs ??= now;
      const answer = panel.querySelector('[data-agent-answer]');
      if (phase === 'completed' && visible(answer) && /出现开放提示.*未通过/.test(answer.innerText))
        times.visibleAnswerMs ??= now;
      if (['completed','failed','blocked','cancelled','waiting_for_user','rejected'].includes(phase)) {
        times.terminalMs = now;
        return;
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return performance.now();
}"""


def check(browser, row):
    base = os.environ["ATOMS_BASE_URL"]
    url = urlsplit(base)
    assert url.scheme == "http" and url.hostname == "127.0.0.1" and url.port
    page = browser.new_page(viewport={"width": 1420, "height": 930})
    page.context.add_cookies([dict(name="atoms_author", value=os.environ["P06_AUTHOR"], url=base + "/")])
    page.set_default_timeout(15000)
    page.goto(base + "/w/" + os.environ["P06_SLUG"], wait_until="networkidle")
    page.get_by_role("button", name="查上次任务", exact=True).click()
    question = os.environ["P06_QUESTION"]
    editor = page.get_by_label("只读追问", exact=True)
    editor.fill(question)
    endpoint = base + "/api/agent/requests"
    row["stage"] = "receipt"
    with page.expect_response(lambda r: r.url == endpoint and r.request.method == "POST") as pending:
        before = perf_counter()
        clock = page.evaluate(OBSERVE)
        start = perf_counter()
        # Align Chromium's monotonic clock to the midpoint of the local control round trip.
        origin = clock + (start - before) * 500
        editor.press("Enter")
    response = pending.value
    row["httpStatus"] = response.status
    ack = response.json()
    row["httpBodyMs"] = round((perf_counter() - start) * 1000)
    assert response.status == 202
    payload = response.request.post_data_json
    path = endpoint + "/" + payload["requestId"]
    assert ack["lastSeq"] == 1 and ack["progressPath"] == urlsplit(path).path
    assert ack["requestId"] == payload["requestId"] and payload["text"] == question
    row["receiptMs"] = row["httpBodyMs"]
    row["stage"] = "replay"
    replay = page.request.post(endpoint, data=payload)
    second = replay.json()
    row["sameReceipt"] = replay.status == 202 and all(second[k] == ack[k] for k in (
        "requestId", "progressPath", "receivedAt"))
    row["stage"] = "feedback"
    page.wait_for_function("() => !!window.p06times.terminalMs", timeout=127000)
    for key, value in page.evaluate("() => window.p06times").items():
        if key in ("understandingMs", "visibleAnswerMs", "terminalMs"):
            row[key] = max(0, round(value - origin))
    row["stage"] = "snapshot"
    snapshot = page.request.get(path).json()
    phase = page.locator("[data-agent-phase]").get_attribute("data-agent-phase")
    row["consistent"] = phase == snapshot["terminal"] and snapshot["requestId"] == payload["requestId"]
    row["conflictRejected"] = page.request.post(endpoint, data={**payload, "text": "不同问题"}).status == 409
    if phase == "completed":
        row["stage"] = "evidence"
        answer = page.locator("[data-agent-answer]").inner_text()
        row["answerMatches"] = answer.strip() == snapshot["result"]["text"].strip() and all(
            text in answer for text in ("出现开放提示", "未通过", "可见内容不匹配", "草稿仍是 V1"))
        evidence = page.locator("[data-agent-evidence]")
        evidence.locator("summary").click()
        shown = evidence.inner_text()
        references = snapshot["result"]["evidence"]
        job = os.environ["P06_JOB"]
        row["cited"] = (snapshot["resultRef"] == job and job in shown and "草稿 V1" in shown
                        and len(set(references)) == len(references) >= 2
                        and all("[证据 " + ref + "]" in shown for ref in references))
    elif phase == "blocked":
        row["retained"] = editor.input_value() == question
    row["stage"] = "done"


if __name__ == "__main__":
    stats = dict(stage="workbench", receiptMs=None, understandingMs=None, visibleAnswerMs=None, terminalMs=None)
    try:
        with sync_playwright() as pw:
            client = pw.chromium.launch()
            try:
                check(client, stats)
            finally:
                client.close()
    except Exception:
        print(json.dumps(stats))
        sys.exit(1)
    print(json.dumps(stats))
