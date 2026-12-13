import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const BASE = process.env.ATOMS_BASE_URL || "http://localhost:3000";

export function client(initial = "") {
  const cookies = new Map();
  if (initial) cookies.set("atoms_author", initial);
  return async (url, options = {}) => {
    if (new URL(url).origin !== new URL(BASE).origin) throw new Error("测试请求目标不匹配");
    const headers = new Headers(options.headers);
    headers.set("cookie", Array.from(cookies, ([k, v]) => k + "=" + v).join("; "));
    const response = await fetch(url, { ...options, headers, redirect: "error" });
    for (const cookie of response.headers.getSetCookie()) {
      const [key, value] = cookie.split(";")[0].split("=");
      cookies.set(key, value);
    }
    return response;
  };
}

// 种子数据脚本共用独立的本地作者，避免写入浏览器用户项目。
export async function seedClient() {
  const dir = process.env.ATOMS_DATA_DIR || ".data";
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, ".seed-session");
  try {
    await writeFile(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  return client(await readFile(file, "utf8"));
}

export async function runtimeToken(response) {
  const match = (await response.text()).match(/token: "([a-f0-9]{64})"/);
  if (!response.ok || !match) throw new Error("无法读取应用授权 " + response.status);
  return match[1];
}

// 项目内修改必须先拿到服务端提案。脚本显式确认，不能绕过作者工作流。
export async function confirmProposal(fetch, pid, result) {
  const { proposal } = result;
  if (!proposal?.id || !proposal.changes?.length || !proposal.impacts) {
    throw new Error(result.exchange?.text || result.error || "没有可确认的方案");
  }
  const response = await fetch(BASE + "/api/projects/" + pid + "/proposals/" + proposal.id, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "confirm" }),
  });
  const data = await response.json();
  if (!response.ok || !data.run?.id) throw new Error(data.error || "确认未返回任务");
  return data;
}
