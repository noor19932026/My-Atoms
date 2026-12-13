// 验证「AI 对话修改」是否真的生效
import { confirmProposal, BASE, client } from "./client.mjs";
const fetch = client();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRun(id, max = 60) {
  for (let i = 0; i < max; i++) {
    await sleep(700);
    const d = await (await fetch(`${BASE}/api/runs/${id}`)).json();
    if (["ready", "failed", "cancelled"].includes(d.run.status)) return d.run;
  }
  return null;
}

const shown = (s) => s.collections.map((c) => `${c.label}[${c.fields.map((f) => f.label).join(",")}]`).join("  |  ");

// 1) 首次生成（走 LLM 规划）
const created = await (
  await fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "做一个宠物寄养门店的管理系统，要能登记宠物、主人和寄养订单" }),
  })
).json();
let run = await waitRun(created.run.id);
const p1 = await (await fetch(`${BASE}/api/projects/${created.project.id}`)).json();
console.log("【1】首次生成:", run?.status);
console.log("    应用名:", p1.project.spec.appName, "|", p1.project.spec.tagline);
console.log("    结构:", shown(p1.project.spec));

// 2) 自然语言修改：删除 + 新增 + 换色
const iter = await confirmProposal(fetch, created.project.id, await (
  await fetch(`${BASE}/api/projects/${created.project.id}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "把主人手机号那个字段删掉，再给寄养订单加一个「护理备注」字段，主色换成绿色",
    }),
  })
).json());
run = await waitRun(iter.run.id);
const p2 = await (await fetch(`${BASE}/api/projects/${created.project.id}`)).json();
console.log("\n【2】对话修改:", run?.status);
console.log("    AppName:", p2.project.spec.appName, "| accent:", p2.project.spec.accent);
console.log("    结构:", shown(p2.project.spec));
console.log("    版本数:", p2.versions.length);

// 3) 再加一个集合
const iter2 = await confirmProposal(fetch, created.project.id, await (
  await fetch(`${BASE}/api/projects/${created.project.id}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "再增加一个「护理服务」模块，记录服务名称、价格和时长" }),
  })
).json());
run = await waitRun(iter2.run.id);
const p3 = await (await fetch(`${BASE}/api/projects/${created.project.id}`)).json();
console.log("\n【3】新增模块:", run?.status);
console.log("    结构:", shown(p3.project.spec));

// 4) 打开 SSE 看 assistant.reply 是否带 source
const ev = await (await fetch(`${BASE}/api/runs/${iter2.run.id}/stream`)).text();
const replies = [...ev.matchAll(/"type":"assistant.reply","data":(\{.*?\})/g)].map((m) => m[1]);
console.log("\n【4】assistant.reply:", replies.join(" | ") || "(none)");

console.log("\n项目：", `${BASE}/w/${created.project.slug}`);
