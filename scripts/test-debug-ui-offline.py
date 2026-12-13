"""After next build, test a real local debug route with a saved plan, never a model.
Pass --prefix /atoms-mini for a build using that base path. Uses a new temporary DB.
"""
import argparse
import hashlib
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

SEED = """
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
assert.equal(process.env.ATOMS_LLM_DISABLED, "1");
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [store, { webFiles, buildWeb }, { validatePlan }, { enqueue, checkpoint }] = await Promise.all([
  import("./src/lib/store.ts"), import("./src/lib/web/build.ts"),
  import("./src/lib/debug/plan.ts"), import("./src/lib/debug/store.ts"),
]);
hook.deregister();
const owner = process.env.TEST_OWNER, pid = "ui_project", now = Date.now();
const project = { id: pid, slug: "ui-test", name: "离线复现", prompt: "计数", createdAt: now, updatedAt: now,
  status: "draft", spec: null };
const prompt = "点击递增后计数没有变化，请排查";
const web = { title: project.name, kind: "tool", summary: "", accent: "#4466ff", css: "button{padding:16px}",
  tsx: 'export default function App(){return <div><button onClick={()=>{}}>递增</button><output>0</output></div>}' };
const files = webFiles(web);
const run = { id: store.uid("run_"), projectId: pid, prompt: project.prompt, mode: "create",
  startedAt: now, heartbeatAt: now, credits: 0, status: "queued", phase: "queued" };
store.beginRun(run, { project, owner });
for (const stage of ["planning","scaffolding","implementing","verifying"]) store.progress(run.id, stage, stage);
store.commitVersion(run, "离线测试", { web, appName: web.title, tagline: "", accent: web.accent, collections: [], pages: [] },
  files, await buildWeb(files));
const plan = validatePlan({ goal: prompt, viewport: "desktop",
  steps: [{ action: "click", target: "递增" }, { action: "wait", ms: 500 }],
  checks: [{ id: "count", title: "计数增至 1", assert: "equals", target: "@output", expected: "1",
    required: true, role: "goal", after: 2 }] });
const { job, ticket } = enqueue({ owner, pid }, { prompt, baseVersionId: store.ownedProject(owner,pid).draftVersionId,
  requestId: "stored_plan", mode: "reproduce" }, prompt);
checkpoint(ticket, { ...job, status: "needs_review", message: "已保存复现计划，等待执行", plan, finishedAt: Date.now() });
"""


def verify(base, author, folder):
    api = base + "/api/projects/ui_project"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 940})
            ctx.add_cookies([{"name": "atoms_author", "url": base + "/", "value": author}])
            page = ctx.new_page()
            page.goto(base + "/w/ui-test", wait_until="networkidle")
            report = page.get_by_role("region", name="调试报告")
            expect(report).to_contain_text("已保存复现计划")
            before = ctx.request.get(api).json()
            assert browser.new_context().request.get(api + "/debug").status == 404
            replay = report.get_by_role("button", name="仅复现原计划")
            with page.expect_response(lambda r: r.url == api + "/debug" and r.request.method == "POST") as sent:
                replay.click()
            assert sent.value.ok, sent.value.json().get("error")
            job = sent.value.json()["debugJob"]
            expect(report).to_contain_text("已复现目标故障", timeout=55000)
            result = ctx.request.get(api + "/debug/" + job["id"]).json()["debugJob"]
            assert result["status"] == "needs_review"
            assert result["baseline"][0]["status"] == "failed"
            assert not result["attempts"] and not result.get("proposalId")
            page.reload(wait_until="networkidle")
            expect(report).to_contain_text("已复现目标故障")
            print("PASS real offline replay, original failure, owner scope and refresh", flush=True)
            replay.click()
            report.get_by_role("button", name="取消调试").click()
            expect(report).to_contain_text("已取消")
            page.reload(wait_until="networkidle")
            expect(report).to_contain_text("已取消")
            after = ctx.request.get(api).json()
            for key in ("versions", "project", "runs", "files", "balance", "proposal", "deployment"):
                assert before[key] == after[key], key
            with closing(sqlite3.connect((folder / "platform.sqlite").as_uri() + "?mode=ro", uri=True)) as db:
                assert db.execute("select count(*) from requests where model=1").fetchone()[0] == 0
            print("PASS real offline cancellation, no model calls, no draft, run or balance changes")
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prefix", choices=["", "/atoms-mini"], default="")
    prefix = parser.parse_args().prefix
    with tempfile.TemporaryDirectory(prefix="debug-ui-") as tmp, socket.socket() as port_probe:
        port_probe.bind(("127.0.0.1", 0))
        port = str(port_probe.getsockname()[1])
        port_probe.close()
        base = "http://127.0.0.1:" + port + prefix
        author = secrets.token_hex(32)
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp, NEXT_TELEMETRY_DISABLED="1",
                   NEXT_PUBLIC_ATOMS_BASE_PATH=prefix, ATOMS_DISABLE_DEBUG="0",
                   PATH=str(Path(sys.executable).parent) + os.pathsep + os.environ["PATH"])
        env = {k: v for k, v in env.items() if not k.endswith("_API_KEY")}
        digest = hashlib.sha256(("atoms_author:" + author).encode()).hexdigest()
        subprocess.run(["node", "--input-type=module"], input=SEED.encode("utf8"), check=True,
                       env={**env, "TEST_OWNER": digest})
        server = subprocess.Popen(["node", "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port], env=env)
        try:
            for _ in range(120):
                assert server.poll() is None
                try:
                    with urlopen(base + "/api/projects", timeout=2) as res:
                        if res.status == 200:
                            break
                except OSError:
                    time.sleep(.15)
            verify(base, author, Path(tmp))
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    main()
