import { createHash } from "node:crypto";
import type { Spec } from "../types";
import type { DebugEvidence, Observation } from "./types";

type OfflineInput = {
  before: Spec;
  after?: Spec;
  feedback: string;
  observations: DebugEvidence[];
  files?: Record<string, string>;
  candidateFiles?: Record<string, string>;
};

type Field = Spec["collections"][number]["fields"][number];

const matchable = (value: string) => /^[-\p{L}\p{N}_ ]{1,32}$/u.test(value);
const escape = (value: string) => value.replace(/[.*+?^$(){}[\]\\]/g, "\\$&");
const declaration = "改(?:成|为)|调整(?:成|为)|设(?:置)?(?:成|为)|应为|应该(?:是|为)";
const optional = "(?:选填|可选填|非必填|允许留空)";
const multipleEdits = /(?:[，、；;,。]|并且|同时|另外|顺便|再把)\s*(?:也|再|还|请|要)?(?:把|将|给|删除|移除|增加|添加|新增)/;
const nonSystem = /绕过|强制提交|忽略校验|修改数据库|关闭(?:全部|所有)?校验/;

function matches(scope: string, name: string) {
  if (!matchable(name)) return [];
  const target = "\\s*[「『“\"']?" + escape(name) + "[」』”\"']?\\s*(?:字段)?\\s*";
  return [...scope.matchAll(new RegExp("(?:仅|只)?(?:把|将)" + target + "(?:" + declaration + ")" + optional + "(?=[，。；、,.!！\n]|$)", "gu"))];
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b, "en")).map(([k, v]) => [k, stable(v)]));
}

function compareOtherSettings(spec: Spec, group: string, field: string) {
  return JSON.stringify(stable({ ...spec, collections: spec.collections.map(c => ({
    ...c, fields: c.fields.map(f => ({ ...f, required: c.name === group && f.name === field ? false : !!f.required })),
  })) }));
}

function requiredState(field: Field) {
  if (field.required === true) return "required";
  if (field.required === false || field.required === undefined) return "optional";
  return "unknown";
}

// 用数据结构核对一个明确的字段约束。仅确认 required 标志，完整数据行为由独立测试验证。
export function verifyOffline({ before, after, feedback, observations }: OfflineInput): {
  checks: Observation[]; evidence: DebugEvidence[]; field: { collection: string; name: string };
} | null {
  if (before.web || after?.web || typeof feedback !== "string" || feedback.length > 4000 ||
      nonSystem.test(feedback)) return null;
  const options = before.collections.flatMap(group => group.fields.flatMap(field => {
    const aliases = [...new Set([field.label, field.name])];
    const matched = aliases.flatMap(name => matches(feedback, name));
    return matched.length ? [{ group, field, matched }] : [];
  }));
  if (options.length !== 1 || options[0].matched.length !== 1) return null;
  const { group, field, matched } = options[0];
  const target = { collection: group.name, name: field.name };
  const from = matched[0].index ?? 0;
  if (multipleEdits.test(feedback.slice(from + matched[0][0].length)) ||
      before.collections.filter(c => c.name === group.name).length !== 1 ||
      group.fields.filter(f => f.name === field.name).length !== 1) return null;
  const key = createHash("sha256").update(JSON.stringify([group.name, field.name])).digest("hex").slice(0, 16);
  const state = requiredState(field);
  if (state === "unknown") return null;
  const prior = state === "required";
  const row: DebugEvidence = {
    id: "offline_" + key + "_base", source: "verification", code: "offline.field-required.baseline",
    summary: prior ? "原草稿将该字段声明为必填。" : "原草稿已将该字段声明为选填。",
  };
  // 预览 400 可作为调查线索，但其客户端上报不用于判断必填探针是否通过。
  const scope = "仅核对当前数据结构的必填规则。保存、读回与界面行为需独立复测。";
  const check: Observation = {
    id: "offline_field_required", status: prior ? "failed" : "passed", expected: "所指字段允许留空",
    actual: prior ? "原草稿标记为必填" : "原草稿标记为选填", detail: scope,
  };
  if (!after || !prior) return { checks: [check], evidence: [row], field: target };

  const next = after.collections.find(c => c.name === group.name)?.fields.find(f => f.name === field.name);
  const same = compareOtherSettings(before, group.name, field.name) === compareOtherSettings(after, group.name, field.name);
  const candidateState = next ? requiredState(next) : "unknown";
  const remaining: Observation = !next || !same || candidateState === "unknown"
    ? { ...check, status: "needs_review", actual: "候选改变了其他结构或字段标识" }
    : { ...check, status: candidateState === "optional" ? "passed" : "failed",
      actual: candidateState === "optional" ? "候选将该字段改为选填" : "候选仍将该字段标记为必填" };
  const relevant = observations.some(entry => entry.source === "preview" && entry.code === "preview.required-hint");
  return {
    field: target,
    checks: [remaining],
    evidence: [row, {
      id: "offline_" + key + "_candidate", source: "verification", code: "offline.field-required.candidate",
      summary: remaining.actual + "。" + scope + (relevant ? "已有预览报告提供排查线索。" : ""),
    }],
  };
}
