import { confirmProposal, BASE, client, runtimeToken } from "./client.mjs";

const fetch = client();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  " + extra : ""}`);
  if (!cond) process.exitCode = 1;
};

const prompt = "做一个健身房预约系统，包含课程预约和会员管理";

const createRes = await fetch(`${BASE}/api/projects`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ prompt }),
});
const created = await createRes.json();
ok("创建项目", createRes.ok && !!created.project?.slug, created.project?.slug ?? JSON.stringify(created));

const { project, run } = created;

// 等待生成完成
let final = null;
for (let i = 0; i < 90; i++) {
  await sleep(500);
  const r = await fetch(`${BASE}/api/runs/${run.id}`);
  const d = await r.json();
  if (["ready", "failed", "cancelled"].includes(d.run.status)) {
    final = d.run;
    break;
  }
}
ok("生成完成", final?.status === "ready", `status=${final?.status} error=${final?.error ?? ""}`);

const detail = await (await fetch(`${BASE}/api/projects/${project.id}`)).json();
const fileCount = Object.keys(detail.files || {}).length;
ok("产出文件", fileCount >= 8, `${fileCount} files`);
ok("生成版本快照", (detail.versions || []).length >= 1, `${detail.versions?.length} versions`);
ok("Spec 落库", !!detail.project?.spec?.collections?.length, `${detail.project?.spec?.collections?.length} collections`);

// 事件流
const evRes = await fetch(`${BASE}/api/runs/${run.id}/stream`);
const evText = await evRes.text();
const types = [...evText.matchAll(/"type":"([a-z.]+)"/g)].map((m) => m[1]);
ok("SSE 事件完整", types.includes("spec.ready") && types.includes("build.passed") && types.includes("preview.ready"), types.join(","));
ok("SSE 可结束", evRes.ok && evText.includes("run.done"));

// 预览
const pv = await fetch(`${BASE}/api/preview/${project.id}`);
const pvText = await pv.text();
ok("预览可渲染", pv.ok && pvText.includes('id="root"') && pvText.includes("__ATOMS__"), `${pvText.length} bytes`);

// 运行时数据 API
const token = await runtimeToken(await fetch(`${BASE}/api/preview/${project.id}`));
const col = detail.project.spec.collections[0];
const post = await fetch(`${BASE}/api/runtime/${project.id}/${col.name}`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-app-token": token },
  body: JSON.stringify(
    Object.fromEntries(
      col.fields.map((f) => [
        f.name,
        f.type === "date" ? "2026-12-13" : f.type === "number" ? 1 : f.type === "boolean" ? true : f.options?.[0] ?? "测试值",
      ]),
    ),
  ),
});
const postJson = await post.json();
ok("写入数据", post.ok && !!postJson.data?.id);

const list = await (await fetch(`${BASE}/api/runtime/${project.id}/${col.name}`, {
  headers: { "x-app-token": token },
})).json();
ok("读取数据（持久化）", Array.isArray(list.data) && list.data.length === 1);

// 越权
const bad = await fetch(`${BASE}/api/runtime/${project.id}/${col.name}`, {
  headers: { "x-app-token": "forged.token" },
});
ok("拒绝伪造 token", bad.status === 401);

// 发布
const pub = await fetch(`${BASE}/api/projects/${project.id}/publish`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ versionId: detail.project.draftVersionId, expectedDeploymentId: null }),
});
const pubJson = await pub.json();
ok("发布", pub.ok && !!pubJson.url, pubJson.url);

const published = await fetch(`${BASE}${pubJson.url}`);
const pubText = await published.text();
ok("发布页可访问", published.ok && pubText.includes("__ATOMS__"), `${pubText.length} bytes`);

// 迭代
const iterRes = await fetch(`${BASE}/api/projects/${project.id}/runs`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ prompt: "给预约记录加一个来源字段" }),
});
const iter = await confirmProposal(fetch, project.id, await iterRes.json());
ok("发起迭代", iterRes.ok && !!iter.run?.id);

let iterDone = null;
for (let i = 0; i < 90; i++) {
  await sleep(500);
  const d = await (await fetch(`${BASE}/api/runs/${iter.run.id}`)).json();
  if (["ready", "failed", "cancelled"].includes(d.run.status)) {
    iterDone = d.run;
    break;
  }
}
ok("迭代完成", iterDone?.status === "ready", `status=${iterDone?.status}`);

const after = await (await fetch(`${BASE}/api/projects/${project.id}`)).json();
const vCount = (after.versions || []).length;
ok("迭代后新增版本", vCount >= 2, `${vCount} versions`);
const addedField = after.project.spec.collections
  .flatMap((c) => c.fields)
  .some((f) => f.label.includes("来源") || f.name.toLowerCase().includes("source"));
ok("迭代生效（新字段）", addedField);

// 回滚
const restore = await fetch(`${BASE}/api/projects/${project.id}/restore`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ versionId: after.versions[after.versions.length - 1].id }),
});
ok("发起回滚", restore.ok);
const restoreId = (await restore.json()).run.id;
for (let i = 0; i < 60; i++) {
  const { run } = await (await fetch(`${BASE}/api/runs/${restoreId}`)).json();
  if (["ready", "failed", "cancelled"].includes(run.status)) break;
  await sleep(250);
}
const restored = await (await fetch(`${BASE}/api/projects/${project.id}`)).json();
ok("回滚完成", restored.runs.at(-1).status === "ready");
ok("恢复初始 Spec", JSON.stringify(restored.project.spec) === JSON.stringify(detail.project.spec));
ok("恢复初始文件", JSON.stringify(restored.files) === JSON.stringify(detail.files));
ok("线上绑定不变", restored.project.deploymentId === pubJson.deploymentId);

console.log("\n项目：", `${BASE}/w/${project.slug}`);
