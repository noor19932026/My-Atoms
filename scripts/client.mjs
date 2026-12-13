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
