// 宽容解析验证：故意用容易让模型输出非常规类型的需求
import { confirmProposal, BASE, client } from "./client.mjs";
const fetch = client();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRun(id, max = 80) {
  for (let i = 0; i < max; i++) {
    await sleep(700);
    const d = await (await fetch(`${BASE}/api/runs/${id}`)).json();
    if (["ready", "failed", "cancelled"].includes(d.run.status)) return d.run;
  }
  return null;
}

async function createProject(prompt) {
  const created = await (
    await fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    })
  ).json();
  const run = await waitRun(created.run.id);
  const p = await (await fetch(`${BASE}/api/projects/${created.project.id}`)).json();
  return { run, project: p.project };
}

async function iterate(id, prompt) {
  const response = await (
    await fetch(`${BASE}/api/projects/${id}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    })
  ).json();
  if (response.exchange) {
    const p = await (await fetch(BASE + "/api/projects/" + id)).json();
    return { run: { status: response.exchange.kind }, reply: [response.exchange.text], spec: p.project.spec };
  }
  const r = await confirmProposal(fetch, id, response);
  const run = await waitRun(r.run.id);
  const ev = await (await fetch(`${BASE}/api/runs/${r.run.id}/stream`)).text();
  const reply = [...ev.matchAll(/"type":"assistant\.reply","data":(\{.*?\})/g)].map((m) => m[1]);
  const p = await (await fetch(`${BASE}/api/projects/${id}`)).json();
  return { run, reply, spec: p.project.spec };
}

const fmt = (spec) =>
  spec.collections
    .map((c) => `${c.label}[${c.fields.map((f) => `${f.label}:${f.type}${f.options ? "{" + f.options.join("/") + "}" : ""}`).join(", ")}]`)
    .join("\n            ");

// A) 含日期时间的需求（最容易触发 datetime）
console.log("=== A) 含日期时间的需求 ===");
const a = await createProject("做一个会议室预订系统，要记录开始时间、结束时间和参会人数");
console.log("status:", a.run?.status, "| 应用:", a.project.spec.appName);
console.log("     ", fmt(a.project.spec));

// B) 口语化、字段很多的迭代
console.log("\n=== B) 口语化迭代 ===");
const b1 = await iterate(a.project.id, "再加个备注，然后加一个状态，状态就三个：待审核、已通过、已取消");
console.log("status:", b1.run?.status);
console.log("      reply:", b1.reply.join(" | "));
console.log("     ", fmt(b1.spec));

// C) 改类型 + 改名
console.log("\n=== C) 改类型 + 改名 ===");
const c = await iterate(a.project.id, "把参会人数改成文本先不用数字了，应用名字改叫「会议室小助手」");
console.log("status:", c.run?.status);
console.log("      应用名:", c.spec.appName);
console.log("      reply:", c.reply.join(" | "));
console.log("     ", fmt(c.spec));

// D) 删除整个集合
console.log("\n=== D) 删除集合 ===");
const d = await iterate(a.project.id, "把会议室这个模块整个删掉，只保留预订单");
console.log("status:", d.run?.status);
console.log("      reply:", d.reply.join(" | "));
console.log("     集合:", d.spec.collections.map((x) => x.label).join(" / "));

// E) 新增集合 + 换主题色
console.log("\n=== E) 新增集合 + 换色 ===");
const e = await iterate(a.project.id, "再加一个「设备」模块，记录设备名称、型号、数量，主题色换成蓝色");
console.log("status:", e.run?.status);
console.log("      accent:", e.spec.accent, "| reply:", e.reply.join(" | "));
console.log("     集合:", e.spec.collections.map((x) => x.label).join(" / "));

console.log("\n项目：", `${BASE}/w/${a.project.slug}`);
