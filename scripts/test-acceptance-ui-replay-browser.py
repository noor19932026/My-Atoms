"""Offline component contract checks. No real projects, AI requests, or acceptance runs."""
import json
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


# Bundle the production controls without starting Next or writing to the project database.
entry = """
import { createRoot } from "react-dom/client";
import Acceptance from "./src/components/acceptance/Acceptance";
import RepairStatus from "./src/components/acceptance/RepairStatus";
import { appliedState, candidateState } from "./src/components/acceptance/repair";
import "./src/app/globals.css";
import "./src/app/workspace.css";
const render = createRoot(document.querySelector("main"));
window.show = id => render.render(<>
  <Acceptance key={id} projectUrl="/contract" versionId={id} version={2} remaining={4000} />
  <RepairStatus state={candidateState({})} scope="尚未应用"/>
  <RepairStatus state={appliedState({mode:"iterate",status:"ready",
    summary:"修复方案已应用到新草稿，编译通过。请在预览中复测。"}, "")} scope="V1 · 历史版本"/>
</>);
show("v2");
"""
build = """
require("esbuild").buildSync({
  stdin: { contents: process.argv[1], loader: "tsx", resolveDir: process.cwd() },
  bundle: true, jsx: "automatic", outfile: process.argv[2], minify: true,
});
"""
with tempfile.TemporaryDirectory(prefix="repair-contract-") as tmp, sync_playwright() as pw:
    bundle = Path(tmp) / "view.js"
    subprocess.run(["node", "-e", build, entry, str(bundle)], check=True)
    browser = pw.chromium.launch()
    try:
        for width, status, title in [(390, "timed_out", "验收已超时"), (320, "superseded", "验收已失效")]:
            page = browser.new_page(viewport={"width": width, "height": 780})
            requests = []

            def serve(route):
                req = route.request
                if req.url == "http://127.0.0.1/":
                    route.fulfill(content_type="text/html", body='<meta charset="utf-8"><main></main>')
                    return
                if req.url != "http://127.0.0.1/contract/acceptance":
                    route.abort()
                    return
                requests.append((req.method, req.post_data))
                interrupted = {"id": "case", "versionId": "v2", "status": status,
                               "checks": [], "startedAt": 1000, "finishedAt": 2000}
                route.fulfill(json={"report": interrupted})

            page.route("**/*", serve)
            page.goto("http://127.0.0.1/")
            page.add_style_tag(path=bundle.with_suffix(".css"))
            page.add_script_tag(path=bundle)
            expect(page.get_by_text("候选待复测", exact=True)).to_be_visible()
            expect(page.get_by_text("修复已应用 · 待复测", exact=True)).to_be_visible()
            expect(page.get_by_text("V1 · 历史版本", exact=True)).to_be_visible()
            trigger = page.get_by_role("button", name="运行验收")
            trigger.click()
            dialog = page.get_by_role("dialog", name="草稿验收")
            expect(dialog).to_contain_text(title)
            expect(dialog).not_to_contain_text("全部通过")
            expect(dialog.get_by_role("progressbar")).to_have_count(0)
            expect(dialog.get_by_role("button", name="带入修复需求")).to_have_count(0)
            assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            page.wait_for_timeout(2200)  # exceed one polling interval
            assert requests == [("GET", None)]
            dialog.get_by_role("button", name="重新验收").click()
            expect(dialog).to_contain_text(title)
            assert len(requests) == 2 and requests[-1][0] == "POST"
            assert json.loads(requests[-1][1]) == {"expectedVersionId": "v2"}
            page.evaluate("show('v3')")
            expect(dialog).to_have_count(0)
            trigger.click()
            expect(dialog).to_contain_text("返回的结果属于其他版本")
            expect(dialog).not_to_contain_text(title)
            print("PASS offline", width, status, "manual retry, no polling or stale result")
            page.close()
    finally:
        browser.close()
