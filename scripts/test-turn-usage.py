"""Verify the three real turns before and after a workspace reload on loopback."""
import json
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def check_turn(page, button, usage, screenshot=None):
    requests = usage["requests"]
    assert button.get_attribute("data-turn-usage") == str(requests)
    expect(button).to_contain_text(f"LLM {requests} 次")
    button.click()
    expect(button).to_have_attribute("aria-expanded", "true")
    info = page.locator("[data-turn-usage-details]")
    expect(info).to_be_visible()
    assert info.get_attribute("id") == button.get_attribute("aria-controls")
    expect(info).to_contain_text(f"本轮实际请求 {requests} 次")
    for key, label in [("input", "输入"), ("output", "输出")]:
        count = usage[key + "Tokens"]
        missing = usage["missing" + key.capitalize()]
        assert info.get_attribute("data-" + key + "-tokens") == ("unknown" if count is None else str(count))
        assert info.get_attribute("data-missing-" + key) == str(missing)
        block = info.locator("dl > div").filter(has_text=label + " Token")
        expect(block).to_contain_text("未返回" if count is None else f"{count:,}")
        if missing:
            expect(block).to_contain_text(f"缺少 {missing} 次记录")
    stages = info.locator("[data-usage-stage]")
    expect(stages).to_have_count(len(usage["stages"]))
    observed = [(item.get_attribute("data-usage-stage"), int(item.get_attribute("data-requests")))
                for item in stages.all()]
    assert sorted(observed) == sorted((r["stage"], r["requests"]) for r in usage["stages"])
    assert sum(n for _, n in observed) == requests
    if screenshot:
        info.scroll_into_view_if_needed()
        page.screenshot(path=screenshot, animations="disabled")
        print("SCREENSHOT", screenshot, flush=True)
    button.click()
    expect(button).to_have_attribute("aria-expanded", "false")
    expect(info).to_have_count(0)


def exercise(browser):
    base = os.environ["ATOMS_BASE_URL"]
    address = urlsplit(base)
    assert address.scheme == "http" and address.hostname == "127.0.0.1" and address.port
    expected = json.load(sys.stdin)
    assert len(expected) == 3
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    context.add_cookies([dict(name="atoms_author", value=os.environ["TURN_AUTHOR"], url=base + "/")])
    page = context.new_page()
    page.set_default_timeout(7000)
    buttons = page.locator("[data-turn-usage]")
    writes = []
    page.on("request", lambda req: writes.append(req.method)
            if req.method == "POST" and req.url.endswith(("/runs", "/publish", "/api/projects")) else None)
    page.goto(base + "/w/" + os.environ["TURN_SLUG"], wait_until="networkidle")
    for step in ("open", "refresh"):
        if step == "refresh":
            page.reload(wait_until="networkidle")
        current = -1
        try:
            expect(buttons).to_have_count(len(expected), timeout=7500)
            for current, item in enumerate(expected):
                save = step == "refresh" and current == 2
                check_turn(page, buttons.nth(current), item, os.environ.get("TURN_SCREENSHOT") if save else None)
        except Exception as error:
            print("FAIL", sys.argv[1], step, "turn", current, "buttons", buttons.count(),
                  "visible panels", page.locator("[data-turn-usage-details]:visible").count(),
                  type(error).__name__, flush=True)
            raise
        print("PASS", sys.argv[1], step, "3 turn details match API", flush=True)
    assert not writes
    context.close()


if __name__ == "__main__":
    try:
        with sync_playwright() as pw:
            chromium = pw.chromium.launch()
            try:
                exercise(chromium)
            finally:
                chromium.close()
    except Exception:
        sys.exit(1)
