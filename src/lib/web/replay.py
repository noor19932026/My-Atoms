"""Run one fixed JSON interaction inside a fresh opaque-origin, offline Chromium frame."""
import json
import re
import sys

from playwright.sync_api import Error, sync_playwright

HOST = "https://repair.invalid/"
APP = HOST + "preview"
# The trusted parent keeps only error flags and source line numbers. The app never receives
# credentials, the selected log, a test script, or a selector supplied by the model.
SHELL = r"""<!doctype html><script>
const flags = {ready:false, error:false, kind:null, lines:[]};
window.addEventListener('message', e => {
  if (e.source !== document.querySelector('iframe').contentWindow || e.origin !== 'null') return;
  const d = e.data || {};
  if (d.type === 'atoms:ready') flags.ready = true;
  if (d.type === 'atoms:error') flags.error = true;
  if (d.type !== 'atoms:log' || d.level !== 'error') return;
  flags.error = true;
  if (!/^SyntaxError\b.*json/i.test(d.message) || !Array.isArray(d.frames)) return;
  flags.kind = d.kind;
  flags.lines = d.frames.slice(0,10).filter(f => f.file === 'src/App.tsx' && Number.isInteger(f.line))
    .map(f => f.line);
});
</script><iframe sandbox="allow-scripts" referrerpolicy="no-referrer"
 style="border:0;width:1050px;height:740px" src="/preview"></iframe>"""
BUTTON = re.compile(r"格式化|美化|format|beautify", re.I)
FEEDBACK = re.compile(
    r"无效|非法|错误|有误|失败|不是有效|不合法|不正确|无法解析|请(?:检查|输入|提供).{0,20}(?:格式|正确|有效|合法|JSON)"
    r"|invalid|not valid|syntaxerror|error|unexpected|expected .+ at position|failed to parse", re.I)
# Read visible output, excluding the editable input. The result never leaves the runner.
READ = """root => {
  const visible = el => el.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    el.getClientRects().length && getComputedStyle(el).color !== 'rgba(0, 0, 0, 0)';
  const outputs = [], text = [];
  for (const el of [...root.querySelectorAll('pre,code,output,textarea[readonly],input[readonly]')].slice(0,32)) {
    if (visible(el)) outputs.push((el.value ?? el.innerText).slice(0,8192));
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node, count = 0;
  while ((node = walk.nextNode()) && ++count < 2000) {
    const el = node.parentElement;
    if (!el || el.closest('textarea,button,input,script,style') || !visible(el)) continue;
    text.push(node.textContent.trim().slice(0,1024));
  }
  return {outputs, text:text.filter(Boolean)};
}"""


def snapshot(root):
    state = root.evaluate(READ)
    return state["outputs"], state["text"] + state["outputs"]


def formatted(outputs, expected):
    for output in outputs:
        try:
            if "\n" in output and json.loads(output) == expected:
                return True
        except (ValueError, RecursionError):
            continue
    return False


def exercise(page, data, faults):
    page.goto(HOST, wait_until="domcontentloaded", timeout=5500)
    page.wait_for_function("flags.ready", timeout=3200)
    frame = page.frame_locator("iframe")
    root = frame.locator("#root")
    editor = root.locator('textarea:visible:not([readonly]),input[type=text]:visible:not([readonly])')
    button = root.get_by_role("button", name=BUTTON)
    if editor.count() != 1 or button.count() != 1:
        return "controls"

    def act(value):
        editor.fill(value)
        button.click()
        page.wait_for_timeout(350)
        return snapshot(root)

    def failure():
        return faults or page.evaluate("flags.error")

    good = {"value": 42}
    initial, _ = snapshot(root)
    if failure() or formatted(initial, good):
        return "ambiguous"
    outputs, before = act('{"value":42}')
    if failure() or not formatted(outputs, good):
        return "valid"
    outputs, invalid = act("{")
    if data["stage"] == "original":
        flags = page.evaluate("flags")
        expected = data["expected"]
        if flags["kind"] != expected["kind"] or expected["line"] not in flags["lines"]:
            return "unmatched"
        return "reproduced"
    if failure():
        return "exception"
    if re.search(r'["\']?value["\']?\s*:\s*42\b', " ".join(invalid)):
        return "stale"
    feedback = {value for value in set(invalid) - set(before) if FEEDBACK.search(value)}
    if not feedback:
        return "silent"
    other = {"next": 73}
    outputs, recovered = act('{"next":73}')
    if failure() or not formatted(outputs, other) or feedback.intersection(recovered) or formatted(outputs, good):
        return "recovery"
    return "passed"


def run(data):
    with sync_playwright() as engine:
        browser = engine.chromium.launch(chromium_sandbox=True, timeout=10000)
        try:
            context = browser.new_context(offline=True, accept_downloads=False, viewport={"width": 1100, "height": 800})
            faults = set()
            pages = {HOST: (SHELL, {}), APP: (data["html"], {"content-security-policy": data["policy"]})}

            def route(request):
                url = request.request.url
                if url in pages and request.request.resource_type == "document" and request.request.method == "GET":
                    html, headers = pages.pop(url)
                    request.fulfill(body=html, content_type="text/html; charset=utf-8", headers=headers)
                else:
                    faults.add("network")
                    request.abort()

            context.route("**/*", route)
            page = context.new_page()
            page.set_default_timeout(2200)
            page.on("pageerror", lambda _: faults.add("exception"))
            page.on("console", lambda m: faults.add("console") if m.type == "error" else None)
            page.on("crash", lambda _: faults.add("crash"))
            try:
                return exercise(page, data, faults)
            except Error:
                return "interaction"
        finally:
            browser.close()


if __name__ == "__main__":
    print(run(json.load(sys.stdin)))
