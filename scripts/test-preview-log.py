"""Offline browser regression on the saved Web build fixture from test-m1.mjs."""
import json
import os
import re
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"127.0.0.1", "localhost"}
assert os.environ["ATOMS_LLM_DISABLED"] == "1"
screens = os.getenv("ATOMS_TEST_SCREENSHOTS")
expect.set_options(timeout=10000)


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def shot(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / f"preview-{name}.png"), animations="disabled")


def panel(page):
    button(page.locator(".tool-list"), "诊断").click()
    return page.get_by_role("region", name="运行日志")


def check_repair_api(owner, stranger, endpoint, version, data):
    """Rejected requests must not reserve model budget or create a proposal in the isolated M1 DB."""
    directory = Path(os.environ["ATOMS_DATA_DIR"]).resolve()
    assert directory.name.startswith("atoms-test-"), "仅在 test-m1 的临时库中检查写入"
    db_url = (directory / "platform.sqlite").as_uri() + "?mode=ro"
    other = base + "/api/projects/" + data["id"]
    frame = {"file": "src/App.tsx", "line": 8, "column": 21}
    marker = "repair-private-" + secrets.token_hex(8)
    log = {"kind": "runtime", "level": "error", "message": marker, "frames": [frame]}
    repair = {"action": "repair", "versionId": version, "consent": True, "log": log}

    def reject(label, payload, status=400, client=owner, target=endpoint):
        response = client.request.post(target + "/diagnostics", data=payload)
        assert response.status == status, (label, response.status, status)
        result = response.json()
        assert result.get("error") and marker not in response.text(), label
        assert not {"proposal", "run", "files", "log", "diagnostics", "spec"}.intersection(result), label
        if status == 503:
            assert "模型" in result["error"]

    before = [owner.request.get(p).json() for p in (endpoint, other)]
    # Check the connection's version as well as API snapshots to catch writes to hidden quota/lease tables.
    with closing(sqlite3.connect(db_url, uri=True)) as db:
        stamp = db.execute("PRAGMA data_version").fetchone()[0]
        reject("跨作者", repair, 404, client=stranger)
        reject("过期版本", {**repair, "versionId": data["draftVersionId"]}, 409)
        reject("数据应用", {**repair, "versionId": data["draftVersionId"]}, 422, target=other)
        reject("缺少授权", {k: v for k, v in repair.items() if k != "consent"})
        reject("拒绝授权", {**repair, "consent": False})
        reject("非布尔授权", {**repair, "consent": "true"})
        reject("附带文件", {**repair, "files": {"src/App.tsx": marker}})
        reject("缺少日志", {**repair, "log": None})
        for key, value in [
            ("level", "warn"), ("level", "info"), ("kind", "ready"), ("message", "   "),
            ("source", marker), ("frames", "not-an-array"),
        ]:
            reject("非法日志 " + key, {**repair, "log": {**log, key: value}})
        for key, value in [
            ("source", marker), ("file", "src/Unknown.tsx"), ("line", 0),
            ("line", 99999), ("column", 0), ("column", 99999),
        ]:
            bad_log = {**log, "frames": [{**frame, key: value}]}
            reject("非法帧 " + key, {**repair, "log": bad_log})
        for kind in ("runtime", "rejection", "console", "request"):
            reject("未启用模型 " + kind, {**repair, "log": {**log, "kind": kind}}, 503)
        assert [owner.request.get(p).json() for p in (endpoint, other)] == before
        assert db.execute("PRAGMA data_version").fetchone()[0] == stamp, "被拒的修复请求写入平台库"
    print("PASS 修复接口跨作者、旧版本、授权、异常等级、伪造源码和越界帧校验，离线拒绝且零写入", flush=True)


def check_repair_dialog(page, logs, source, secret):
    """Only the selected error is included in the consent preview. No repair is sent."""
    expect(button(logs.locator('li[data-level="info"], li[data-level="warn"]'), "让 AI 修复")).to_have_count(0)
    requests = []
    page.on("request", lambda r: requests.append(r.method))
    errors = ("点击中断", "异步中断", "渲染中断")
    for marker in errors:
        row = logs.locator('li[data-level="error"]').filter(has_text=marker).first
        position = row.locator('button[title="定位源码"]').first.text_content()
        button(row, "让 AI 修复").click()
        dialog = page.get_by_role("dialog", name="让 AI 修复")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("status")).to_contain_text("模型未配置")
        expect(dialog.get_by_role("list")).to_contain_text(position)
        expect(dialog).to_contain_text("不会自动发布")
        expect(button(dialog, "发送并生成修复方案")).to_be_disabled()
        # The full source disclosure itself contains fixture button labels and error literals.
        # Inspect only visible text before expanding it, then compare all disclosed code.
        text = dialog.inner_text()
        assert marker in text and not any(s in text for s in errors if s != marker)
        assert not any(s in text for s in (secret, "计数信息", "计数警告"))
        if marker == "渲染中断":
            shot(page, "repair-offline")
            dialog.locator("summary").click()
            disclosure = dialog.locator("pre")
            expect(disclosure).to_be_visible()
            assert disclosure.text_content() == source
            assert secret not in dialog.text_content()
        button(dialog, "取消").click()
        expect(dialog).to_have_count(0)
        expect(row).to_be_visible()
        assert not requests, "打开、展开源码或取消修复不应发起网络请求"
    print("PASS 仅错误有修复入口，授权摘要不带其他日志，未配置模型时禁用发送，取消零请求", flush=True)


def locate(page, logs, source, marker):
    # Compare the observed frame to the saved TSX, not to a line of the inline bundle.
    line, text = next((i, s.strip()) for i, s in enumerate(source.splitlines(), 1) if marker in s)
    row = logs.locator('li[data-level="error"]').filter(has_text=marker).first
    expect(row).to_be_visible()
    link = row.locator('button[title="定位源码"]').first
    expect(link).to_have_text(re.compile(rf"^src/App\.tsx:{line}:[1-9]\d*$"))
    row.locator("summary").click()
    expect(row.locator("code").filter(has_text=text).first).to_be_visible()
    if marker == "渲染中断":
        shot(page, "runtime-log")
    link.click()
    selected = page.locator('[aria-current="location"][data-line]')
    expect(selected).to_have_attribute("data-line", str(line))
    expect(selected).to_contain_text(text)
    expect(page.locator(".code-heading")).to_contain_text(f"src/App.tsx:{line}:")
    if marker == "渲染中断":
        shot(page, "runtime-source")
    panel(page)


def check_public(guest, project, endpoint, version):
    assert guest.request.get(endpoint).status == 404
    assert guest.request.get(base + "/api/preview/" + project["id"]).status == 404
    assert guest.request.get(f"{endpoint}/versions/{version}/preview").status == 404
    report = {"action": "report", "status": 0, "versionId": version}
    assert guest.request.post(endpoint + "/diagnostics", data=report).status == 404
    resources = guest.request.get(base + "/api/resources").json()["resources"]
    assert resources
    for resource in resources:
        preview = guest.request.get(base + "/api/resources/" + resource["id"] + "/preview")
        assert preview.ok and "atoms:log" not in preview.text()
    requests = []
    guest.on("request", lambda r: requests.append(r.url) if r.method == "POST" else None)
    live = guest.goto(base + "/p/" + project["slug"])
    assert live.ok
    assert "atoms:log" not in live.text() and "sourceMappingURL" not in live.text()
    assert guest.evaluate("typeof window.__ATOMS__ === 'undefined'")
    button(guest, "写日志").click()
    button(guest, "触发事件错误").click()
    button(guest, "计数 0").click()
    expect(button(guest, "计数 1")).to_be_visible()
    assert not requests


def run(browser):
    owner = browser.new_context(viewport={"width": 1440, "height": 940})
    owner.add_cookies([{"name": "atoms_author", "value": os.environ["ATOMS_M1_AUTHOR"], "url": base + "/"}])
    projects = owner.request.get(base + "/api/projects").json()["projects"]
    web = next(p for p in projects if p["spec"].get("web"))
    data = next(p for p in projects if not p["spec"].get("web"))
    endpoint = base + "/api/projects/" + web["id"]
    url = base + "/w/" + web["slug"]
    before = owner.request.get(endpoint).json()
    version = before["project"]["draftVersionId"]
    source = before["files"]["src/App.tsx"]
    stranger = browser.new_context()
    stranger.add_cookies([{"name": "atoms_author", "value": secrets.token_hex(32), "url": base + "/"}])
    check_public(stranger.new_page(), web, endpoint, version)
    history = owner.request.get(f"{endpoint}/versions/{version}/preview")
    assert history.ok and "atoms:log" not in history.text()
    assert owner.request.post(endpoint + "/diagnostics", data={
        "action": "report", "versionId": "expired-version", "status": 0,
    }).status == 409
    print("PASS 跨作者访问与过期上报被拒，历史、社区和独立访客不采集运行日志", flush=True)
    check_repair_api(owner, stranger, endpoint, version, data)

    page = owner.new_page()
    writes = []
    page.on("request", lambda r: writes.append((r.url, r.post_data)) if r.method == "POST" else None)
    page.goto(url, wait_until="networkidle")
    frame = page.frame_locator('iframe[title="应用预览"]')
    secret = secrets.token_hex(32)  # Synthetic only, never an actual credential.
    frame.get_by_label("测试标记").fill(secret)
    button(frame, "写日志").click()
    assert not writes
    with page.expect_response(endpoint + "/diagnostics") as reported:
        button(frame, "触发事件错误").click()
    assert reported.value.ok
    button(frame, "触发异步错误").click()
    button(frame, "触发渲染错误").click()
    button(page, "查看诊断").click()
    logs = page.get_by_role("region", name="运行日志")
    for marker in ("计数信息", "计数警告", "点击中断", "异步中断", "渲染中断"):
        expect(logs).to_contain_text(marker)
    assert secret not in logs.text_content()
    assert page.evaluate("value => !JSON.stringify(sessionStorage).includes(value)", secret)
    for label, marker in [("信息", "计数信息"), ("警告", "计数警告"), ("错误", "异步中断")]:
        logs.get_by_role("button", name=re.compile("^" + label)).click()
        expect(logs).to_contain_text(marker)
        expect(logs).not_to_contain_text("点击中断" if label != "错误" else "计数信息")
    logs.get_by_role("button", name=re.compile("^全部")).click()
    check_repair_dialog(page, logs, source, secret)
    for marker in ("点击中断", "异步中断", "渲染中断"):
        locate(page, logs, source, marker)
    print("PASS 真实事件异常、Promise 拒绝与 React 渲染异常，日志筛选、脱敏、调用栈和 TSX 行定位", flush=True)

    assert writes
    for target, raw in writes:
        body = json.loads(raw)
        assert target == endpoint + "/diagnostics"
        assert set(body) <= {"action", "versionId", "status", "reason"}
        assert body["action"] == "report" and body["versionId"] == version and body["status"] == 0
        assert not body.get("reason") and secret not in raw
    after = owner.request.get(endpoint).json()
    assert any(d["code"] == "runtime" and d["versionId"] == version for d in after["diagnostics"])
    saved = json.dumps(after["diagnostics"], ensure_ascii=False)
    assert not any(s in saved for s in [secret, "点击中断", "异步中断", "渲染中断", "计数警告"])
    for key in ("project", "versions", "runs", "events", "history", "deployment"):
        assert before[key] == after[key], key
    other = owner.new_page()
    other.goto(url, wait_until="networkidle")
    expect(panel(other)).not_to_contain_text("点击中断")
    other.close()
    page.goto(base + "/w/" + data["slug"], wait_until="networkidle")
    button(frame, "检查数据请求").click()
    data_logs = panel(page)
    expect(data_logs).not_to_contain_text("点击中断")
    expect(data_logs).to_contain_text("HTTP 400")
    expect(data_logs).to_contain_text("数据请求开始")
    expect(data_logs.locator('button[title="定位源码"]').first).to_have_text(re.compile(r"^src/main\.tsx:6:\d+$"))
    print("PASS 数据应用真实请求失败显示 HTTP 状态，多行样式下控制台调用定位正确", flush=True)
    page.goto(url, wait_until="networkidle")
    page.reload(wait_until="networkidle")
    expect(panel(page)).to_contain_text("点击中断")
    button(logs, "清空日志").click()
    expect(logs).not_to_contain_text("点击中断")
    page.reload(wait_until="networkidle")
    expect(panel(page)).not_to_contain_text("点击中断")
    expect(page.get_by_role("heading", name="预览脚本异常").first).to_be_visible()
    print("PASS 同标签刷新保留、项目和新标签隔离，清空后只保留服务端脱敏诊断", flush=True)


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        run(browser)
    finally:
        browser.close()
