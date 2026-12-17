import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { spawnSync } from "node:child_process";
import { pythonExecutable } from "../src/lib/qa/python.ts";

process.env.ATOMS_LLM_DISABLED = "1";
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const { requestSchema, estimate, parseResearch } = await import("../src/lib/research.ts");
hook.deregister();
for (const url of ["http://localhost", "http://127.0.0.1", "file:///tmp/demo", "http://10.0.0.1",
  "http://[::1]/", "https://user@site.example", "http://192.168.1.1", "http://169.254.169.254/",
  "http://2130706433/", "https://example.com:8000/"]) {
  assert.equal(requestSchema.safeParse({ mode: "screen", url }).success, false);
}
assert.equal(requestSchema.safeParse({ mode: "search", query: "x".repeat(601) }).success, false);
assert.equal(estimate(1000, 1000, 1), 0.0075);
assert.equal(estimate(null, 1000, 1), null);
const url = "https://example.com/";
const message = {type:"message", content:[{type:"output_text", text:"summary"}]};
const raw = {status:"completed", output:[message], tool_usage:{web_search:{num_requests:1}}};
assert.equal(parseResearch(raw).answer, "");
const search = {type:"web_search_call", status:"completed", action:{sources:[{url},{url:"javascript:void(0)"},{url}]}};
assert.deepEqual(parseResearch({...raw, output:[search,message]}).sources, [url]);
const read = {...raw, tool_usage:{web_extractor:{num_requests:1}},
  output:[{type:"web_extractor_call",status:"completed",urls:[url]},message]};
assert.equal(parseResearch(read, url).answer, "summary");
assert.equal(parseResearch(read, url+"other").answer, "");
const result = spawnSync(pythonExecutable(), ["-c", [
  "import sys,socket",
  "sys.path.insert(0,'src/lib/qa')",
  "import public_page as m",
  "from unittest.mock import patch",
  "for ip in ['127.0.0.1','169.254.169.254','10.0.0.1','192.168.1.1','224.0.0.1','100.64.0.1']:",
  " with patch.object(socket,'getaddrinfo',return_value=[(None,None,None,None,(i,0)) for i in ['1.1.1.1',ip]]):",
  "  try: m.public('https://site.example/')",
  "  except ValueError: pass",
  "  else: raise AssertionError(ip)",
].join("\n")], { windowsHide:true, encoding:"utf8" });
assert.equal(result.status, 0, result.stderr);
console.log("PASS 来源、目标网址、未调用工具、费用和公网地址校验（离线）");
