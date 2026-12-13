"""Private stdin/stdout protocol. Only trusted checks, never user-provided selectors or scripts."""
import json
import re
import sys

from playwright.sync_api import Error, TimeoutError, sync_playwright

URL = "https://acceptance.invalid/"
# CSS transforms can leave both card faces in innerText. Require painted, hit-testable text.
VISIBLE = """root => {
  const texts = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n, count = 0;
  while ((n = walk.nextNode()) && ++count < 3000) {
    const el = n.parentElement, text = n.textContent.trim();
    if (!text || el.closest('button,[role=button],header,footer,nav,script,style,svg')) continue;
    if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const style = getComputedStyle(el);
    if (style.color === 'rgba(0, 0, 0, 0)' || parseFloat(style.fontSize) < 6) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    if ([...range.getClientRects()].some(r => r.width && r.height &&
      el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)))) texts.push(text);
  }
  return texts;
}"""


def result(status, detail):
    return {"status": status, "detail": detail}


def body(root):
    return {t for t in root.evaluate(VISIBLE) if re.search(r"[A-Za-z\u4e00-\u9fff]{2}", t)
            and not re.search(r"第\s*[\d一二三四五六七八九十]+\s*[页张条]|进度|已翻|剩余|计时", t)}


def button(root, pattern):
    controls = root.get_by_role("button", name=re.compile(pattern, re.I))
    # A rotated face can match the same name even when the other face receives clicks.
    for candidate in controls.all()[:8]:
        if candidate.evaluate("""el => {const r=el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}"""):
            return candidate
    return controls.first


def switch(page, root, flip):
    first = r"翻面|翻转|查看答案|显示答案|flip" if flip else r"下一[张页条个句]|下一个|next"
    back = r"翻回|翻面|翻转|查看问题|隐藏答案|返回正面|flip" if flip else r"上一[张页条个句]|previous|prev"
    before = body(root)
    control = button(root, first)
    if not before or not control.count():
        return result("skipped", "无法定位可见正文或切换按钮，请人工确认")
    control.click()
    page.wait_for_timeout(900)
    after = body(root)
    if not (before - after and after - before):
        return result("failed", "点击后未观测到原正文隐藏且新正文出现")
    reverse = button(root, back)
    if not reverse.count():
        return result("skipped", "首次切换有变化，未定位到返回按钮")
    reverse.click()
    page.wait_for_timeout(900)
    restored = body(root)
    if not (before - after <= restored) or (after - before) & restored:
        return result("failed", "反向切换后正文未还原或两面同时显示")
    return result("passed", "正反面分别可见，翻回后恢复原文" if flip else "下一张正文改变，上一张恢复原文")


def compute(page, root, paper):
    fields = root.locator("input:visible")
    calc = button(root, r"计算|求和|相加|等于|^=$|calculate")
    if fields.count() != 2 or not calc.count():
        return result("skipped", "无法可靠识别两项输入和计算按钮")
    if paper:
        fields = [root.get_by_label(re.compile(k)).first for k in ["页数", "份数"]]
        if not all(f.count() for f in fields):
            labels = root.inner_text()
            if not re.search(r"页数[\s\S]*份数", labels):
                return result("skipped", "无法确认页数和份数的输入顺序")
            fields = root.locator("input:visible").all()
    else:
        fields = fields.all()
    for a, b in [(17, 3), (37, 11)]:
        expected = ((a + 3) // 4) * b if paper else a + b
        pattern = re.compile(r"(?<![\d.])" + str(expected) + r"(?![\d.])" + (r"\s*张" if paper else ""))
        old = " ".join(root.evaluate(VISIBLE))
        fields[0].fill(str(a))
        fields[1].fill(str(b))
        calc.click()
        page.wait_for_timeout(450)
        text = " ".join(root.evaluate(VISIBLE))
        if pattern.search(old):
            return result("skipped", "操作前页面已含预期数值，无法判定结果来源")
        if not pattern.search(text):
            return result("failed", f"输入 {a} 和 {b} 后未显示预期结果 {expected}")
    return result("passed", "两组输入均产生正确结果，已验证重新计算")


def run(browser, data):
    errors = set()
    # The opaque CSP sandbox already disallows service workers. Playwright's service_workers="block"
    # would inject a navigator access that throws in the sandbox before any app code runs.
    context = browser.new_context(offline=True, viewport={"width": 1120, "height": 800})
    page = context.new_page()
    page.set_default_timeout(2400)
    page.on("pageerror", lambda _: errors.add("exception"))
    page.on("crash", lambda _: errors.add("crash"))
    page.on("console", lambda m: errors.add("console") if m.type == "error" else None)

    def route(request):
        if request.request.url == URL and request.request.resource_type == "document":
            request.fulfill(body=data["html"], content_type="text/html; charset=utf-8",
                            headers={"content-security-policy": data["policy"]})
        else:
            request.abort()

    context.route("**/*", route)
    checks = {k: result("skipped", "未识别出可可靠验证的核心操作") for k in data["checks"]}
    try:
        page.goto(URL, wait_until="domcontentloaded", timeout=7000)
        root = page.locator("#root")
        root.locator(":scope > *:visible").first.wait_for()
        page.wait_for_timeout(300)
        if "无法启动应用，请返回工作台检查" in root.inner_text():
            raise ValueError()
        checks["load"] = result("passed", "当前草稿在独立浏览器中显示内容")
    except (ValueError, Error):
        checks["load"] = result("failed", "页面未在时限内显示应用内容")
        return checks
    for key in data["checks"]:
        try:
            if key in ("cue", "flip"):
                checks[key] = switch(page, root, key == "flip")
            elif key in ("paper", "add"):
                checks[key] = compute(page, root, key == "paper")
            elif key == "mobile":
                page.set_viewport_size({"width": 390, "height": 844})
                page.wait_for_timeout(450)
                fits = root.evaluate("""r => document.documentElement.scrollWidth <= innerWidth+1 &&
                  [...r.querySelectorAll('button,input,textarea,canvas')].filter(n => n.checkVisibility())
                    .every(n => {const b=n.getBoundingClientRect();return b.left>=-1 && b.right<=innerWidth+1}) &&
                  !!r.querySelector('*') && r.getBoundingClientRect().width > 0""")
                checks[key] = result("passed", "390px 宽度无横向溢出") if fits else result("failed", "窄屏内容缺失或横向溢出")
        except TimeoutError:
            checks[key] = result("failed", "目标控件超时或被遮挡，无法完成操作")
        except Error:
            checks[key] = result("failed", "页面异常，操作未完成")
    checks["runtime"] = result("failed", "发现运行异常或控制台错误") if errors else result("passed", "未捕获运行异常")
    return checks


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    with sync_playwright() as engine:
        browser = engine.chromium.launch(timeout=10000)
        try:
            report = run(browser, payload)
        finally:
            browser.close()
    print(json.dumps(report))
