export type RuntimeFrame = { file: string; line: number; column: number; name?: string };
export type RuntimeLog = {
  id: string;
  ts: number;
  level: "log" | "info" | "warn" | "error" | "debug";
  kind: "console" | "runtime" | "rejection" | "request" | "ready";
  message: string;
  frames: RuntimeFrame[];
};
export type LogEntry = Omit<RuntimeLog, "id" | "ts">;

// 此函数同时在不透明来源的预览中运行，不能依赖模块变量。截断前先移除敏感片段。
export function redactLog(value: string) {
  return value.slice(0, 4096)
    .replace(/(?:https?|file|blob|data):[^\s<>"']+/gi, "[地址]")
    .replace(/\b(?:bearer|basic)\s+\S+/gi, "[凭据]")
    .replace(/(?:password|passwd|secret|cookie|authorization|(?:access[_-]?|refresh[_-]?|x-app-)?token|api[_-]?key|密码|密钥|令牌)["']?\s*[:=]\s*.*/gi, "[已隐藏]")
    .replace(/(?:sk-[\w-]{10,}|[\da-f]{32,}|eyJ[\w-]+\.[\w.-]+)/gi, "[凭据]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]+|\b1[3-9]\d{9}\b/g, "[已隐藏]")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim().slice(0, 600);
}

const levels = new Set(["log", "info", "warn", "error", "debug"]);
const kinds = new Set(["console", "runtime", "rejection", "request", "ready"]);

// iframe 消息与本标签页缓存均不可信。仅接受有限的文本、文件名和行列号。
export function readLog(input: Partial<LogEntry> | null): LogEntry | null {
  if (!input?.level || !levels.has(input.level) || !input.kind || !kinds.has(input.kind)
      || typeof input.message !== "string" || !Array.isArray(input.frames)) return null;
  const message = redactLog(input.message);
  if (!message) return null;
  const frames: RuntimeFrame[] = [];
  for (const frame of input.frames.slice(0, 10)) {
    if (typeof frame?.file !== "string" || frame.file.length > 160 ||
        !/^(?:preview\.js|src\/(?:[\w-]+\/)*[\w.-]+\.tsx?)$/.test(frame.file) ||
        ![frame.line, frame.column].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2_000_000)) continue;
    const name = typeof frame.name === "string" && /^[\w.$<> -]{1,80}$/.test(frame.name)
      ? redactLog(frame.name) : undefined;
    frames.push({ file: frame.file, line: frame.line, column: frame.column, name });
  }
  return { kind: input.kind, level: input.level, message, frames };
}
