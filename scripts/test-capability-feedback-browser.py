"""Render the actual chat feedback controls offline. No model or project service."""
import os
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


entry = """
import { createRoot } from "react-dom/client";
import { Reply, Issue, messageIssue, RejectedMessage } from "./src/components/chat/Feedback";
import { capabilityReply } from "./src/lib/chat/capabilities";
import { offlineHint } from "./src/lib/web/intent";
import "./src/app/globals.css";
import "./src/app/workspace.css";
import "./src/app/web-ui.css";

const root = createRoot(document.querySelector("main"));
const cases = [
  "是否可以加入音乐效果。背景音乐和碰撞声音内容",
  "请给游戏加入背景音乐和碰撞声音",
];
const failures = [
  messageIssue(new RejectedMessage(503, offlineHint), false, true),
  messageIssue(new RejectedMessage(422, "生成结果未通过校验。"), false, true),
  messageIssue(new TypeError(), false, true),
  messageIssue(new Error(), true, true),
];
window.renderCase = index => {
  const reply = capabilityReply(cases[index % 2], "game");
  root.render(<div className="ws">
    <section className="panel ws-left" style={{width:"min(100%,420px)",height:"100%"}}>
      <div className="panel-body"><div className="chat">
        <div className="msg">
          <Reply line={{role:"ai", text:reply.text, exchangeKind:reply.kind}}/>
        </div>
        <Issue issue={failures[index]} busy={false} sync={() => renderCase(0)} dismiss={() => root.render(null)}/>
      </div></div>
    </section>
  </div>);
};
renderCase(0);
"""
build = """
require("esbuild").buildSync({stdin:{contents:process.argv[1],loader:"tsx",resolveDir:process.cwd()},
  outfile:process.argv[2],bundle:true,jsx:"automatic",minify:true});
"""
with tempfile.TemporaryDirectory(prefix="atoms-capability-feedback-") as tmp, sync_playwright() as pw:
    bundle = Path(tmp) / "controls.js"
    env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
    subprocess.run(["node", "-e", build, entry, str(bundle)], env=env, check=True)
    browser = pw.chromium.launch()
    try:
        for width in (1440, 390, 320):
            page = browser.new_page(viewport={"width": width, "height": 820})
            errors, requests = [], []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda r: requests.append(r.url))
            page.set_content('<meta charset="utf-8"><main></main>')
            page.add_style_tag(path=bundle.with_suffix(".css"))
            page.add_script_tag(path=bundle)
            alert = page.get_by_role("alert")
            expect(page.locator('[data-feedback="answer"]')).to_contain_text("未修改草稿")
            expect(alert).to_contain_text("模型请求未完成")
            for i, text in enumerate(["模型请求未完成", "修改未通过校验", "暂时无法确认处理结果", "工作台尚未同步"]):
                page.evaluate("i => renderCase(i)", i)
                expect(alert).to_contain_text(text)
                if i < 2:
                    expect(alert).to_contain_text("本次请求未修改草稿")
                else:
                    expect(alert).not_to_contain_text("未修改草稿")
                    expect(alert.get_by_role("button", name="重新同步")).to_be_visible()
                if i == 1:
                    reply = page.locator('[data-feedback="unsupported"]')
                    for term in ["碰撞", "本地音轨", "刷新", "分享", "本次未执行修改"]:
                        expect(reply).to_contain_text(term)
                assert page.evaluate("""[document.documentElement,...document.querySelectorAll(
                    '.panel-body,.msg,[data-feedback],.request-error')].every(e => e.scrollWidth <= e.clientWidth + 1)""")
            alert.get_by_role("button", name="重新同步").click()
            expect(alert).to_contain_text("模型请求未完成")
            alert.get_by_role("button", name="关闭错误提示").click()
            expect(alert).to_have_count(0)
            assert not requests and not errors, (requests, errors)
            page.close()
            print("PASS offline feedback", width, "consultation / partial / validation / model / connection")
    finally:
        browser.close()
