// Test-only preload for one disposable server. Emit counts and flags, never messages or headers.
import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { firstTurn } from "../src/lib/agents/contracts.ts";

assert.equal(typeof process.send, "function");
assert.equal(process.env.P06_COMPARE_METER, "1");
assert.match(path.basename(tmpdir()), /^p06-case-[\w-]+$/);
assert.equal(path.dirname(process.env.ATOMS_DATA_DIR), tmpdir());
assert.match(path.basename(process.env.ATOMS_DATA_DIR), /^atoms-p04-[\w-]+$/);
const report = row => process.send({ tag: "p06-compare", row });
const hash = value => createHash("sha256").update(value).digest("hex");
const spawn = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function(options) {
  if (options.args?.some(a => /[\\/]qa[\\/].*\.py$|chrom(?:e|ium)(?:\.exe)?$/i.test(a)))
    report({ kind: "qaLaunch" });
  return spawn.call(this, options);
};

function describe(body) {
  const messages = body.messages;
  if (messages?.length !== 2 || messages[0].role !== "system" || messages[1].role !== "user" ||
      typeof messages[0].content !== "string" || typeof messages[1].content !== "string") return;
  const text = messages[1].content;
  const parsed = firstTurn.safeParse(JSON.parse(text));
  if (!parsed.success) return;
  const { message, recent, state, capabilities, skills } = parsed.data;
  // Compare the exact two fixture inputs by digest. Reject extra context even inside legal fields.
  const original = recent.length === 1 && recent[0].role === "user" &&
    hash(JSON.stringify([message.text, recent[0].text])) === process.env.P06_INPUT_HASH;
  const aliases = message.ref === "now" && recent[0]?.ref === "m0" && state.surface === "workspace" &&
    state.view?.kind === "draft" && state.view.ref === "draft" && state.lastTask?.ref === "task" &&
    state.lastTask.base === "draft" && state.lastTask.state === "blocked";
  const catalog = capabilities.map(c => c.id).sort().join(",") === "build.location,task.result,version.summary";
  if (!original || !aliases || !catalog || state.summary || state.attachments || state.selection || skills ||
      /出现开放提示|可见内容不匹配|仅复现模式|setOpen\(|export default|data:image|(?:dbg|run|v|p)_[0-9a-f]{32}/i
        .test(text + messages[0].content)) return;
  return { fields: ["message", "recent", "state", "capabilities"], chars: text.length,
    recent: recent.length, aliases, original, capabilities: capabilities.length, controls: 0, source: 0,
    failureDetails: 0, images: 0 };
}

const fetchOriginal = globalThis.fetch;
let sent = false;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
  if (url.origin === process.env.P06_LOCAL_ORIGIN) return fetchOriginal(input, options);
  let metadata;
  try {
    const body = JSON.parse(options?.body ?? "{}");
    if (!sent && process.env.P06_COMPARE_LIVE === "1" && process.env.ATOMS_LLM_DISABLED === "0" &&
        url.protocol === "https:" && url.pathname.endsWith("/chat/completions") &&
        options.method === "POST" && body.model === "qwen-plus") metadata = describe(body);
  } catch { /* Unsupported requests must never leave the process. */ }
  if (!metadata) {
    report({ kind: "denied" });
    throw Error("对照只允许单次、限定输入的意图模型请求");
  }
  sent = true;
  report({ kind: "start", model: "qwen-plus", input: metadata });
  const start = performance.now();
  let status = null, usage;
  try {
    const response = await fetchOriginal(input, { ...options, redirect: "error" });
    status = response.status;
    usage = (await response.clone().json().catch(() => null))?.usage;
    return response;
  } finally {
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
    report({ kind: "end", status, durationMs: Math.round(performance.now() - start),
      inputTokens: count(usage?.prompt_tokens), outputTokens: count(usage?.completion_tokens) });
  }
};
