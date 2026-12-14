import { clean } from "../context/policy";
import type { DebugDiagnosis, DebugEvidence } from "../debug/types";

const source: Record<DebugEvidence["source"], string> = {
  feedback: "用户反馈", preview: "作者预览", service: "调试服务", source: "源码",
  browser: "隔离浏览器", verification: "复测",
};

export function isDiagnosisQuestion(input: string) {
  const text = input.trim();
  if (/如果|假如|假设|曾经|历史版本|上一个版本|上一版|旧版|线上|已发布/.test(text)) return false;
  if (/(?:^|[，。；;]\s*)(?:然后|再|并且)?\s*(?:请|帮我|直接|自动)*(?:修复|修好|改成|修改|删掉|添加|新增|发布|运行复测)/.test(text)) return false;
  return /为什么|为何|什么原因|原因是什么|原因分析|证据|只读|怎么回事|哪里出(?:了)?问题/.test(text) &&
    /故障|调试|诊断|异常|报错|出错|失败|(?:没(?:有)?|不|未|无)(?:反应|动|移动|下降|下落|变化|生效|更新|加载|保存)|无法|卡住|白屏|黑屏|这个问题/.test(text);
}

function summary(value: string, length = 260) {
  return clean(value).replace(/(?:^|\n)(?:diff --git |@@ |[+-]{3} [ab]\/)[\s\S]*/, "").trim().slice(0, length);
}

function coordinate(location: DebugEvidence["location"]) {
  if (!location || !/^src\/(?:[\w.-]+\/)*[\w.-]+$/.test(location.file) || !Number.isSafeInteger(location.line) ||
      location.line < 1 || location.file.split("/").some(part => part === "." || part === "..")) return "";
  const column = Number.isSafeInteger(location.column) && location.column! > 0 ? ":" + location.column : "";
  return "（" + location.file + ":" + location.line + column + "）";
}

export function describeDiagnosis(diagnosis: DebugDiagnosis) {
  const reproduction = {
    reproduced: "当前草稿的调试报告已复现问题。",
    not_reproduced: "当前草稿的调试在本轮条件下未复现问题。",
    unverified: "当前草稿的调试还没有可靠的复现结果。",
  };
  const rows = diagnosis.evidence.slice(0, 12).flatMap(entry => {
    const text = summary(entry.summary);
    return source[entry.source] && text ? [{ entry, text }] : [];
  });
  const evidence = new Map(rows.map(({ entry }, index) => [entry.id, index + 1]));
  const findings = diagnosis.findings.slice(0, 6).flatMap(finding => {
    const text = summary(finding.summary);
    if (!text) return [];
    const ids = new Set(finding.evidenceIds);
    const refs = [...ids].flatMap(id => evidence.get(id) ?? []);
    const corroborated = rows.some(({ entry }) => ids.has(entry.id) && entry.source !== "feedback");
    const confidence = finding.status === "confirmed" && corroborated ? "已证实" :
      finding.status === "suspected" ? "推测" : "证据不足";
    return [confidence + " · " + text + (refs.length ? " [证据 " + refs.join("、") + "]" : "")];
  });
  const next = diagnosis.next && summary(diagnosis.next);
  return [
    reproduction[diagnosis.reproduction],
    ...(findings.length ? findings : ["现有记录还不足以确认故障原因。"]),
    ...rows.map(({ entry, text }, i) => "[证据 " + (i + 1) + "] " + source[entry.source] +
      coordinate(entry.location) + " · " + text),
    ...(next ? ["下一步 · " + next] : []),
  ].join("\n");
}
