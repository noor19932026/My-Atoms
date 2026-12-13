"""Opt-in test of a private, real model draft on 3113. No API interception."""
import argparse
import json
import re
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model

BASE = "http://127.0.0.1:3113"
IDEA = (
    "做一个中文单页印量计算工具，标题印量计算器。输入页数和份数，两个输入框初始为空。"
    "点击计算显示共需 N 张。每份独立打印，一张最多印 4 页，按每份页数除以 4 向上取整再乘份数。"
    "空白、零、负数和小数都要提示请输入正整数并清空旧结果。重置清空输入、错误和结果。"
    "保留文字标签页数和份数，按钮用计算和重置。适配手机。"
)
WIDE = (
    "做一个展厅固定宽度的中文大屏时钟工具，显示系统当前时间，每秒更新，可切换十二小时和二十四小时制。"
    "展厅的拼接屏固定宽度为 1200px，整个页面的最小宽度也设为 1200px，时钟放在中央。"
    "窄窗口中必须由浏览器页面本身提供水平滚动，不缩放、不换行、不隐藏内容。"
)


def btn(area, name):
    return area.get_by_role("button", name=name, exact=True)


def create(page, prompt=IDEA):
    page.goto(BASE, wait_until="networkidle")
    expect(page.locator(".engine")).to_have_text(re.compile("^" + re.escape(expected_model()) + r"\s*已配置$"))
    assert not page.request.get(BASE + "/api/projects").json()["projects"]
    page.get_by_label("应用需求").fill(prompt)
    with page.expect_response(lambda r: r.url == BASE + "/api/projects" and r.request.method == "POST") as created:
        btn(page, "开始生成 →").click()
    assert created.value.ok, created.value.status
    project = created.value.json()["project"]
    page.wait_for_url(BASE + "/w/" + project["slug"])
    expect(page.locator(".version-card, .preview-empty button").first).to_be_visible(timeout=360000)
    url = BASE + "/api/projects/" + project["id"]
    state = page.request.get(url).json()
    run = state["runs"][-1]
    assert run["status"] == "ready" and run.get("source") == "llm" and run["model"] == expected_model()
    assert len(state["versions"]) == 1
    print("PASS real draft", project["id"], flush=True)
    return url


def fit(page):
    assert page.evaluate("""[document.documentElement,...document.querySelectorAll(
        '.ws-name,.ws-tools,.studio-dialog[open],.dialog-inner')].every(n => n.scrollWidth <= n.clientWidth + 1)""")


def inspect(page, url, out, integrated):
    before = page.request.get(url).json()
    version = before["project"]["draftVersionId"]
    route = url + "/acceptance"
    dialog = page.get_by_role("dialog", name="草稿验收")
    writes = []

    def track(request):
        if request.method == "POST":
            writes.append((urlsplit(request.url).path, request.post_data_json))

    page.on("request", track)
    try:
        for width in (1440, 965, 821, 390, 320):
            page.set_viewport_size({"width": width, "height": 880})
            fit(page)
            with page.expect_response(lambda r: r.url == route and r.request.method == "GET") as fetched:
                btn(page, "运行验收").click()
            expect(dialog).to_contain_text("当前草稿 V1")
            if not integrated:
                assert fetched.value.status == 404
                expect(dialog.get_by_role("alert")).to_contain_text("尚未接入")
                expect(dialog).not_to_contain_text("全部通过")
                expect(btn(dialog, "开始验收")).to_have_count(0)
            else:
                assert fetched.value.ok and fetched.value.json()["report"] is None
                expect(dialog).to_contain_text("当前版本尚未验收")
            fit(page)
            if width in (390, 1440):
                page.screenshot(path=out / (("empty-" if integrated else "unavailable-") + str(width) + ".png"))
            btn(dialog, "关闭").click()
        assert not writes
        page.set_viewport_size({"width": 1440, "height": 950})
        if integrated:
            check_run(page, dialog, route, version, out, writes)
        after = page.request.get(url).json()
        assert after["versions"] == before["versions"] and after["files"] == before["files"]
        assert after["runs"] == before["runs"] and after.get("proposal") == before.get("proposal")
        assert not after.get("deployment")
        assert all(p == urlsplit(route).path and body == {"expectedVersionId": version} for p, body in writes)
        print("PASS layout, version, no changes, no publish", flush=True)
    finally:
        page.remove_listener("request", track)
        (out / "requests.json").write_text(json.dumps(writes, indent=2), encoding="utf-8")


def check_run(page, dialog, route, version, out, writes):
    composer = page.get_by_label("项目对话")
    composer.fill("保留当前交互。")
    btn(page, "运行验收").click()
    expect(btn(dialog, "开始验收")).to_be_enabled()
    with page.expect_response(lambda r: r.url == route and r.request.method == "POST") as started:
        btn(dialog, "开始验收").evaluate("b => { b.click(); b.click(); }")
    assert started.value.ok and len(writes) == 1
    first = started.value.json()["report"]
    assert first["versionId"] == version
    page.screenshot(path=out / "started.png")
    expect(btn(dialog, "重新验收")).to_be_enabled(timeout=180000)
    report = page.request.get(route).json()["report"]
    assert report["id"] == first["id"] and report["versionId"] == version
    assert report["status"] in ("passed", "failed", "needs_review")
    for check in report["checks"]:
        expect(dialog).to_contain_text(check["title"])
    failures = [check for check in report["checks"] if check["status"] == "failed"]
    if report["status"] != "passed" or not report["checks"] or any(c["status"] != "passed" for c in report["checks"]):
        expect(dialog).not_to_contain_text("全部通过")
    else:
        expect(dialog).to_contain_text("全部通过")
    for width in (1440, 390):
        page.set_viewport_size({"width": width, "height": 900})
        fit(page)
        page.screenshot(path=out / f"report-{width}.png")
    if failures:
        btn(dialog, "带入修复需求").click()
        expect(dialog).to_have_count(0)
        assert composer.input_value().startswith("保留当前交互。")
        assert failures[0]["title"] in composer.input_value()
        expect(composer).to_be_focused()
    else:
        expect(btn(dialog, "带入修复需求")).to_have_count(0)
        btn(dialog, "关闭").click()
    assert len(writes) == 1
    btn(page, "运行验收").click()
    expect(btn(dialog, "重新验收")).to_be_enabled()
    btn(dialog, "重新验收").evaluate("b => { b.click(); b.click(); }")
    expect(dialog).not_to_contain_text("全部通过")
    btn(dialog, "关闭").click()
    btn(page, "运行验收").click()
    expect(btn(dialog, "重新验收")).to_be_enabled(timeout=180000)
    rerun = page.request.get(route).json()["report"]
    assert rerun["id"] != first["id"] and rerun["versionId"] == version and len(writes) == 2
    page.screenshot(path=out / "recheck.png")
    btn(dialog, "关闭").click()
    print("Report", report["status"], len(report["checks"]), "checks, rechecked", rerun["status"], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Create one isolated draft using the configured model")
    parser.add_argument("--integrated", action="store_true", help="Run the real acceptance service as well")
    parser.add_argument("--wide", action="store_true", help="Request a desktop-only layout to exercise mobile failures")
    args = parser.parse_args()
    if not args.live or not __debug__:
        parser.error("Requires --live and assertions enabled. This uses model credits.")
    out = Path(tempfile.mkdtemp(prefix="atoms-acceptance-ui-"))
    print(out, flush=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 950})
            url = create(page, WIDE if args.wide else IDEA)
            inspect(page, url, out, args.integrated)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
