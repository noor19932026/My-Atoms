import { BASE, seedClient } from "./client.mjs";
const fetch = await seedClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PROMPTS = [
  "做一个健身房预约系统，包含课程预约和会员管理",
  "帮我做一个客户跟进 CRM，记录线索和成交金额",
  "做一个学习课程管理后台，管理课程和学员",
  "做一个宠物寄养门店的管理系统，要能登记宠物、主人和寄养订单",
];



for (const prompt of PROMPTS) {
  const res = await fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  const data = await res.json();
  if (!res.ok) {
    console.log("FAIL", prompt, data);
    continue;
  }
  process.stdout.write(`生成中: ${prompt} … `);
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const d = await (await fetch(`${BASE}/api/runs/${data.run.id}`)).json();
    if (["ready", "failed"].includes(d.run.status)) {
      console.log(d.run.status);
      break;
    }
  }
}

const { projects, balance } = await (await fetch(`${BASE}/api/projects`)).json();
console.log(`\n完成：${projects.length} 个项目，余额 ${balance}`);
