"""S5 checks on disposable local apps. Every published visit opens a fresh Chromium context."""
import json
import os
import re
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect


base = os.environ["S5_BASE"]
url = urlsplit(base)
assert url.scheme == "http" and url.hostname == "127.0.0.1" and url.port
item = json.loads(os.environ["S5_ITEM"])
kind = os.environ["S5_KIND"]
mode = os.environ["S5_MODE"]
public = mode == "public"
edited = mode != "first"
pid = item["pid"]
if public:
    assert item["published"] == "/p/" + item["slug"]
    path = item["published"]
elif mode == "candidate":
    path = "/api/projects/" + pid + "/proposals/" + item["proposal"] + "/preview"
else:
    path = "/api/preview/" + pid + "?v=" + item["v2" if edited else "v1"]


def button(page, text):
    return page.get_by_role("button", name=text, exact=True).first


def exercise(page):
    root = page.locator("#root")
    expect(root).to_be_visible()
    if kind == "tool":
        expect(root.locator("h1")).to_contain_text("厨房换算")
        field = root.locator("input:visible").first
        action = button(page, "开始换算" if edited else "换算")
        expect(action).to_be_visible()
        if edited:
            expect(button(page, "换算")).to_have_count(0)
        for invalid in ["", "-100"]:
            field.fill(invalid)
            action.click()
            expect(root).to_contain_text(re.compile("请输入|有效|不能为空|请填写|不能为负|不能小于"))
        for value, result in [("2500", "2.5"), ("7200", "7.2")]:
            field.fill(value)
            action.click()
            expect(root).to_contain_text(re.compile(r"(?<!\d)" + re.escape(result) + r"0*(?!\d)"))
        button(page, "清空").click()
        expect(field).to_have_value("")
        expect(root).not_to_contain_text("7.2")
        frozen = ctx.request.get(base + "/api/design-sessions/" + item["plan"]) if not public else None
        if frozen and "四舍五入保留1位小数" in str(frozen.json()["session"]["brief"]):
            field.fill("7250")
            action.click()
            expect(root).to_contain_text(re.compile(r"(?<!\d)7\.3\s*千克"))
            button(page, "清空").click()
    else:
        expect(root.locator("h1")).to_contain_text("云岚双景" if edited else "云岚小展")
        for work in ["潮汐", "青峰"]:
            expect(root).to_contain_text(work, use_inner_text=True)
        for group, title, other in [("海景", "潮汐", "青峰"), ("山景", "青峰", "潮汐")]:
            button(page, group).click()
            expect(root).to_contain_text(title, use_inner_text=True)
            expect(root).not_to_contain_text(other, use_inner_text=True)
            page.locator("button:visible").filter(has_text=re.compile(r"^\s*查看详情\s*$")).click()
            expect(button(page, "关闭")).to_be_visible()
            detail = button(page, "关闭").evaluate("""button => {
                for (let e = button.parentElement; e && e.id !== 'root'; e = e.parentElement)
                  if (e.innerText.length > 25) return e.innerText;
                return '';
            }""")
            assert title in detail and other not in detail, "详情内容和当前作品不一致"
            button(page, "关闭").click()
            expect(button(page, "关闭")).not_to_be_visible()
            expect(root).not_to_contain_text(other, use_inner_text=True)
            button(page, "全部").click()
            expect(root).to_contain_text(other, use_inner_text=True)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width in ([1280, 390] if public else [1280]):
        ctx = browser.new_context(viewport={"width": width, "height": 860})
        try:
            if not public:
                ctx.add_cookies([dict(name="atoms_author", value=os.environ["S5_ACTOR"], url=base + "/")])
                if mode == "first":
                    assert ctx.request.get(base + "/w/" + item["slug"]).status == 200
            else:
                assert not ctx.cookies()
                assert ctx.request.get(base + "/api/projects/" + pid).status == 404
                assert ctx.request.get(base + "/api/design-sessions/" + item["plan"]).status == 404
                assert ctx.request.get(base + "/api/preview/" + pid).status == 404
            page = ctx.new_page()
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda _error: errors.append(True))
            response = page.goto(base + path)
            assert response.status == 200
            exercise(page)
            assert not errors, "预览存在运行错误"
            print("PASS", kind, mode, width, flush=True)
        finally:
            ctx.close()
    browser.close()
