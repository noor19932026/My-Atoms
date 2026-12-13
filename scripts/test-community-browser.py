"""Exercise two independent sessions against a temporary offline server."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"localhost", "127.0.0.1"}
screens = os.getenv("ATOMS_UI_SCREENSHOTS")
title = "山野运动 · 课程预约"


def shot(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / (name + ".png")))


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def open_tab(page, link):
    with page.expect_popup() as popup:
        link.click()
    tab = popup.value
    tab.wait_for_load_state("networkidle")
    return tab


def fit(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.evaluate("[...document.querySelectorAll('.ws-tools, dialog[open]')].every(e => e.scrollWidth <= e.clientWidth + 1)")


def frame_ready(page):
    frame = page.frame_locator("iframe")
    expect(frame.get_by_text("最近动态", exact=True)).to_be_visible(timeout=18000)
    return frame


def try_app(frame):
    button(frame, "新增第一条预约记录").click()
    frame.get_by_placeholder("请输入客户姓名").fill("体验访客")
    frame.locator("select").first.select_option(index=1)
    frame.locator('input[type="date"]').fill("2026-12-13")
    button(frame, "保存").click()
    expect(frame.get_by_text("体验访客", exact=True)).to_be_visible()


with sync_playwright() as p:
    browser = p.chromium.launch()
    try:
        owner, viewer = [browser.new_context(viewport={"width": 1440, "height": 960}) for _ in range(2)]
        errors = []
        for ctx in (owner, viewer):
            ctx.set_default_timeout(18000)
            ctx.on("page", lambda tab: tab.on("pageerror", lambda e: errors.append(str(e))))
        author = owner.new_page()
        author.goto(base, wait_until="networkidle")
        button(author, "健身房预约").click()
        button(author, "开始生成 →").click()
        author.wait_for_url("**/w/*")
        frame_ready(author)
        original = author.url
        button(author, "分享").click()
        dialog = author.get_by_role("dialog")
        button(dialog, "先发布 V1").click()
        expect(dialog.get_by_text("未公开", exact=True)).to_be_visible()
        expect(dialog.get_by_role("switch")).not_to_be_checked()
        live = dialog.get_by_role("link", name="打开线上应用").get_attribute("href")
        library = viewer.new_page()
        library.goto(base + "/resources", wait_until="networkidle")
        expect(library.locator(".example-card")).to_have_count(0)
        expect(library.locator(".work-card")).to_have_count(0)
        expect(library.get_by_text("还没有公开作品")).to_be_visible()
        shot(library, "community-empty")
        dialog.get_by_label("作品名称").fill(title)
        dialog.get_by_label("公开署名").fill("山野运动工作室")
        dialog.get_by_label("分类").select_option("生活")
        dialog.get_by_label("作品简介").fill("安排课程预约、管理会员，在总览中查看最近动态。")
        shot(author, "share")
        button(dialog, "发布到资源库").click()
        expect(dialog.get_by_text("已发布到资源库", exact=True)).to_be_visible()
        work_path = dialog.get_by_role("link", name="查看作品").get_attribute("href")
        button(library, "刷新作品").click()
        card = library.locator(".work-card").filter(has_text=title)
        expect(card).to_have_count(1)
        detail = open_tab(library, card)
        expect(detail).to_have_url(base + work_path)
        expect(detail.get_by_text("仅体验")).to_be_visible()
        expect(button(detail, "Remix")).to_have_count(0)
        try_app(frame_ready(detail))
        full = open_tab(detail, detail.get_by_role("link", name="独立打开"))
        expect(full).to_have_url(base + work_path + "/play")
        standalone = frame_ready(full)
        standalone.get_by_text("预约记录", exact=True).first.click()
        expect(standalone.get_by_text("体验访客", exact=True)).to_be_visible()
        full.close()
        button(detail, "收藏作品").click()
        button(library, "已收藏").click()
        expect(card).to_have_count(1)
        button(library, "可 Remix").click()
        expect(card).to_have_count(0)
        print("PASS 发布与公开分离、仅体验、访客写入、独立打开和收藏筛选", flush=True)

        alternate = owner.new_page()
        alternate.goto(base + "/resources", wait_until="networkidle")
        button(alternate, "分享我的应用").click()
        alternate.locator(".select-work a").click()
        old_share = alternate.get_by_role("dialog")
        button(old_share, "编辑分享").click()
        old_share.get_by_label("作品名称").fill("过期的作品名称")

        button(dialog, "关闭").click()
        for width in [320, 375, 390, 480, 600, 821, 966, 1024, 1152, 1280, 1440]:
            author.set_viewport_size({"width": width, "height": 960})
            fit(author)
        button(author, "添加字段").click()
        button(author, "发送 ⏎").click()
        button(author, "应用到草稿").click()
        expect(author.get_by_text("草稿 V2 · 线上 V1")).to_be_visible()
        button(author, "发布草稿").click()
        expect(author.get_by_text("草稿 V2 · 线上 V2")).to_be_visible()
        detail.reload(wait_until="networkidle")
        expect(detail.locator(".work-facts")).to_contain_text("V1")
        author.goto(base + "/projects", wait_until="networkidle")
        author.locator(".project-share").click()
        expect(dialog.get_by_text("已公开 V1")).to_be_visible()
        button(dialog, "更新到 V2").click()
        dialog.get_by_role("switch").click()
        button(dialog, "确认更新").click()
        expect(dialog.get_by_text("已公开 V2")).to_be_visible()
        button(old_share, "确认更新").click()
        expect(old_share.get_by_role("alert")).to_contain_text("分享已变化")
        button(old_share, "重新同步").click()
        expect(old_share.get_by_text("已公开 V2")).to_be_visible()
        expect(old_share.get_by_text(title, exact=True)).to_be_visible()
        alternate.close()
        print("PASS 资源库分享入口、过期编辑拦截和重新同步", flush=True)
        author.set_viewport_size({"width": 390, "height": 844})
        fit(author)
        shot(author, "share-mobile")
        button(library, "刷新作品").click()
        expect(card).to_contain_text("V2")
        library.reload(wait_until="networkidle")
        expect(card).to_be_visible()
        shot(library, "resources")
        library.set_viewport_size({"width": 390, "height": 844})
        fit(library)
        shot(library, "resources-mobile")
        library.set_viewport_size({"width": 1440, "height": 960})
        library.get_by_label("搜索资源").fill("山野运动工作室")
        expect(card).to_have_count(1)
        library.get_by_label("搜索资源").fill("不存在的应用")
        expect(card).to_have_count(0)
        button(library, "重置筛选").click()
        detail.reload(wait_until="networkidle")
        expect(detail.locator(".work-facts")).to_contain_text("V2")
        frame_ready(detail)
        shot(detail, "community-detail")
        detail.set_viewport_size({"width": 390, "height": 844})
        fit(detail)
        shot(detail, "community-mobile")
        detail.set_viewport_size({"width": 1440, "height": 960})
        button(detail, "Remix").click()
        button(detail, "取消").click()
        featured = viewer.new_page()
        featured.goto(base, wait_until="networkidle")
        expect(featured.locator(".featured .work-card")).to_contain_text(title)
        featured.close()
        projects = viewer.new_page()
        projects.goto(base + "/projects", wait_until="networkidle")
        expect(projects.locator(".project-card")).to_have_count(0)
        button(detail, "Remix").click()
        shot(detail, "remix")
        button(detail, "确认 Remix").click()
        expect(detail.get_by_text("已添加到我的项目")).to_be_visible()
        expect(projects.locator(".project-card")).to_have_count(1, timeout=12000)
        expect(projects.locator(".project-card")).to_contain_text(title + " · Remix")
        detail.get_by_role("link", name="进入工作台").click()
        detail.wait_for_url("**/w/*")
        assert detail.url != original
        copy = frame_ready(detail)
        expect(button(copy, "新增第一条预约记录")).to_be_visible()
        button(copy, "新增第一条预约记录").click()
        expect(copy.get_by_placeholder("请输入来源")).to_be_visible()
        expect(detail.get_by_text("版本 1 ▾")).to_be_visible()
        snapshot = detail.locator(".chat .msg").filter(has_text="社区快照")
        expect(snapshot.locator(".version-card")).to_contain_text("Remix 初始版本")
        snapshot_run = snapshot.get_attribute("data-run-id")
        snapshot_version = snapshot.locator(".version-card").get_attribute("data-version-id")
        assert snapshot_run and snapshot_version
        button(detail, "修改主题色").click()
        button(detail, "发送 ⏎").click()
        button(detail, "应用到草稿").click()
        expect(detail.get_by_text("版本 2 ▾")).to_be_visible()
        print("PASS 两次线上发布、显式更新、手机布局、Remix 取消与确认、跨页项目刷新和独立迭代", flush=True)

        button(dialog, "从资源库撤下").click()
        button(dialog, "确认撤下").click()
        expect(dialog.get_by_text("已从资源库撤下", exact=False)).to_be_visible()
        button(library, "刷新作品").click()
        expect(library.get_by_text("还没有公开作品")).to_be_visible()
        library.goto(base + work_path, wait_until="networkidle")
        expect(library.get_by_text("作品已撤下或不存在。")).to_be_visible()
        expect(library.locator("iframe")).to_have_count(0)
        library.goto(base + live, wait_until="networkidle")
        expect(library.get_by_text("最近动态", exact=True)).to_be_visible()
        detail.reload(wait_until="networkidle")
        frame_ready(detail)
        expect(detail.get_by_text("版本 2 ▾")).to_be_visible()
        expect(snapshot).to_have_attribute("data-run-id", snapshot_run)
        expect(snapshot.locator(".version-card")).to_have_attribute("data-version-id", snapshot_version)
        expect(detail.locator(".chat .version-card")).to_have_count(2)
        assert not errors, errors
        print("PASS 撤下后旧作品链接不可用，访客链接与已修改副本均可使用")
    finally:
        browser.close()
