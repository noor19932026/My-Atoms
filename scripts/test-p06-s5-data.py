"""Operate actual generated projects and published copies on loopback only."""
import json
import os
import re
import sys
import traceback
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


kind, stage = sys.argv[1:]
base, url = os.environ["ATOMS_BASE_URL"], os.environ["S5_URL"]
assert urlsplit(base).hostname == "127.0.0.1" and url.startswith(base + "/")
expect.set_options(timeout=10000)
step = "open"


def button(page, name):
    return page.get_by_role("button", name=re.compile(name)).first


def books(page):
    page.locator("nav").get_by_role("button", name=re.compile("图书")).first.click()
    expect(page.get_by_label("搜索记录")).to_be_visible()
    expect(page.locator(".spinner")).to_have_count(0)


def field(page, label):
    return page.get_by_placeholder("请输入" + label, exact=True)


def row(page, text):
    return page.locator("tbody tr").filter(has_text=text)


def add(page, name, updated):
    global step
    step = "add"
    button(page, "新增图书").click()
    field(page, "书名").fill(name)
    field(page, "作者").fill("测试作者")
    field(page, "馆藏号").fill("A027")
    if updated:
        field(page, "书架").fill("右三层")
    else:
        expect(field(page, "书架")).to_have_count(0)
    button(page, "保存").click()
    expect(row(page, name)).to_have_count(1)


def readback(page, name, updated):
    global step
    step = "readback"
    page.reload(wait_until="networkidle")
    books(page)
    expect(row(page, name)).to_have_count(1)
    button(row(page, name), "编辑").click()
    for key, expected in [("书名", name), ("作者", "测试作者"), ("馆藏号", "A027")]:
        expect(field(page, key)).to_have_value(expected)
    if updated:
        expect(field(page, "书架")).to_have_value("右三层")
    button(page, "取消").click()
    search = page.get_by_label("搜索记录")
    search.fill("绝无匹配的内容")
    expect(row(page, name)).to_have_count(0)
    search.fill(name)
    expect(row(page, name)).to_have_count(1)
    search.fill("")


def data(page, another):
    global step
    step = "books"
    books(page)
    if stage == "initial":
        if not row(page, "纸灯").count():
            add(page, "纸灯", False)
        readback(page, "纸灯", False)
    elif stage == "modified":
        step = "retained-record"
        expect(row(page, "纸灯")).to_have_count(1)
        button(row(page, "纸灯"), "编辑").click()
        expect(field(page, "作者")).to_have_value("测试作者")
        expect(field(page, "馆藏号")).to_have_value("A027")
        field(page, "书架").fill("右三层")
        button(page, "保存").click()
        readback(page, "纸灯", True)
        add(page, "临时书目", True)
        step = "delete"
        page.on("dialog", lambda dialog: dialog.accept())
        button(row(page, "临时书目"), "删除").click()
        expect(row(page, "临时书目")).to_have_count(0)
        readback(page, "纸灯", True)
        expect(row(page, "临时书目")).to_have_count(0)
    else:
        step = "visitor-a"
        expect(row(page, "纸灯")).to_have_count(0)
        add(page, "风铃", True)
        readback(page, "风铃", True)
        step = "visitor-b"
        second = another()
        books(second)
        expect(second.locator("tbody tr")).to_have_count(0)
        add(second, "雨声", True)
        readback(second, "雨声", True)
        expect(row(second, "风铃")).to_have_count(0)
        readback(page, "风铃", True)
        expect(row(page, "雨声")).to_have_count(0)


def general(page):
    global step
    step = "empty-editor"
    editor = page.locator("textarea").first
    expect(editor).to_have_value("")
    if stage in ("initial", "rejected"):
        expect(page.get_by_role("button", name=re.compile("清空"))).to_have_count(0)
    else:
        step = "clear"
        editor.fill("清空前的短笺")
        button(page, "清空").click()
        expect(editor).to_have_value("")
    for message in ["海风与松针", "夜幕下的灯塔"]:
        step = "rehearse"
        editor.fill(message)
        button(page, "预演").click()
        expect(page.get_by_text(message, exact=True).first).to_be_visible()
        step = "back"
        button(page, "返回编辑").click()
        expect(editor).to_have_value(message)


def main(browser):
    author = stage != "published"

    def open_page():
        context = browser.new_context(viewport={"width": 1280, "height": 920})
        if stage == "rejected":
            candidate = json.load(sys.stdin)
            context.route("**/*", lambda route: route.fulfill(body=candidate["html"], content_type="text/html",
                          headers={"Content-Security-Policy": candidate["policy"]}) if route.request.url == url
                          else route.abort())
            page = context.new_page()
            page.set_default_timeout(8000)
            page.goto(url, wait_until="networkidle")
            return page
        if author:
            context.add_cookies([dict(name="atoms_author", value=os.environ["S5_AUTHOR"], url=base + "/")])
        else:
            assert context.request.get(base + "/api/projects/" + os.environ["S5_PID"]).status == 404
        page = context.new_page()
        page.set_default_timeout(10000)
        assert page.goto(url, wait_until="networkidle").ok
        return page

    first = open_page()
    try:
        if kind == "data":
            data(first, open_page)
        else:
            general(first)
        print("PASS", kind, stage, flush=True)
    except Exception as error:
        # Only short public control labels and the failed operation, never headers or project source.
        names = first.locator("button:visible").all_inner_texts()
        print("FAIL", kind, stage, step, type(error).__name__, traceback.extract_tb(error.__traceback__)[-1].lineno,
              [name[:24] for name in names[:10]], flush=True)
        raise


if __name__ == "__main__":
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                main(browser)
            finally:
                browser.close()
    except Exception:
        sys.exit(1)
