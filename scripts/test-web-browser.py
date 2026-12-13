"""Browser acceptance against an isolated local ATOMS_LLM_DISABLED=1 instance."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ["ATOMS_BASE_URL"].rstrip("/")
assert urlsplit(base).hostname in {"localhost", "127.0.0.1"}
screens = os.getenv("ATOMS_TEST_SCREENSHOTS") or os.getenv("ATOMS_UI_SCREENSHOTS")


def shot(page, name):
    if screens:
        Path(screens).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(screens) / f"web-{name}.png"), animations="disabled")


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def create(page, prompt, template):
    page.goto(base, wait_until="networkidle")
    expect(page.locator(".engine")).to_contain_text("本地引擎")
    composer = page.get_by_label("应用需求")
    examples = {"timer": "番茄钟", "site": "摄影作品集", "snake": "贪吃蛇"}
    if template in examples:
        button(page.get_by_role("group", name="Web 应用示例"), examples[template]).click()
        expect(composer).to_have_value(prompt)
        if template == "timer":
            shot(page, "home")
    else:
        composer.fill(prompt)
    with page.expect_response("**/api/projects") as creation:
        button(page, "开始生成 →").click()
    assert creation.value.ok, creation.value.status
    project = base + "/api/projects/" + creation.value.json()["project"]["id"]
    page.wait_for_url("**/w/*")
    expect(page.locator(".version-card")).to_have_count(1, timeout=20000)
    state = page.request.get(project).json()
    assert state["runs"][0]["source"] == "rules", "Expected the offline engine"
    assert state["project"]["spec"]["web"]["template"] == template
    expect(page.locator(".web-source").first).to_have_text("本地模板")
    expect(page.locator('iframe[title="应用预览"]')).to_have_attribute("sandbox", "allow-scripts")
    frame = page.frame_locator('iframe[title="应用预览"]')
    expect(frame.locator("#root")).to_be_visible()
    assert frame.locator("#root").evaluate("() => !window.__ATOMS__?.token")
    return frame


def revise(page, text, capture=False):
    page.get_by_label("项目对话").fill(text)
    button(page, "发送 ⏎").click()
    card = page.get_by_role("region", name="待确认方案")
    expect(card).to_contain_text(text)
    expect(card).to_contain_text("本地模板")
    expect(page.locator(".version-card")).to_have_count(1)
    if capture:
        shot(page, "proposal")
        page.reload(wait_until="networkidle")
        expect(card).to_contain_text(text)
    button(card, "应用到草稿").click()
    expect(page.locator(".version-card")).to_have_count(2, timeout=20000)
    expect(card).to_have_count(0)


def publish(page, visitor):
    with page.expect_response("**/publish") as published:
        button(page, "发布草稿").click()
    assert published.value.ok, published.value.status
    path = published.value.json()["url"]
    assert path.startswith("/p/")
    expect(page.get_by_role("link", name="打开线上")).to_have_attribute("href", path)
    response = visitor.goto(base + path)
    assert response.ok, response.status
    expect(visitor.locator("#root")).to_be_visible()
    assert visitor.evaluate("!window.__ATOMS__?.token")


def timer(page, visitor):
    frame = create(page, "做一个 25 分钟番茄钟，支持暂停和重置", "timer")
    face = frame.get_by_role("timer")
    expect(face).to_have_text("25:00")
    shot(page, "timer")
    button(frame, "开始").click()
    expect(face).to_have_text(re.compile(r"24:5\d"))
    button(frame, "暂停").click()
    expect(button(frame, "继续")).to_be_visible()
    paused = face.text_content()
    page.clock.run_for(2200)
    expect(face).to_have_text(paused)
    button(frame, "继续").click()
    expect(face).not_to_have_text(paused)
    button(frame, "重置").click()
    expect(face).to_have_text("25:00")
    revise(page, "改成 15 分钟，保留暂停功能", capture=True)
    expect(face).to_have_text("15:00")
    publish(page, visitor)
    live = visitor.get_by_role("timer")
    expect(live).to_have_text("15:00")
    shot(page, "timer-published")
    button(visitor, "开始").click()
    expect(live).to_have_text(re.compile(r"14:5\d"))
    button(visitor, "暂停").click()
    expect(button(visitor, "继续")).to_be_visible()
    button(page, "版本 2 ▾").click()
    button(page, "恢复草稿").click()
    expect(page.locator(".version-card")).to_have_count(3)
    expect(face).to_have_text("25:00")
    visitor.reload()
    expect(live).to_have_text("15:00")
    print("PASS 番茄钟计时、暂停、继续、重置，对话提案刷新确认，恢复草稿不改变访客版本", flush=True)


def site(page, visitor):
    frame = create(page, "设计一个摄影作品集网站，按分类筛选，可看大图", "site")
    gallery = frame.get_by_role("region", name="摄影作品")
    works = gallery.get_by_role("button")
    expect(works).to_have_count(6)
    shot(page, "site")
    button(frame, "人像").click()
    expect(works).to_have_count(2)
    expect(gallery.locator('[data-category="人像"]')).to_have_count(2)
    opener = button(gallery, "查看大图 · 日落之前")
    opener.click()
    dialog = frame.get_by_role("dialog", name="作品详情")
    expect(dialog.get_by_role("heading")).to_contain_text("日落之前")
    button(dialog, "下一张").click()
    expect(dialog.get_by_role("heading")).to_contain_text("蓝色时刻")
    shot(page, "site-detail")
    button(dialog, "关闭").click()
    expect(dialog).to_have_count(0)
    expect(button(frame, "人像")).to_have_attribute("aria-pressed", "true")
    expect(opener).to_be_focused()
    revise(page, "把标题改为「光影档案」，主题色换成绿色")
    expect(frame.get_by_role("heading", name="光影档案")).to_be_visible()
    assert frame.locator("html").evaluate("el => getComputedStyle(el).getPropertyValue('--accent').trim()") == "#15803d"
    expect(works).to_have_count(6)
    publish(page, visitor)
    visitor.set_viewport_size({"width": 390, "height": 844})
    expect(visitor.get_by_role("heading", name="光影档案")).to_be_visible()
    assert visitor.evaluate("document.documentElement.scrollWidth <= innerWidth")
    button(visitor, "菜单").click()
    button(visitor, "建筑系列").click()
    expect(visitor.locator('[data-category="建筑"]')).to_have_count(2)
    expect(button(visitor, "菜单")).to_have_attribute("aria-expanded", "false")
    shot(visitor, "site-mobile")
    button(visitor, "查看大图 · 拾级").click()
    detail = visitor.get_by_role("dialog", name="作品详情")
    expect(detail.get_by_role("heading")).to_contain_text("拾级")
    button(detail, "下一张").click()
    expect(detail.get_by_role("heading")).to_contain_text("留白")
    shot(visitor, "site-mobile-detail")
    button(detail, "关闭").click()
    expect(detail).to_have_count(0)
    expect(button(visitor, "建筑")).to_have_attribute("aria-pressed", "true")
    print("PASS 作品集分类、查看大图、切换、关闭、保留焦点，对话改标题配色，访客手机筛选和详情", flush=True)


def fit_game(area, layout):
    boxes = []
    for part in ("board", "controls"):
        element = area.locator(f'[data-testid="snake-{part}"]')
        expect(element).to_be_visible()
        boxes.append(element.bounding_box())
        assert element.evaluate("""node => {
          const r = node.getBoundingClientRect();
          return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
        }"""), f"棋盘或计分区超出可视范围 {part}"
    assert area.locator("html").evaluate("el => el.scrollWidth <= innerWidth + 1 && el.scrollHeight <= innerHeight + 1")
    board, score = boxes
    if layout == "right":
        assert score["x"] >= board["x"] + board["width"] - 1, boxes
    elif layout == "bottom":
        assert score["y"] >= board["y"] + board["height"] - 1, boxes
    else:
        assert score["y"] + score["height"] <= board["y"] + 1, boxes


def snake(page, visitor):
    frame = create(page, "做一个单屏贪吃蛇 H5 游戏，右侧显示分数和操作说明，手机上下布局", "snake")
    game = frame.locator('[data-testid="snake-game"]')
    expect(game).to_have_attribute("data-status", "ready")
    expect(game).to_have_attribute("data-top", "false")
    speed = game.get_attribute("data-speed")
    assert int(speed) > 0
    fit_game(frame, "right")
    shot(page, "snake")
    button(frame, "开始游戏").click()
    expect(game).to_have_attribute("data-status", "playing")
    score = frame.locator('[data-testid="snake-score"]')
    expect(score).to_have_text(re.compile(r"^[1-9]\d*0$"))
    expect(game).to_have_attribute("data-status", "over")
    expect(game.get_by_role("status")).to_contain_text("撞到墙壁")
    button(frame, "重新开始").click()
    expect(game).to_have_attribute("data-status", "playing")
    expect(score).to_have_text("0")
    page.keyboard.press("ArrowUp")
    expect(game.locator('svg g[transform*="rotate(270)"]')).to_be_visible()
    button(frame, "暂停").click()
    expect(game).to_have_attribute("data-status", "paused")
    button(frame, "继续").click()
    expect(game).to_have_attribute("data-status", "playing")
    publish(page, visitor)
    for width, height in [(390, 844), (360, 640)]:
        visitor.set_viewport_size({"width": width, "height": height})
        fit_game(visitor, "bottom")
        shot(visitor, f"snake-{width}")
    # A pointer swipe on the narrow board must start play and turn the snake upward.
    board = visitor.locator('[data-testid="snake-board"]').bounding_box()
    x, y = board["x"] + board["width"] / 2, board["y"] + board["height"] / 2
    visitor.mouse.move(x, y)
    visitor.mouse.down()
    visitor.mouse.move(x, y - 70, steps=4)
    visitor.mouse.up()
    expect(visitor.locator('svg g[transform*="rotate(270)"]')).to_be_visible()
    revise(page, "把计分栏移到顶部，速度保持不变")
    expect(game).to_have_attribute("data-top", "true")
    expect(game).to_have_attribute("data-speed", speed)
    fit_game(frame, "top")
    shot(page, "snake-revised")
    original_url = visitor.url
    visitor.reload()
    fit_game(visitor, "bottom")
    publish(page, visitor)
    assert visitor.url == original_url
    live = visitor.locator('[data-testid="snake-game"]')
    expect(live).to_have_attribute("data-speed", speed)
    fit_game(visitor, "top")
    shot(visitor, "snake-republished")
    button(visitor, "开始游戏").click()
    expect(live).to_have_attribute("data-status", "playing")
    expect(live.locator('[data-testid="snake-score"]')).not_to_have_text("0")
    print("PASS 贪吃蛇得分、碰撞重开、暂停、键盘和滑动、两种手机布局、保速修改及原链接重发", flush=True)


def check_split(area, amount, expected):
    expect(area.get_by_role("heading", name="同行账单")).to_be_visible()
    assert area.locator("html").evaluate("el => getComputedStyle(el).getPropertyValue('--accent').trim()") == "#2563eb"
    area.get_by_label("总金额").fill(amount)
    button(area, "按权重").click()
    area.get_by_label("权重 2").fill("2")
    for i, value in enumerate(expected, 1):
        expect(area.get_by_label(f"应付 {i}")).to_have_text("¥" + value)


def split(page, visitor):
    frame = create(page, "做一个旅行费用分摊器，按人数或权重计算每人应付", "split")
    frame.get_by_label("总金额").fill("100")
    for i, value in enumerate(("33.34", "33.33", "33.33"), 1):
        expect(frame.get_by_label(f"应付 {i}")).to_have_text("¥" + value)
    button(frame, "按权重").click()
    frame.get_by_label("权重 2").fill("2")
    for i, value in enumerate(("25.00", "50.00", "25.00"), 1):
        expect(frame.get_by_label(f"应付 {i}")).to_have_text("¥" + value)
    shot(page, "split")
    for i in range(1, 4):
        frame.get_by_label(f"权重 {i}").fill("0")
    expect(frame.get_by_role("alert")).to_contain_text("大于零")
    expect(frame.get_by_label("应付 1")).to_have_text("—")
    button(frame, "平均分摊").click()
    expect(frame.get_by_label("应付 1")).to_have_text("¥33.34")
    revise(page, "把标题改为「同行账单」，主题色换成蓝色")
    check_split(frame, "120", ("30.00", "60.00", "30.00"))
    visitor.set_viewport_size({"width": 1280, "height": 800})
    publish(page, visitor)
    check_split(visitor, "200.01", ("50.00", "100.01", "50.00"))
    shot(visitor, "split-published")
    print("PASS 分摊工具百元均分尾差、1∶2∶1 权重分配、零权重校验、改标题配色及发布后访客验算", flush=True)


with sync_playwright() as api:
    browser = api.chromium.launch()
    try:
        errors = []
        author, guest = [browser.new_page(viewport={"width": 1440, "height": 960}) for _ in range(2)]
        for tab in (author, guest):
            tab.set_default_timeout(15000)
            tab.on("pageerror", lambda err: errors.append(str(err)))
        author.clock.install()
        timer(author, guest)
        snake(author, guest)
        site(author, guest)
        split(author, guest)
        assert not errors, errors
    finally:
        browser.close()
