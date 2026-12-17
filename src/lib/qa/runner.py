"""Private stdin/stdout protocol. Only trusted checks, never user-provided selectors or scripts."""
import json
import re
import sys

from playwright.sync_api import Error, TimeoutError, sync_playwright

URL = "https://acceptance.invalid/"
# CSS transforms can leave both card faces in innerText. Require painted, hit-testable text.
VISIBLE = """(root, includeRules = false) => {
  const texts = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n, count = 0;
  while ((n = walk.nextNode()) && ++count < 3000) {
    const el = n.parentElement, text = n.textContent.trim();
    if (!text || el.closest('button,[role=button],nav,script,style,svg')) continue;
    if (!includeRules && el.closest('header,footer')) continue;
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


def compute_paper(page, root):
    fields = root.locator("input:visible")
    calc = button(root, r"计算|求和|相加|等于|^=$|calculate")
    if fields.count() != 2 or not calc.count():
        return result("skipped", "无法可靠识别两项输入和计算按钮")
    fields = [root.get_by_label(re.compile(k)).first for k in ["页数", "份数"]]
    if not all(f.count() for f in fields):
        labels = root.inner_text()
        if not re.search(r"页数[\s\S]*份数", labels):
            return result("skipped", "无法确认页数和份数的输入顺序")
        fields = root.locator("input:visible").all()
    for a, b in [(17, 3), (37, 11)]:
        expected = ((a + 3) // 4) * b
        pattern = re.compile(r"(?<![\d.])" + str(expected) + r"(?![\d.])\s*张")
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


def editor(root):
    areas = root.locator("textarea:visible:not([readonly]):not([disabled]),[contenteditable=true]:visible")
    if areas.count() == 1:
        return areas.first
    named = root.get_by_role("textbox", name=re.compile("输入|原文|源文本|input|source", re.I))
    return named.first if named.count() == 1 else None


def output(field):
    # Never count the text we just typed as an application result. Include readonly output areas.
    return field.evaluate("""input => {
      const root = document.querySelector('#root');
      const visible = el => el.checkVisibility({opacityProperty:true,visibilityProperty:true})
        && el.getClientRects().length && !input.contains(el);
      const text = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walk.nextNode())) {
        const el = n.parentElement;
        if (!el.closest('textarea,button,script,style') && visible(el)) text.push(n.textContent);
      }
      for (const el of root.querySelectorAll('textarea,input[readonly]'))
        if (visible(el)) text.push(el.value);
      return text.join('');
    }""")


def json_format(page, root):
    field = editor(root)
    action = button(root, r"格式化|美化|排版|format|prettify")
    if field is None or not action.count():
        return result("skipped", "无法唯一定位 JSON 输入区或格式化按钮")
    errors = re.compile(r"错误|失败|不合法|有误|无效|非法|异常|不正确|不是有效|请输入有效|invalid|error|unexpected|failed|expected", re.I)

    def submit(value):
        field.fill(value)
        action.click()
        page.wait_for_timeout(400)
        return output(field)

    def formatted(text, number):
        return re.search(r'\{\s*\n[ \t]+"value"\s*:\s*' + str(number) + r'\s*\n\s*\}', text)

    before = output(field)
    first = submit('{"value":42}')
    if formatted(before, 42):
        return result("skipped", "操作前已有相同内容，无法识别结果来源")
    if not formatted(first, 42):
        return result("failed", "合法输入未显示带换行和缩进的 JSON 结果")
    invalid = submit("{")
    if re.search(r'"value"\s*:\s*42\b', invalid):
        return result("failed", "输入不完整的 JSON 后仍显示上一次的格式化结果")
    if len(errors.findall(invalid)) <= len(errors.findall(first)):
        return result("failed", "输入不完整的 JSON 后没有新增可见错误提示")
    recovered = submit('{"value":73}')
    if not formatted(recovered, 73) or len(errors.findall(recovered)) > len(errors.findall(first)):
        return result("failed", "改正后未显示新结果或错误提示未清除")
    return result("passed", "合法输入格式化成功，非法输入提示错误并清除旧结果，改正后恢复")


def characters(page, root):
    field = editor(root)
    if field is None:
        return result("skipped", "无法定位文本输入框")
    action = button(root, r"^统计$|^计算$|^count$")
    for value in ("Atlas", "Nebula123", ""):
        field.fill(value)
        if action.count():
            action.click()
        page.wait_for_timeout(250)
        text = output(field)
        if not re.search(r"字符(?:总数|数|计数)?|characters?", text, re.I):
            return result("skipped", "未识别明确的字符计数标签")
        size = str(len(value))
        if not re.search(r"(?:字符(?:总数|数|计数)?|character(?:s| count)?)\s*[:：]?\s*" + size +
                         r"(?!\d)|(?<!\d)" + size + r"\s*(?:个字符|characters?)", text, re.I):
            return result("failed", "文本经两次修改和清空，字符数未随输入正确更新")
    return result("passed", "两次输入和清空后的字符数分别为 5、9 和 0")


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
        # Only read geometry and a boolean drawing signal. Never export a screenshot or pixel data.
        surfaces = root.evaluate("""root => [...root.querySelectorAll("canvas,svg")].filter(el =>
          el.checkVisibility({opacityProperty:true,visibilityProperty:true}) && el.getBoundingClientRect().width>=80)
          .slice(0,8).map(el => {
            const b = el.getBoundingClientRect();
            if (b.height<1) return 'collapsed';
            try {
              if (el.localName==='svg') { const rect=el.getBBox(); return rect.width || rect.height ? 'drawn':'unknown'; }
              if (!el.width || !el.height) return 'collapsed';
              const t=document.createElement('canvas'); t.width=t.height=16;
              const ctx=t.getContext('2d');ctx.drawImage(el,0,0,16,16);
              return ctx.getImageData(0,0,16,16).data.some((v,i)=>i%4===3 && v>0) ? 'drawn':'unknown';
            } catch { return 'unknown'; }
          })""")
        if "collapsed" in surfaces or "unknown" in surfaces:
            checks["load"] = result("skipped", "页面已加载，画布或矢量图当前缺少可见绘制证据，请在实际操作后复核")
        elif surfaces:
            checks["load"] = result("passed", "页面已加载，检测到绘制区域，具体交互按独立步骤核对")
    except (ValueError, Error):
        checks["load"] = result("failed", "页面未在时限内显示应用内容")
        return checks
    for key in data["checks"]:
        try:
            if key in ("cue", "flip"):
                checks[key] = switch(page, root, key == "flip")
            elif key == "paper":
                checks[key] = compute_paper(page, root)
            elif key == "explanation":
                expected = data["explanation"]
                text = re.sub(r"\s+", "", "".join(root.evaluate(VISIBLE, True)))
                if re.search(r"(?<![\d.])" + re.escape(expected), text):
                    checks[key] = result("passed", "页面文字含新规则数值及单位")
                else:
                    checks[key] = result("failed", f"请在页面常显说明中写清含 {expected} 的新规则，不要仅修改占位符或示例")
            elif key == "behavior":
                from candidate import run_candidate
                checks[key] = run_candidate(page, root, data.get("candidate"))
            elif key in ("add", "divide", "split") and data.get("numeric", {}).get("kind") == key:
                from arithmetic import run_numeric
                run_numeric(page, root, data["numeric"], checks)
            elif key == "json":
                checks[key] = json_format(page, root)
            elif key == "chars":
                checks[key] = characters(page, root)
            elif key == "mobile":
                page.set_viewport_size({"width": 390, "height": 844})
                page.wait_for_timeout(450)
                fits = root.evaluate("""r => document.documentElement.scrollWidth <= innerWidth+1 &&
                  [...r.querySelectorAll('button,input,textarea,canvas,svg')].filter(n => n.checkVisibility())
                    .every(n => {const b=n.getBoundingClientRect();return b.left>=-1 && b.right<=innerWidth+1}) &&
                  !!r.querySelector('*') && r.getBoundingClientRect().width > 0""")
                if fits and data.get("stackInputs") is True:
                    inputs = root.locator("input:visible:not([readonly])")
                    boxes = [field.bounding_box() for field in inputs.all()] if inputs.count() == 2 else []
                    if len(boxes) != 2 or not all(boxes):
                        checks[key] = result("skipped", "390px 下未能唯一定位两个输入框，请人工核对单列布局")
                    else:
                        first, second = sorted(boxes, key=lambda box: box["y"])
                        if first["y"] + first["height"] > second["y"]:
                            checks[key] = result("failed", "390px 下两个输入框的纵向范围重叠，请在窄屏改用单列上下排列")
                        else:
                            checks[key] = result("passed", "390px 宽度无横向溢出，两个输入框已上下排列")
                elif fits:
                    checks[key] = result("passed", "390px 宽度无横向溢出")
                else:
                    # Only a known element name and numeric geometry leave the sandbox.
                    box = root.evaluate("""root => {
                      for (const el of root.querySelectorAll('main,section,article,form,div,button,input,textarea,canvas')) {
                        const b = el.getBoundingClientRect();
                        if (b.width <= innerWidth + 1 || !el.checkVisibility()) continue;
                        const minimum = parseFloat(getComputedStyle(el).minWidth);
                        return [el.localName, Math.round(b.width), Math.round(minimum) || 0];
                      }
                    }""")
                    detail = "窄屏内容缺失或横向溢出"
                    if (isinstance(box, list) and len(box) == 3 and isinstance(box[0], str)
                            and box[0] in ("main", "section", "article", "form", "div", "button", "input", "textarea", "canvas")
                            and all(isinstance(x, int) and 0 <= x < 100000000 for x in box[1:])):
                        detail += f"。390px 视口中 {box[0]} 宽 {box[1]}px，最小宽度 {box[2]}px"
                    checks[key] = result("failed", detail)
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
