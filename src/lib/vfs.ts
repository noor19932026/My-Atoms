import path from "node:path";

// ─────────────────────────────────────────────────────────────
// 虚拟文件系统的安全边界：模型只能写这些前缀下的文件
// ─────────────────────────────────────────────────────────────

const ALLOWED_PREFIXES = ["src/", "src/pages/", "src/components/", "src/hooks/"];

const ALWAYS_DENY = [
  /^\.\./,
  /(^|\/)node_modules\//,
  /(^|\/)\.\.(\/|$)/,
  /^package\.json$/,
  /^tsconfig\.json$/,
];

/** 路径白名单校验：任何越界都直接抛错，绝不"尽力而为" */
export function assertSafePath(input: string): string {
  const norm = path.posix.normalize(input.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!norm || norm === "." || norm.startsWith("/")) throw new Error(`非法路径: ${input}`);
  if (ALWAYS_DENY.some((re) => re.test(norm))) throw new Error(`禁止写入: ${input}`);
  if (!ALLOWED_PREFIXES.some((p) => norm.startsWith(p))) {
    throw new Error(`路径不在白名单内: ${input}`);
  }
  if (!/\.(tsx?|css)$/.test(norm)) throw new Error(`不支持的文件类型: ${input}`);
  return norm;
}

export function parsePath(raw: string): string {
  const norm = path.posix.normalize(raw.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (norm.startsWith("/") || norm.includes("..")) throw new Error("非法路径");
  return norm;
}
