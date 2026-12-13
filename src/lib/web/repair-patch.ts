import { z } from "zod";
import { redactLog } from "../preview-log";
import type { WebContent } from "./types";

// 只把受控的校验结论用于重试和展示，不回传模型输出、编译器原文或服务端路径。
export class PatchIssue extends Error {}

const detail = z.string().trim().min(1).max(300);
const response = z.object({
  cause: detail, summary: detail, verification: detail,
  edits: z.array(z.object({
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    lines: z.array(z.string().max(16000)).max(400),
  }).strict()).max(12),
}).strict();

export function numberedSource(source: string) {
  return source.split(/\r?\n/).map((line, i) => (i + 1) + "|" + line).join("\n");
}

export function applyRepair(previous: WebContent, message: string, raw: unknown) {
  const parsed = response.safeParse(raw);
  if (!parsed.success) throw new PatchIssue("模型返回的修复说明或行补丁格式不正确");
  const { cause, verification, summary, edits } = parsed.data;
  if (!edits.length) throw new PatchIssue("模型未提供可用的修复代码");
  const original = previous.tsx.split(/\r?\n/);
  const next: string[] = [];
  let cursor = 0;
  // 所有坐标都相对于授权时的原始文件，前一处修改不能改变下一处的行号。
  for (const { startLine, endLine, lines } of edits.sort((a, b) => a.startLine - b.startLine)) {
    if (endLine < startLine || endLine > original.length) throw new PatchIssue("修复位置超出原文件范围");
    if (startLine <= cursor) throw new PatchIssue("修复行范围相互重叠");
    if (lines.some(line => /[\r\n]|^\s*\d+\|/.test(line))) {
      throw new PatchIssue("替换代码必须逐行给出且不得包含行号前缀");
    }
    for (let i = cursor; i < startLine - 1; i++) next.push(original[i]);
    next.push(...lines);
    cursor = endLine;
  }
  const tsx = next.concat(original.slice(cursor)).join(previous.tsx.includes("\r\n") ? "\r\n" : "\n");
  if (!tsx.trim() || tsx.trim() === previous.tsx.trim()) throw new PatchIssue("补丁没有产生有效源码变更");
  if (message.length >= 16 && tsx.includes(message) && !previous.tsx.includes(message))
    throw new PatchIssue("修复代码包含本次错误原文，请移除日志内容并直接修复逻辑");
  const clean = (value: string) => {
    const text = redactLog(value.split(message).join("本次异常"));
    if (!text) throw new PatchIssue("模型没有返回有效的修复说明");
    return text;
  };
  return { web: { ...previous, tsx, summary: clean(summary) }, cause: clean(cause), verification: clean(verification) };
}
