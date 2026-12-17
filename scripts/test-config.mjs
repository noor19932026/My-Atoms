// Pure configuration and request construction checks. No provider requests or model responses.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chatText, llmModel, llmStatus } from "../src/lib/llm.ts";

const example = parseEnv(readFileSync(new URL("../.env.example", import.meta.url), "utf8"));
const names = Object.keys(example).filter(k => k.endsWith("_API_KEY")).map(k => k.slice(0, -8));
assert.ok(names.includes(example.LLM_PROVIDER));
assert.ok(names.includes("LLM"));
assert.ok(names.every(prefix => !example[prefix + "_API_KEY"]));
assert.equal(Object.keys(example).some(name => name.includes("SSH")), false);
const key = randomUUID();
const blocked = new Error("Configuration check only");
let request;
globalThis.fetch = async (url, init) => {
  request = { url, ...init, body: JSON.parse(init.body) };
  throw blocked;
};

async function verifyFailure(env) {
  process.env = env;
  request = undefined;
  const result = llmStatus();
  assert.equal(result.enabled, false);
  assert.ok(!JSON.stringify(result).includes(key));
  await assert.rejects(chatText({ system: "", user: "" }), e => !e.message.includes(key));
  assert.equal(request, undefined);
}

await verifyFailure(example);
for (const prefix of names.filter(n => n !== "LLM")) {
  process.env = { ...example, LLM_PROVIDER: prefix.toLowerCase(), [prefix + "_API_KEY"]: key, LLM_API_KEY: randomUUID() };
  assert.equal(llmModel(), example[prefix + "_MODEL"]);
  assert.ok(!JSON.stringify(llmStatus()).includes(key));
  await assert.rejects(chatText({ system: "", user: "" }), blocked);
  assert.ok(request.headers.authorization === "Bearer " + key);
  assert.equal(request.url, example[prefix + "_BASE_URL"] + "/chat/completions");
  assert.equal(request.body.model, llmModel());
  assert.equal(request.body.enable_thinking, prefix === "DASHSCOPE" ? false : undefined);
  assert.equal(request.redirect, "error");
}
console.log("PASS 配置模板不含真实密钥，服务名、模型、地址与密钥按组读取");

process.env = { ...example, DASHSCOPE_API_KEY: key, LLM_WEB_GENERATE_ENABLE_THINKING: "1",
  LLM_VISION_PROVIDER: "DASHSCOPE", LLM_VISION_MODEL: "qwen3.8-flash" };
for (const stage of ["WEB_GENERATE", "WEB_EDIT", "VISION"]) {
  const images = stage === "VISION" ? ["data:image/png;base64,iVBORw0KGgo="] : undefined;
  await assert.rejects(chatText({ system: "", user: "", stage, images }, true), blocked);
  assert.equal(request.body.enable_thinking, stage === "WEB_GENERATE");
  assert.equal(request.body.response_format.type, "json_object");
}
process.env.DASHSCOPE_MODEL = "qwen-plus";
await assert.rejects(chatText({ system: "", user: "" }), blocked);
assert.equal(request.body.enable_thinking, undefined);

const custom = { ...example, LLM_PROVIDER: "CUSTOM", LLM_BASE_URL: "http://127.0.0.1:8111/v1/",
  LLM_MODEL: "test/model-v2", LLM_API_KEY: key, LLM_TEMPERATURE: "0", LLM_MAX_TOKENS: "901",
  LLM_WEB_GENERATE_MAX_TOKENS: "2097", LLM_WEB_GENERATE_TIMEOUT_MS: "50000" };
process.env = custom;
await assert.rejects(chatText({ system: "", user: "", stage: "WEB_GENERATE" }), blocked);
assert.equal(request.body.temperature, 0);
assert.equal(request.body.max_tokens, 2097);
assert.equal(request.url, "http://127.0.0.1:8111/v1/chat/completions");
assert.ok(request.headers.authorization === "Bearer " + key);
assert.ok(!JSON.stringify(request.body).includes(key));
process.env = { ...custom, LLM_WEB_GENERATE_MAX_TOKENS: "" };
await assert.rejects(chatText({ system: "", user: "", stage: "WEB_GENERATE" }), blocked);
assert.equal(request.body.max_tokens, 901);
process.env = { ...custom, LLM_PROVIDER: "team", TEAM_MODEL: "team-model", TEAM_BASE_URL: "https://team.invalid/v1", TEAM_API_KEY: key };
assert.equal(llmModel(), "team-model");
console.log("PASS 自定义与新增配置组、全局及阶段参数，配置检查未发出网络请求");

for (const overrides of [
  { LLM_ENABLE_THINKING: "yes" }, { LLM_REPAIR_ENABLE_THINKING: "2" },
  { LLM_PROVIDER: "absent" }, { LLM_PROVIDER: "NEXT_PUBLIC_TEST" },
  { LLM_PROVIDER: "NEXT_PUBLIC", NEXT_PUBLIC_MODEL: "invalid", NEXT_PUBLIC_BASE_URL: custom.LLM_BASE_URL, NEXT_PUBLIC_API_KEY: key },
  { LLM_API_KEY: "", [example.LLM_PROVIDER + "_API_KEY"]: key },
  { LLM_MODEL: "" }, { LLM_BASE_URL: "" }, { LLM_BASE_URL: "https://user:secret@example.invalid/" },
  { LLM_BASE_URL: "https://example.invalid/v1/chat/completions" }, { LLM_BASE_URL: "http://example.invalid" },
  { ATOMS_LLM_DISABLED: "1" }, { ATOMS_LLM_DISABLED: "yes" },
  { LLM_TEMPERATURE: "3" }, { LLM_PLAN_TIMEOUT_MS: "-5" }, { LLM_MAX_TOKENS: "1.5" },
]) await verifyFailure({ ...custom, ...overrides });
console.log("PASS 缺少配置、跨组误配、不安全地址、非法参数及关闭模型时拒绝请求");
