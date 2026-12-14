import { BuildError } from "./builder";
import * as store from "./store";
import type { Diagnostic, DiagnosticCode, Run } from "./types";

// 只保留预设分类、状态码和受控源码位置。原始异常、记录值和访问令牌不写入诊断。
const guidance: Record<DiagnosticCode, [string, string]> = {
  compile: ["编译未通过", "检查出错文件附近的模块和字段名。将多项修改拆开，重新提出方案。"],
  generation: ["生成未完成", "尝试使用不同的模块名，避免重名。重新描述本次变更后再试。"],
  snapshot: ["历史快照无法加载", "重新打开版本列表并选择另一份完整快照。当前草稿与线上版本均保留。"],
  impact: ["预览数据已变化", "重新提交同一需求，查看最新受影响记录数量后再确认。"],
  timeout: ["生成任务已超时", "确认网络和模型服务状态，缩小需求范围后重试。"],
  invalid: ["表单校验未通过", "根据表单提示检查必填值、日期格式和单选选项，再次保存。"],
  missing: ["当前记录或模块不可用", "重新加载预览，确认记录仍存在且当前版本包含该模块。"],
  expired: ["预览授权已失效", "重新加载预览以获取新的授权，再次尝试操作。"],
  revision: ["请求与当前版本冲突", "重新加载工作台同步最新草稿。若仍提示记录已满，先清理不需要的演示记录。"],
  limit: ["请求超过限制", "缩短输入内容或稍后重试。如已用完模型额度，请等待额度恢复。"],
  network: ["数据服务请求失败", "检查网络连接和服务状态。刷新后先确认上次写入结果，避免重复添加。"],
  runtime: ["预览脚本异常", "在当前草稿的「运行日志」中展开调用栈，点击文件名和行号查看源码。若没有对应日志，请在预览中重现问题。"],
  fallback: ["本次使用本地规则", "模型调用或结果校验未通过。核对方案是否符合预期，必要时拆分指令并检查服务配置。"],
};

export function finding(code: DiagnosticCode, stage: Diagnostic["stage"], evidence: string, versionId?: string): Diagnostic {
  const [title, action] = guidance[code];
  return { id: store.uid("diag_"), ts: Date.now(), versionId, code, stage, title, action, evidence };
}

export function buildFinding(run: Run, error: unknown) {
  if (error instanceof store.OutdatedImpact || error instanceof store.StaleReview)
    return finding("impact", "构建", "提交前复查未通过，未保存候选版本。", run.baseVersionId);
  if (run.mode === "restore") return finding("snapshot", "构建", "历史产物读取或校验失败。", run.baseVersionId);
  if (error instanceof BuildError) {
    const first = error.issues[0];
    const file = first?.file.replaceAll("\\", "/");
    const location = file && /^src\/[A-Za-z0-9_/.-]+\.(tsx?|css)$/.test(file)
      ? file + " 第 " + first.line + " 行，第 " + (first.column + 1) + " 列" : "未定位到源码行";
    return finding("compile", "构建", "编译器报告 " + error.issues.length + " 个问题 · " + location, run.baseVersionId);
  }
  return finding("generation", "构建", "应用生成中断，候选版本未写入。", run.baseVersionId);
}

const validationHints = new Map([
  ["length", "字段内容超过 2000 个字符。缩短表单中提示过长的字段，再次保存。"],
  ["required", "必填项为空或仅包含空格。补齐标有星号的字段，再次保存。"],
  ["number", "数字字段格式无效。去掉单位和千位分隔符，再次保存。"],
  ["date", "日期格式或日期值无效。请使用日期选择器重新选择。"],
  ["option", "选择的值已不在可用选项内。重新选择一个当前有效的选项。"],
]);

export function previewFinding(status: number, version: string, reason?: string) {
  const codes: Record<number, DiagnosticCode> = {
    0: "runtime", 400: "invalid", 401: "expired", 404: "missing", 409: "revision", 413: "limit", 429: "limit",
  };
  const item = finding(codes[status] || "network", "预览",
    status === 0 ? "预览窗口报告了运行时异常。" : status < 0 ? "浏览器未收到服务端响应。" : "预览数据请求返回 HTTP " + status, version);
  const hint = status === 400 && reason && validationHints.get(reason);
  if (hint) item.action = hint;
  return item;
}

const coordinates = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 2_000_000;

// 仅保存预览报告的分类和当前版本中可核对的位置。日志文本、调用参数和函数名无需上报。
export function previewRuntimeFinding(version: string, kind: unknown, frames: unknown, files: Record<string, string>) {
  if (kind !== "runtime" && kind !== "rejection" && kind !== "console" && kind !== "request") return null;
  if (!Array.isArray(frames) || frames.length > 10) return null;
  const labels = { runtime: "脚本异常", rejection: "未处理的异步异常", console: "错误级别日志", request: "数据请求异常" };
  const frame = frames.find(f => {
    if (!f || typeof f.file !== "string" || f.file.length > 160 || !/^src\/(?:[\w-]+\/)*[\w-]+\.(tsx?|css)$/.test(f.file) ||
        !Object.hasOwn(files, f.file) || !coordinates(f.line) || !coordinates(f.column)) return false;
    const source = files[f.file].split("\n")[f.line - 1];
    return source !== undefined && f.column <= source.length + 1;
  });
  const location = frame && frame.file + " 第 " + frame.line + " 行，第 " + frame.column + " 列";
  const item = finding("runtime", "预览", "预览日志报告 · " + labels[kind] + (location ? " · " + location : ""), version);
  return item;
}

export function previewRequiredHint(item: Diagnostic) {
  return item.stage === "预览" && item.code === "invalid" && item.evidence === "预览数据请求返回 HTTP 400" &&
    item.action === validationHints.get("required");
}
