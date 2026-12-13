import { spawn } from "node:child_process";
import path from "node:path";
import type { BuildArtifact } from "../builder";
import type { LogEntry } from "../preview-log";
import type { RepairReplay } from "../review";
import { webResponse } from "./render";
import { PatchIssue } from "./repair-patch";
import type { WebContent } from "./types";

type Manual = { status: "needs_review"; detail: string };
export type ReplayPlan = { status: "reproduced" } | Manual;
const manual = (detail: string): Manual => ({ status: "needs_review", detail });
const reasons = {
  controls: "无法唯一定位可编辑输入框与格式化按钮",
  ambiguous: "启动时已有异常或预填结果，无法核对输入与输出",
  valid: "合法输入没有产生对应的格式化 JSON 结果",
  exception: "非空的畸形 JSON 仍触发运行异常或控制台错误，请捕获解析失败并显示错误提示",
  stale: "错误输入后仍保留上一份合法结果，请清除过期输出并显示错误提示",
  silent: "错误输入没有新的可见错误提示，请说明解析失败的原因",
  recovery: "纠正输入后没有恢复正确的格式化结果，或旧提示仍未清除",
  interaction: "页面未能完成加载或无法继续操作",
};

// 独立进程只接收平台生成的沙箱页面和可选的源文件行号。不得传入浏览器会话、日志正文或模型返回的步骤。
async function probe(stage: "original" | "candidate", artifact: BuildArtifact, web: WebContent,
  expected?: { line: number; kind: LogEntry["kind"] }) {
  const page = webResponse({ artifact, title: web.title, accent: web.accent, diagnostics: true }, true);
  const policy = page.headers.get("content-security-policy");
  if (!page.ok || !policy) return "unavailable";
  const payload = JSON.stringify({ stage, html: await page.text(), policy, expected });
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of ["PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SYSTEMROOT",
    "TEMP", "TMP", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise<string>(resolve => {
    const child = spawn(process.platform === "win32" ? "python" : "python3",
      ["-X", "utf8", path.join(process.cwd(), "src/lib/web/replay.py")],
      { env, windowsHide: true, timeout: 25000, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.on("error", () => resolve("unavailable"));
    child.stdin.on("error", () => resolve("unavailable"));
    child.stdout.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      if (output.length > 128) child.kill("SIGKILL");
    });
    child.on("close", code => resolve(code === 0 ? output.trim() : "unavailable"));
    child.stdin.end(payload);
  });
}

export async function prepareReplay(artifact: BuildArtifact, web: WebContent,
  log: Pick<LogEntry, "kind" | "message" | "frames">): Promise<ReplayPlan> {
  const line = log.frames.find(f => f.file === "src/App.tsx")?.line;
  if (!line || log.kind === "request" || !/^SyntaxError\b.*json/i.test(log.message) || !/\bJSON\s*\.\s*parse\s*\(/.test(web.tsx)) {
    return manual("当前没有可可靠重现此异常的受控操作，请按原触发步骤在新草稿复测。");
  }
  const outcome = await probe("original", artifact, web, { line, kind: log.kind });
  if (outcome === "reproduced") return { status: "reproduced" };
  if (outcome === "unavailable") return manual("隔离浏览器暂不可用，未复现原异常。请在预览中复测。");
  return manual("原稿未能通过固定输入重现所选解析异常，请按原操作手动复测。");
}

export class ReplayUnavailable extends Error {}

export async function verifyReplay(plan: ReplayPlan, artifact: BuildArtifact, web: WebContent): Promise<RepairReplay> {
  if (plan.status === "needs_review") return plan;
  const outcome = await probe("candidate", artifact, web);
  if (outcome === "passed") {
    return { status: "passed", detail: "原稿已复现解析异常。新代码能格式化合法 JSON，遇到畸形输入会清除旧结果、提示错误，纠正后可继续格式化。" };
  }
  if (Object.hasOwn(reasons, outcome)) throw new PatchIssue(reasons[outcome as keyof typeof reasons]);
  // 一旦原版确定复现，不能因候选超时或浏览器中断降为待复测而放行。
  throw new ReplayUnavailable("候选运行复验未完成，请稍后重试。原草稿未改变。");
}
