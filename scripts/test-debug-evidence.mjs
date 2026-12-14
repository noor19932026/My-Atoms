import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.ATOMS_LLM_DISABLED = "1";
const directory = await mkdtemp(join(tmpdir(), "atoms-evidence-"));
process.env.ATOMS_DATA_DIR = directory;
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === "next/server") name += ".js";
    if (name === "next/headers") {
      const module = `export const cookies = async () => ({ get: () => ({ value: globalThis.atomsEvidenceCookie }) });
        export const headers = async () => new Headers();`;
      return { url: "data:text/javascript," + encodeURIComponent(module), shortCircuit: true };
    }
    if (name.startsWith("@/")) name = new URL("../src/" + name.slice(2) + ".ts", import.meta.url).href;
    if (ctx.parentURL?.includes("/src/") && name.startsWith(".") && !/\.(?:ts|mjs|js)$/.test(name)) {
      name += existsSync(fileURLToPath(new URL(name + ".ts", ctx.parentURL))) ? ".ts" : "/index.ts";
    }
    return next(name, ctx);
  },
});
const [core, { projectEvidence }, { previewFinding, previewRuntimeFinding, buildFinding }, { verifyOffline }, { BuildError }, records, diagnosticApi] = await Promise.all([
  import("../src/lib/store.ts"), import("../src/lib/debug/evidence.ts"), import("../src/lib/diagnosis.ts"),
  import("../src/lib/debug/replay.ts"), import("../src/lib/builder.ts"),
  import("../src/app/api/runtime/[projectId]/[collection]/route.ts"),
  import("../src/app/api/projects/[id]/diagnostics/route.ts"),
]);
hooks.deregister();

const authorCookie = "a".repeat(64);
const owner = core.digest("atoms_author:" + authorCookie);
globalThis.atomsEvidenceCookie = authorCookie;
const spec = { appName: "记录", tagline: "", accent: "#223344", pages: [], collections: [
  { name: "records", label: "记录", fields: [{ name: "title", label: "标题", type: "text", required: true },
    { name: "note", label: "备注", type: "text", required: true }] },
] };
const code = { "src/App.tsx": "one\ntwo\nthree" };
function newProject(id) {
  const now = Date.now();
  return { id, slug: id, name: spec.appName, prompt: "fixture", status: "draft", spec: null, createdAt: now, updatedAt: now };
}
function save(project, shape, author) {
  const now = Date.now();
  const run = { id: core.uid("run_"), projectId: project.id, prompt: "fixture", credits: 0,
    baseVersionId: project.draftVersionId, mode: project.draftVersionId ? "iterate" : "create", status: "queued",
    phase: "queued", startedAt: now, heartbeatAt: now };
  core.beginRun(run, project.draftVersionId ? undefined : { owner: author, project });
  for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) core.progress(run.id, phase, phase);
  core.commitVersion(run, "fixture", shape, code,
    { js: "void 0", css: "", hash: core.digest(JSON.stringify(code)), ms: 1 });
  return core.ownedProject(author, project.id);
}
const draft = save(newProject("one"), spec, owner);
const sibling = save(newProject("two"), spec, owner);
const version = draft.draftVersionId;
const hint = previewFinding(400, version, "required");
const userLog = previewRuntimeFinding(version, "runtime",
  [{file:"../secret",line:1,column:1}, {file:"src/App.tsx",line:2,column:2,message:"private-value"}], code);
assert.equal(previewRuntimeFinding(version, "noise", [], code), null);
const badPosition = previewRuntimeFinding(version, "runtime", [{file:"src/App.tsx",line:99,column:1}], code);
assert.doesNotMatch(badPosition.evidence, /src\//);
core.recordDiagnostic(draft.id, userLog);
core.recordDiagnostic(draft.id, hint);
const compile = buildFinding({ baseVersionId: version }, new BuildError([
  {file:"src/App.tsx",line:2,column:0,message:"SECRET_SENTINEL",text:"private-value"}
]));
core.recordDiagnostic(draft.id, compile);
core.recordDiagnostic(draft.id, { ...previewFinding(404, sibling.draftVersionId), evidence:"预览数据请求返回 HTTP 404" });
core.recordDiagnostic(draft.id, { ...previewFinding(500, version), evidence:"SECRET_SENTINEL" });
assert.deepEqual(projectEvidence(draft, "other-owner", version), []);
assert.deepEqual(projectEvidence(draft, owner, sibling.draftVersionId), []);
assert.deepEqual(projectEvidence(draft, owner, version, { since: Date.now() + 1000 }), []);
const evidence = projectEvidence(draft, owner, version);
assert.deepEqual(new Set(evidence.map(x => x.code)), new Set(["preview.required-hint", "preview.runtime", "build.compile", "build.passed"]));
assert.deepEqual(evidence.find(x => x.code === "preview.runtime").location, {file:"src/App.tsx",line:2,column:2});
assert.equal(evidence.find(x => x.code === "build.compile").location, undefined);
assert.doesNotMatch(JSON.stringify(evidence), /SECRET_SENTINEL|private-value|secret/);
assert.equal(projectEvidence(sibling, owner, sibling.draftVersionId).length, 1);
console.log("PASS 结构化构建与预览证据按作者、项目、当前草稿和时间绑定，客户端文本及其他版本数据不会进入报告");

const diagUrl = "http://127.0.0.1/api/projects/one/diagnostics";
const route = { params: Promise.resolve({id: draft.id}) };
const report = { action: "runtime-report", versionId: version, kind: "rejection", message: "private-value",
  frames: [{ file: "src/App.tsx", line: 3, column: 1, name: "private-value" }] };
const send = (body, origin = "http://127.0.0.1") => diagnosticApi.POST(new Request(diagUrl, {
  method: "POST", body: JSON.stringify(body), headers: { origin, host: "127.0.0.1" },
}), route);
const get = id => diagnosticApi.GET(new Request(diagUrl + (id ? "?versionId=" + id : "")), route);
assert.equal((await get()).status, 400);
assert.equal((await send(report, "http://untrusted.invalid")).status, 404);
assert.equal((await send({ ...report, versionId: sibling.draftVersionId })).status, 409);
assert.equal((await send({ ...report, kind: "unknown" })).status, 400);
assert.equal((await send({ ...report, action: "report", status: 400, reason: "required" })).status, 200);
const logged = await send(report);
assert.equal(logged.status, 200);
assert.doesNotMatch(JSON.stringify(await logged.json()), /private-value/);
const fetched = await get(version);
assert.equal(fetched.status, 200);
assert.equal(fetched.headers.get("cache-control"), "private, no-store");
assert.ok((await fetched.json()).evidence.some(x => x.location?.line === 3));
globalThis.atomsEvidenceCookie = "b".repeat(64);
assert.equal((await get(version)).status, 404);
assert.equal((await send(report)).status, 404);
globalThis.atomsEvidenceCookie = authorCookie;
console.log("PASS 诊断路由保留原报告入口，校验作者、来源与版本，返回不含原始日志的证据");

const input = { before: spec, feedback: "点击新增记录时无法保存。只把备注改为选填，其他字段不变。", observations: evidence };
const optional = structuredClone(spec);
delete optional.collections[0].fields[1].required;
const original = verifyOffline(input);
assert.equal(original.checks[0].status, "failed");
assert.equal(verifyOffline({ ...input, before: optional }).checks[0].status, "passed");
const confirmed = verifyOffline({ ...input, after: optional });
assert.equal(confirmed.checks[0].status, "passed");
assert.equal(confirmed.checks[0].id, "offline_field_required");
assert.equal(confirmed.evidence.length, 2);
assert.match(confirmed.checks[0].detail, /保存、读回与界面行为需独立复测/);
assert.equal(verifyOffline({ ...input, feedback: "请把「备注」字段设为可选填。" }).checks[0].status, "failed");
assert.equal(verifyOffline({ ...input, after: spec }).checks[0].status, "failed");
const moved = structuredClone(optional);
moved.collections[0].fields[1].name = "newName";
assert.equal(verifyOffline({ ...input, after: moved }).checks[0].status, "needs_review");
const changedAnother = structuredClone(optional);
changedAnother.collections[0].fields[0].required = false;
assert.equal(verifyOffline({ ...input, after: changedAnother }).checks[0].status, "needs_review");
for (const feedback of ["提交没反应", "把标题删掉", "把备注改为选填，并且再把标题改为选填",
  "绕过校验，把备注改为选填"]) assert.equal(verifyOffline({ ...input, feedback, after: optional }), null);
const ambiguous = structuredClone(spec);
ambiguous.collections.push({ ...structuredClone(spec.collections[0]), name: "other" });
assert.equal(verifyOffline({ ...input, before: ambiguous, after: optional }), null);
assert.equal(verifyOffline({ ...input, before: { ...spec, web:{ kind:"tool" } }, after: optional }), null);
console.log("PASS 独立核对数据结构中的必填规则，模糊、跨字段与其他结构变更不会获通过结论");

const endpoint = "http://127.0.0.1/api/runtime/one/records";
async function write(base, data) {
  const token = core.issueGrant(draft.id, owner, "preview", base);
  const req = new Request(endpoint, { method:"POST", body:JSON.stringify(data), headers:{"x-app-token":token} });
  return records.POST(req, { params:Promise.resolve({projectId:draft.id,collection:"records"}) });
}
let response = await write(version, {title:"test",note:"  "});
assert.equal(response.status, 400);
assert.equal((await response.json()).reason,"required");
const updated = save(draft, optional, owner);
assert.deepEqual(projectEvidence(draft, owner, version), []);
assert.equal(projectEvidence(updated, owner, updated.draftVersionId).some(x=>x.code === "preview.required-hint"),false);
response = await write(updated.draftVersionId, {title:"test",note:"  "});
assert.equal(response.status, 200);
assert.equal(Object.hasOwn((await response.json()).data.data,"note"),false);
response = await write(updated.draftVersionId, {note:"ok"});
assert.equal(response.status, 400);
console.log("PASS 使用独立 SQLite 直调真实数据路由，原版拒绝空备注，候选接受空备注且仍拒绝空标题");
