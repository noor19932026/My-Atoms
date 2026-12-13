import { BASE, seedClient, runtimeToken } from "./client.mjs";
const fetch = await seedClient();

const NAMES = ["王小美", "李强", "陈思远"];
const PHONES = ["13800001111", "13800002222", "13700003333"];

function valueFor(f, i) {
  const tag = `${f.label}${f.name}`;
  if (f.type === "date") return `2026-12-${String(15 + i).padStart(2, "0")}`;
  if (f.type === "number") return [199, 320, 45][i % 3];
  if (f.type === "boolean") return i % 2 === 0;
  if (f.type === "select") {
    const opts = f.options ?? [];
    return opts.length ? opts[i % opts.length] : "";
  }
  if (/电话|手机|联系方式|号码/.test(tag)) return PHONES[i % PHONES.length];
  if (/邮箱|email/i.test(tag)) return `demo${i + 1}@example.com`;
  if (/日期|时间/.test(tag)) return `2026-12-${String(15 + i).padStart(2, "0")}`;
  if (/金额|价格|费用|单价|预算/.test(tag)) return [6800, 12800, 3200][i % 3];
  if (/数量|人数|时长|课时|次数|年龄|月龄|体重/.test(tag)) return [3, 8, 24][i % 3];
  if (/地址|地点|位置/.test(tag)) return "杭州市西湖区文三路 88 号";
  if (/备注|描述|说明|详情/.test(tag)) return "演示数据，可直接删除";
  if (/状态/.test(tag)) return "进行中";
  if (/课程|班级|科目/.test(tag)) return ["燃脂搏击", "普拉提", "英语口语"][i % 3];
  if (/教练|老师|讲师|负责人/.test(tag)) return ["Kevin", "Amy", "赵老师"][i % 3];
  if (/宠物|品种|物种/.test(tag)) return ["布丁", "可乐", "年糕"][i % 3];
  if (/名称|姓名|名字|标题|主题|客户|公司|会员|主人/.test(tag)) return NAMES[i % NAMES.length];
  return `${f.label}${i + 1}`;
}

const { projects } = await (await fetch(`${BASE}/api/projects`)).json();
let total = 0;

for (const p of projects) {
  const d = await (await fetch(`${BASE}/api/projects/${p.id}`)).json();
  const spec = d.project?.spec;
  if (!spec) continue;

  const token = await runtimeToken(await fetch(`${BASE}/api/preview/${p.id}`));
  for (const col of spec.collections) {
    const rows = col === spec.collections[0] ? 2 : 1;
    for (let i = 0; i < rows; i++) {
      const payload = {};
      col.fields.forEach((f) => {
        payload[f.name] = valueFor(f, i);
      });
      const res = await fetch(`${BASE}/api/runtime/${p.id}/${col.name}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-app-token": token },
        body: JSON.stringify(payload),
      });
      if (res.ok) total++;
      else console.log("  skip", col.label, res.status, await res.text());
    }
  }
  console.log(`已灌入：${spec.appName} / ${p.slug}`);
}

console.log(`\n共写入 ${total} 条样例数据`);
