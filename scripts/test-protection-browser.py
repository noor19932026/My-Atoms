"""Browser acceptance for A2 on a local isolated offline server."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"localhost", "127.0.0.1"}
screens = os.getenv("ATOMS_UI_SCREENSHOTS")


def shot(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / (name + ".png")))


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def send(page, text):
    page.get_by_label("项目对话").fill(text)
    button(page, "发送 ⏎").click()


def fit(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.evaluate("[...document.querySelectorAll('dialog[open],.ws-left,.panel-body,.chat-box')].every(e => e.scrollWidth <= e.clientWidth + 1)")


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        ctx = browser.new_context(viewport={"width": 1440, "height": 940})
        ctx.set_default_timeout(15000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base, wait_until="networkidle")
        button(page, "健身房预约").click()
        button(page, "开始生成 →").click()
        page.wait_for_url("**/w/*")
        expect(page.locator(".version-card")).to_have_count(1)
        project = base + page.locator(".export-btn").get_attribute("href").removesuffix("/export")
        state = lambda: page.request.get(project).json()
        before = state()
        drawer = page.get_by_role("dialog", name="需求保护", exact=True)
        pending = page.get_by_role("region", name="待确认保护规则")
        rules = drawer.get_by_role("region", name="已生效规则")
        card = page.get_by_role("region", name="待确认方案")
        menu = page.get_by_role("dialog", name="版本历史")
        alert = page.get_by_role("dialog", name="需求保护已拦截操作")

        send(page, "保留会员手机号，余额必须为数字")
        expect(pending.locator(".protected-target")).to_have_count(2)
        expect(pending).to_contain_text("会员 · 手机号")
        expect(pending).to_contain_text("余额必须为数字")
        assert not state()["protection"]["rules"]
        page.reload(wait_until="networkidle")
        shot(page, "protection-confirm")
        button(pending, "确认保护").click()
        expect(pending).to_have_count(0)
        expect(button(page, "需求保护")).to_contain_text("2")
        after = state()
        assert len(after["protection"]["rules"]) == 2
        assert all(before[k] == after[k] for k in ("runs", "versions", "balance"))
        send(page, "删除会员手机号并新增生日")
        expect(card.get_by_role("alert")).to_contain_text("手机号")
        expect(button(card, "应用到草稿")).to_be_disabled()
        expect(card.locator(".change.remove")).to_contain_text("手机号")
        expect(card.locator(".change.add")).to_contain_text("生日")
        shot(page, "protection-conflict")
        page.set_viewport_size({"width": 390, "height": 844})
        fit(page)
        card.get_by_role("alert").scroll_into_view_if_needed()
        shot(page, "protection-mobile")
        button(card, "保留受保护项并重新提案").click()
        expect(card.locator(".change.remove")).to_have_count(0)
        expect(card.locator(".change.add")).to_contain_text("生日")
        expect(button(card, "应用到草稿")).to_be_enabled()
        page.set_viewport_size({"width": 1440, "height": 940})
        page.reload(wait_until="networkidle")
        expect(card.locator(".change")).to_have_count(1)
        expect(card).to_contain_text("已检查 2 条保护规则")
        shot(page, "protection-adjusted")
        button(card, "应用到草稿").click()
        expect(button(page, "版本 2 ▾")).to_be_visible()
        updated = state()
        members = next(c for c in updated["project"]["spec"]["collections"] if c["name"] == "members")
        fields = {field["label"]: field["type"] for field in members["fields"]}
        assert fields["生日"] == "date" and fields["手机号"] == "text" and fields["余额"] == "number"
        print("PASS 聊天设置规则、刷新待确认、保护不扣分不增加版本、冲突拦截和保留字段重提", flush=True)

        button(page, "发布草稿").click()
        expect(button(page, "已发布")).to_be_visible()
        live = state()["deployment"]
        button(page, "修改主题色").click()
        button(page, "发送 ⏎").click()
        expect(card).to_be_visible()
        button(page, "需求保护").click()
        expect(rules.locator(".active-rule")).to_have_count(2)
        entry = drawer.get_by_label("添加保护规则")
        entry.fill("会员余额必须为日期")
        button(drawer, "检查规则").click()
        expect(drawer.get_by_role("alert")).to_contain_text("余额")
        expect(rules.locator(".active-rule")).to_have_count(2)
        entry.fill("保留会员生日")
        button(drawer, "检查规则").click()
        expect(pending).to_contain_text("生日")
        button(pending, "取消新增").click()
        expect(entry).to_be_visible()
        entry.fill("保留会员生日")
        button(drawer, "检查规则").click()
        button(pending, "确认保护").click()
        expect(rules.locator(".active-rule")).to_have_count(3)
        shot(page, "protection-drawer")
        button(drawer, "关闭").click()
        expect(card).to_have_count(0)
        for action in ["恢复草稿", "发布"]:
            button(page, "版本 2 ▾").click()
            if action == "发布":
                page.once("dialog", lambda d: d.accept())
            button(menu.locator(".version-item").last, action).click()
            expect(alert).to_contain_text("生日")
            expect(alert).to_contain_text("无法恢复到 V1" if action == "恢复草稿" else "无法发布 V1")
            assert state()["deployment"] == live
            assert len(state()["versions"]) == 2
            if action == "恢复草稿":
                shot(page, "protection-blocked")
                button(alert, "关闭提示").click()
            else:
                button(alert, "管理保护规则").click()
        page.set_viewport_size({"width": 390, "height": 844})
        target = rules.locator(".active-rule").filter(has_text="生日")
        target.get_by_role("button").click()
        fit(page)
        button(drawer, "取消").click()
        expect(rules.locator(".active-rule")).to_have_count(3)
        target.get_by_role("button").click()
        button(drawer, "确认解除").click()
        expect(rules.locator(".active-rule")).to_have_count(2)
        expect(target).to_have_count(0)
        button(drawer, "关闭").click()
        button(page, "版本 2 ▾").click()
        button(menu, "恢复草稿").click()
        expect(button(page, "版本 3 ▾")).to_be_visible()
        assert state()["deployment"] == live
        assert len(state()["protection"]["rules"]) == 2
        print("PASS 抽屉添加和取消、旧方案失效、拦截恢复和发布、单条解除后恢复草稿且线上不变", flush=True)

        page.set_viewport_size({"width": 1280, "height": 860})
        send(page, "保护会员模块，会员姓名必须必填")
        expect(pending.locator(".protected-target")).to_have_count(2)
        peer = ctx.new_page()
        peer.goto(page.url, wait_until="networkidle")
        button(peer, "确认保护").click()
        expect(button(peer, "需求保护")).to_contain_text("4")
        button(page, "确认保护").click()
        expect(pending).to_have_count(0)
        expect(button(page, "需求保护")).to_contain_text("4")
        assert len(state()["versions"]) == 3
        assert len(state()["protection"]["rules"]) == 4
        assert not errors, errors
        print("PASS 模块和必填保护、多标签页陈旧确认后同步最新规则")
    finally:
        browser.close()
