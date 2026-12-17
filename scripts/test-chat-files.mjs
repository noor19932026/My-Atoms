import assert from "node:assert/strict";
import sharp from "sharp";
import { isolated } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
const { llm } = await isolated();
const { registerHooks } = await import("node:module");
const hook = registerHooks({ resolve(name, ctx, next) {
  return next(name === "../llm" ? "../llm.ts" : name, ctx);
} });
const { attached, readChatBody } = await import("../src/lib/chat/attachments.ts");
hook.deregister();
const reject = async raw => assert.equal((await attached(raw, () => assert.fail("未拦截非法附件"))).status, 400);
const basic = { consent: true, images: [] };
for (const raw of [{}, basic, { ...basic, consent: false, document: "test" },
  { ...basic, images: Array(4).fill("x") }, { ...basic, document: ["a","b"] },
  { ...basic, document: "a\u0000b" }, { ...basic, document: "x".repeat(8001) },
  { ...basic, document: "🍃".repeat(7000) }]) await reject(raw);
const large = new Request("http://localhost/", { method:"POST", body:"x".repeat(5 * 1024 * 1024 + 1) });
assert.equal((await readChatBody(large)).status, 413);
const pic = "data:image/jpeg;base64," + (await sharp({ create: { width: 32, height: 32,
  channels: 3, background: "white" } }).jpeg().toBuffer()).toString("base64");
await reject({ ...basic, images: [pic] });
Object.assign(process.env, { ATOMS_LLM_DISABLED: "0", LLM_PROVIDER: "CUSTOM", LLM_MODEL: "local",
  LLM_BASE_URL: "http://127.0.0.1:1", LLM_API_KEY: crypto.randomUUID(),
  LLM_VISION_PROVIDER: "CUSTOM", LLM_VISION_MODEL: "local" });
for (const image of ["https://invalid.test", "data:image/jpeg;base64,Zm9v", pic + "!"])
  await reject({ ...basic, images: [image] });
const blocked = new Error("request construction only");
const bodies = [];
global.fetch = async (_, init) => { bodies.push(JSON.parse(init.body).messages[1].content); throw blocked; };
const call = (stage, user) => assert.rejects(llm.chatText({ user, system: "", stage }), blocked);
await Promise.all([attached({ ...basic, images: [pic, pic, pic], document: "doc-one" }, async () => {
  await call("WEB_GENERATE", "one");
  await call("ACCEPTANCE", "no files");
  return new Response();
}), call("QUESTION", "other project")]);
assert.ok(bodies.includes("other project") && bodies.includes("no files"));
const parts = bodies.find(Array.isArray);
assert.equal(parts.length, 4);
assert.equal(JSON.parse(parts[0].text).referenceDocument, "doc-one");
assert.equal(llm.hasChatFiles(), false);
console.log("PASS 附件数量、内容、体积、视觉开关、请求隔离和验收隔离，无网络请求");
