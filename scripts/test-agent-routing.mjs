// 纯离线路由与请求构造测试。只用临时变量、模板和随机值，不读取 .env，不提供模型响应。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { chatJson, llmModel, llmStatus, modelRoles, visionStatus } from "../src/lib/llm.ts";

const example = parseEnv(readFileSync(new URL("../.env.example", import.meta.url), "utf8"));
const cwd = mkdtempSync(join(tmpdir(), "atoms-role-config-"));
const main = randomUUID(), specialist = randomUUID();
const base = { ...example, LLM_PROVIDER: "PRIMARY", PRIMARY_MODEL: "primary-model",
  PRIMARY_API_KEY: main, PRIMARY_BASE_URL: "https://primary.invalid/v1",
  TEAM_MODEL: "team-model", TEAM_API_KEY: specialist, TEAM_BASE_URL: "https://team.invalid/api" };
const request = { system: "仅输出 JSON", user: "核对页面" };
const capture = new Error("offline request inspection");
let sent;
globalThis.fetch = async (url, options) => {
  sent = { url, headers: options.headers, body: JSON.parse(options.body) };
  throw capture;
};
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const visual = { stage: "VISION", images: [png] };
async function inspect(env, args) {
  process.env = env;
  sent = undefined;
  await assert.rejects(chatJson({ ...request, ...args }), e => e === capture);
  assert.ok(sent);
  assert.equal(sent.body.model, llmModel(args.stage));
  assert.equal(sent.body.response_format.type, "json_object");
  assert.ok(!JSON.stringify(sent.body).includes(main) && !JSON.stringify(sent.body).includes(specialist));
  return sent;
}
async function denied(env, args) {
  process.env = env;
  sent = undefined;
  await assert.rejects(chatJson({ ...request, ...args }), e =>
    e !== capture && !e.message.includes(main) && !e.message.includes(specialist) && !e.message.includes(png));
  assert.equal(sent, undefined);
}
for (const role of modelRoles) {
  assert.equal(example["LLM_" + role + "_PROVIDER"], "");
  assert.equal(example["LLM_" + role + "_MODEL"], "");
}
const aliases = { INTENT: ["INTENT", "TASK"], PLAN: ["PLAN", "ITERATION"],
  DEVELOPMENT: ["WEB_GENERATE", "WEB_EDIT", "REPAIR", "DEVELOPMENT"],
  DIAGNOSTICS: ["QUESTION", "DIAGNOSTICS", "DIAGNOSIS"], ACCEPTANCE: ["ACCEPTANCE"] };
for (const [role, stages] of Object.entries(aliases)) {
  const routed = { ...base, ["LLM_" + role + "_PROVIDER"]: "team" };
  for (const stage of stages) {
    const first = await inspect(base, { stage });
    assert.equal(first.body.model, base.PRIMARY_MODEL);
    const current = await inspect(routed, { stage });
    assert.equal(current.url, "https://team.invalid/api/chat/completions");
    assert.equal(current.body.model, base.TEAM_MODEL);
    if (stage === "DEVELOPMENT" || stage === "QUESTION") assert.equal(current.body.max_tokens, Number(base.LLM_MAX_TOKENS));
    assert.equal(current.body.messages[1].content, request.user);
    assert.ok(current.headers.authorization === "Bearer " + specialist);
    assert.equal(llmModel(), base.PRIMARY_MODEL);
    await denied(routed, { stage, images: [png] });
    await denied({ ...routed, TEAM_API_KEY: "" }, { stage });
    await denied({ ...routed, TEAM_BASE_URL: "" }, { stage });
  }
}
const tester = await inspect({ ...base, LLM_ACCEPTANCE_MODEL: "checker" }, { stage: "ACCEPTANCE" });
assert.equal(tester.body.model, "checker");
assert.equal(tester.body.max_tokens, Number(base.LLM_ACCEPTANCE_MAX_TOKENS));
assert.ok(tester.headers.authorization === "Bearer " + main);
for (const stage of ["DIAGNOSIS", "ACCEPTANCE"]) {
  const old = await inspect({ ...base, ["LLM_" + stage + "_MAX_TOKENS"]: "", LLM_PLAN_MAX_TOKENS: "2467" }, { stage });
  assert.equal(old.body.max_tokens, 2467);
}
console.log("PASS 文本角色按阶段选组，同组模型覆盖、跨组凭据隔离与独立测试参数");

const enabled = { ...base, LLM_VISION_PROVIDER: "PRIMARY", LLM_VISION_MODEL: "visual" };
for (const bad of [base, { ...enabled, LLM_VISION_PROVIDER: "" }, { ...enabled, LLM_VISION_MODEL: "" },
  { ...enabled, LLM_VISION_PROVIDER: "NEXT_PUBLIC_TEAM" }, { ...enabled, LLM_VISION_PROVIDER: "missing" },
  { ...enabled, ATOMS_LLM_DISABLED: "1" }]) {
  await denied(bad, visual);
  assert.equal(visionStatus().enabled, false);
}
for (const images of [undefined, [], ["https://example.invalid/img"], ["file:///screen"],
  ["data:image/svg+xml;base64,AA=="], ["data:image/png;base64,AAAA"], [png, "invalid"],
  Array(5).fill(png), [png + "a".repeat(8 * 1024 * 1024)]]) await denied(enabled, { stage: "VISION", images });
await denied(enabled, { images: [png] });
await denied(enabled, { stage: "UNREGISTERED" });
const image = await inspect(enabled, visual);
assert.deepEqual(visionStatus(), { enabled: true, provider: "PRIMARY", model: "visual" });
assert.ok(image.headers.authorization === "Bearer " + main);
assert.equal(image.body.max_tokens, Number(base.LLM_VISION_MAX_TOKENS));
assert.deepEqual(image.body.messages[1].content, [
  { type: "text", text: request.user }, { type: "image_url", image_url: { url: png } },
]);
const other = await inspect({ ...enabled, LLM_VISION_PROVIDER: "TEAM" }, visual);
assert.ok(other.headers.authorization === "Bearer " + specialist);
assert.equal(other.url, "https://team.invalid/api/chat/completions");
console.log("PASS 视觉角色显式授权、同组与跨组路由、内嵌截图结构、拒绝外链和错误附件");

for (const env of [base, enabled, { ...enabled, LLM_ACCEPTANCE_PROVIDER: "TEAM", TEAM_API_KEY: "" }]) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./config.mjs", import.meta.url)), "check"],
    { cwd, env, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, env.TEAM_API_KEY ? 0 : 1);
  const log = result.stdout + result.stderr;
  assert.ok(!log.includes(main) && !log.includes(specialist));
  assert.match(log, env === base ? /视觉识别已关闭/ : env === enabled ? /VISION PRIMARY visual/ : /ACCEPTANCE.*TEAM_API_KEY/);
}
console.log("PASS 独立临时目录中的 CLI 配置检查，不加载项目密钥、不输出凭据");
