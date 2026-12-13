"""Read-only browser checks on M1's isolated, previously saved Web and data applications."""
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname == "127.0.0.1" and os.environ["ATOMS_LLM_DISABLED"] == "1"
beijing = timezone(timedelta(hours=8))


def check_copy(page, row, label):
    row.get_by_role("button", name=label, exact=True).click()
    expect(row.get_by_role("button", name="已复制", exact=True)).to_be_visible()
    actual = page.evaluate("navigator.clipboard.readText()")
    assert actual.replace("\r\n", "\n") == row.locator(".bubble").text_content().replace("\r\n", "\n")


def check_project(page, project):
    page.goto(base + "/w/" + project["slug"], wait_until="networkidle")
    state = page.request.get(base + "/api/projects/" + project["id"]).json()
    run = state["runs"][-1]
    row = page.locator('.msg:not(.msg-me)[data-run-id="' + run["id"] + '"]')
    footer = row.locator("[data-turn-footer]")
    duration = run["finishedAt"] - run["startedAt"] + run.get("preparationMs", 0)
    timestamp = datetime.fromtimestamp(run["finishedAt"] / 1000, beijing)
    expect(footer.locator("[data-duration-ms]")).to_have_attribute("data-duration-ms", str(duration))
    expect(footer.locator("time")).to_have_text(timestamp.strftime("%m/%d %H:%M:%S 完成"))
    check_copy(page, row, "复制回复")
    check_copy(page, page.locator(".msg-me").last, "复制我的消息")
    page.set_viewport_size({"width": 360, "height": 740})
    page.reload(wait_until="networkidle")
    expect(footer.locator("[data-duration-ms]")).to_have_attribute("data-duration-ms", str(duration))
    assert footer.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    assert page.locator(".chat").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    page.set_viewport_size({"width": 1366, "height": 840})


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        ctx = browser.new_context(viewport={"width": 1366, "height": 840}, timezone_id="America/New_York")
        ctx.add_cookies([{"name": "atoms_author", "value": os.environ["ATOMS_M1_AUTHOR"], "url": base + "/"}])
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
        page = ctx.new_page()
        errors, writes = [], []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("request", lambda req: writes.append(urlsplit(req.url).path) if req.method == "POST" else None)
        projects = ctx.request.get(base + "/api/projects").json()["projects"]
        assert {bool(p["spec"].get("web")) for p in projects} == {True, False}
        for project in projects:
            check_project(page, project)
        ctx.clear_permissions()
        ctx.grant_permissions([], origin=base)
        reply = page.locator(".msg:not(.msg-me)").last
        reply.get_by_role("button", name="复制回复").click()
        dialog = page.get_by_role("dialog", name="手动复制")
        field = dialog.get_by_label("待复制内容")
        expect(field).to_be_focused()
        expect(field).to_have_value(reply.locator(".bubble").text_content())
        assert field.evaluate("el => el.selectionStart === 0 && el.selectionEnd === el.value.length")
        dialog.get_by_role("button", name="关闭", exact=True).click()
        assert not errors and not writes, (errors, writes)
        print("PASS Web 和数据应用会话显示完成时间与总耗时，复制原文、移动端刷新及零写入检查通过")
    finally:
        browser.close()
