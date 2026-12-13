"""Browser rule unit tests only. No generated project, API request, model or database."""
from pathlib import Path
from runpy import run_path
from playwright.sync_api import sync_playwright

qa = run_path(str(Path(__file__).resolve().parents[1] / "src/lib/qa/runner.py"))
with sync_playwright() as engine:
    browser = engine.chromium.launch()
    page = browser.new_page(offline=True)
    page.set_default_timeout(2000)
    # Isolated DOM harness: exercise Playwright's handling of actual text, not a model response.
    for mode in ("normal", "stale", "silent", "stuck", "echo"):
        page.set_content("""
        <main id="root"><textarea aria-label="输入"></textarea><button>格式化</button>
        <div role="alert"></div><pre></pre></main>
        <script>
        const mode = '""" + mode + """';
        const source = document.querySelector('textarea'), output = document.querySelector('pre');
        const error = document.querySelector('div');
        document.querySelector('button').onclick = () => {
          try {
            const value = JSON.parse(source.value);
            if (mode === 'stuck' && error.textContent) return;
            error.textContent = '';
            output.textContent = mode === 'echo' ? source.value : JSON.stringify(value, null, 2);
          } catch {
            if (mode !== 'silent') error.textContent = 'JSON 格式错误';
            if (mode !== 'stale') output.textContent = '';
          }
        }
        </script>""")
        check = qa["json_format"](page, page.locator("main"))
        assert check["status"] == ("passed" if mode == "normal" else "failed"), (mode, check)
    page.set_content("""<main id="root"><textarea></textarea><p>字符数：<span>0</span></p></main>
      <script>document.querySelector('textarea').oninput = e =>
        document.querySelector('span').textContent = e.target.value.length;</script>""")
    root = page.locator("main")
    assert qa["characters"](page, root)["status"] == "passed"
    assert qa["json_format"](page, root)["status"] == "skipped"
    browser.close()
print("PASS JSON 格式化、残留、无提示、恢复失败、原文回显，字符计数、清空及未知控件跳过")
