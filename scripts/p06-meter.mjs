// Test preload for one disposable localhost server. Never log request/response content.
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";

assert.equal(process.env.P06_METER, "1");
assert.equal(path.dirname(process.env.ATOMS_DATA_DIR), tmpdir());
assert.match(path.basename(process.env.ATOMS_DATA_DIR), /^atoms-p04-[\w-]+$/);
assert.equal(typeof process.send, "function");
const send = data => process.send({ kind: "p06-meter", ...data });
const original = globalThis.fetch;
let used = false;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input, options);
  const body = JSON.parse(options?.body ?? "{}");
  const payload = JSON.parse(body.messages?.[1]?.content ?? "{}");
  // Limit this test to the existing iterationIntent payload, even if misrouted.
  if (used || url.protocol !== "https:" || !url.pathname.endsWith("/chat/completions") ||
      body.model !== "qwen-plus" || !Array.isArray(payload.issues) || !Array.isArray(payload.controls)) {
    send({ phase: "denied" });
    throw Error("S0 只允许一次现有意图请求");
  }
  used = true;
  send({ phase: "start", model: "qwen-plus", chars: body.messages[1].content.length,
    controls: payload.controls.length, issues: payload.issues.length,
    recent: payload.recent?.length, hasSource: "tsx" in payload || "css" in payload });
  const start = performance.now();
  let status = null;
  let usage;
  try {
    const response = await original(input, options);
    status = response.status;
    usage = (await response.clone().json().catch(() => null))?.usage;
    return response;
  } finally {
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
    send({ phase: "end", status, durationMs: Math.round(performance.now() - start),
      inputTokens: count(usage?.prompt_tokens), outputTokens: count(usage?.completion_tokens) });
  }
};
