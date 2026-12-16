"""Live, local-only smoke test. Use a fresh ATOMS_DATA_DIR on a disposable server."""
import os
import re
import time
import uuid
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
dest = urlsplit(base)
assert dest.scheme == "http" and dest.hostname == "127.0.0.1" and dest.port and dest.port > 10000
assert os.environ.get("ATOMS_AGENT_LIVE") == "1"


def run(browser):
    ctx = browser.new_context(viewport={"width": 1420, "height": 930})
    page = ctx.new_page()
    page.set_default_timeout(15000)

    def post(path, **data):
        response = ctx.request.post(base + path, data=data, timeout=440000)
        assert response.ok, (response.status, response.json().get("error", "request failed"))
        return response.json()

    created = post("/api/projects", prompt="直接开发一个单页计数工具，标题为松林计数，初始数值为0。只有两个按钮，文字分别是加一和清零。点击加一数字增加1，清零回到0。蓝白配色，数字用独立元素显示。")
    assert "project" in created, list(created)
    project = created["project"]
    path = "/api/projects/" + project["id"]

    def state():
        response = ctx.request.get(base + path)
        assert response.ok
        return response.json()

    def wait_ready(count):
        until = time.monotonic() + 580
        while time.monotonic() < until:
            item = state()
            task = item["runs"][-1]
            if task.get("finishedAt"):
                assert task["status"] == "ready", (task["status"], task.get("error"))
                assert len(item["versions"]) == count and not item.get("deployment")
                return item
            time.sleep(1)
        raise TimeoutError("run did not finish")

    item = wait_ready(1)
    print("PASS 真实首版", item["project"]["spec"]["web"]["kind"], flush=True)
    page.goto(base + "/w/" + project["slug"])
    app = page.frame_locator('iframe[title="应用预览"]')
    expect(app.get_by_text("松林计数", exact=True)).to_be_visible()
    app.get_by_role("button", name="加一", exact=True).click()
    expect(app.get_by_text("1", exact=True)).to_be_visible()
    app.get_by_role("button", name="清零", exact=True).click()
    expect(app.get_by_text("0", exact=True)).to_be_visible()
    answer = post(path + "/runs", prompt="先不要修改，当前加一按钮有什么作用？", requestId=str(uuid.uuid4()))
    assert answer["exchange"]["kind"] == "answer"
    assert not state().get("proposal") and len(state()["versions"]) == 1
    print("PASS 交互与只读问答", flush=True)
    with page.expect_response(lambda res: res.url.endswith(path + "/runs") and res.request.method == "POST",
                              timeout=440000) as delivered:
        page.locator("textarea:visible").last.fill("将标题改为秋日计数，再增加一个按钮，文字是加五，点击它数字增加5。保留加一、清零和蓝白配色。")
        page.get_by_role("button", name=re.compile("^发送")).last.click()
    result = delivered.value.json()
    assert "proposal" in result, (list(result), result.get("error"))
    proposal = result["proposal"]
    assert proposal["verification"]["outcome"] in ("partial", "checked")
    before = state()
    assert len(before["versions"]) == 1
    endpoint = path + "/proposals/" + proposal["id"]
    other = browser.new_context()
    assert other.request.get(base + endpoint + "/preview").status == 404
    other.close()
    page.get_by_role("button", name="预览修改", exact=True).click()
    trial = page.frame_locator('iframe[title="修改预览"]')
    expect(trial.get_by_text("秋日计数", exact=True)).to_be_visible()
    trial.get_by_role("button", name="加五", exact=True).click()
    expect(trial.get_by_text("5", exact=True)).to_be_visible()
    expect(app.get_by_text("松林计数", exact=True)).to_be_visible()
    print("PASS 新增与保留项、候选独立预览、作者边界", proposal["verification"]["outcome"], flush=True)
    label = "确认试用结果并应用" if proposal.get("evidence", {}).get("state") == "trial" else "应用到草稿"
    page.get_by_role("dialog").get_by_role("button", name=label, exact=True).click()
    expect(app.get_by_text("秋日计数", exact=True)).to_be_visible(timeout=40000)
    final = wait_ready(2)
    assert post(endpoint, action="confirm")["run"]["id"] == final["runs"][-1]["id"]
    assert ctx.request.get(base + endpoint + "/preview").status == 404
    page.reload()
    app.get_by_role("button", name="加五", exact=True).click()
    app.get_by_role("button", name="加一", exact=True).click()
    expect(app.get_by_text("6", exact=True)).to_be_visible()
    app.get_by_role("button", name="清零", exact=True).click()
    expect(app.get_by_text("0", exact=True)).to_be_visible()
    assert len(state()["versions"]) == 2
    print("PASS 确认只创建一次、旧候选失效、刷新后使用新代码、未发布", flush=True)
    ctx.close()


with sync_playwright() as playwright:
    chrome = playwright.chromium.launch()
    try:
        run(chrome)
    finally:
        chrome.close()
