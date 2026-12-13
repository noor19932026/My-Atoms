import type { Binding, CheckInput, CheckStage, HostCall, Operation, Requirement } from "../extensions/contracts";
import { createRegistry } from "../extensions/registry";
import { createRunner } from "../extensions/runner";
import type { Conflict, Rule } from "../protection-types";
import { describeChanges, type Change, type Delta, type Review } from "../review";
import type { Spec } from "../types";
import { conflictsFor } from "./rules";

// 只读取规范化差异。每项保留原位置，未命中风险的项也必须显式返回 null。
function riskFor(delta: Delta): Change["risk"] | null {
  const { collection, field, attribute, before, after } = delta;
  if (!collection) return null;
  if (attribute === "collection" && after === undefined) return { collection, check: "all" };
  if (!field) return null;
  if (attribute === "type" || (attribute === "field" && after === undefined)) {
    return { collection, field, check: "filled" };
  }
  if ((attribute === "required" || attribute === "field") && after === "true") {
    return { collection, field, check: "missing" };
  }
  if (attribute === "options") {
    const old: string[] = JSON.parse(before!);
    const options: string[] = JSON.parse(after!);
    if (old.some(o => !options.includes(o))) return { collection, field, check: "options", options };
  }
  return null;
}

export const analysis: Binding = {
  extension: {
    id: "change-analysis", apiVersion: 1, kind: "check", stages: ["afterPlan"], capabilities: ["changes"],
    check(_context, { changes }) {
      return { decision: "pass", code: "analyzed", message: "已检查修改影响", evidence: changes!.map(riskFor) };
    },
  },
  operations: ["iterate"], grants: ["changes"],
  validatePass(result, input) {
    return result.code === "analyzed" && Array.isArray(result.evidence) &&
      result.evidence.length === input.changes!.length;
  },
};

const analysisRunner = createRunner(createRegistry([analysis], [
  { operation: "iterate", stage: "afterPlan", ids: ["change-analysis"] },
]), () => false);

// 与基准和候选直接得出的 P1 最低风险独立比对。不能用扩展自行报告的数量或目标放行。
export function checkedReview(review: Review, evidence: unknown): Review {
  const expected = review.changes.map(item => item.risk ?? null);
  if (!Array.isArray(evidence) || JSON.stringify(evidence) !== JSON.stringify(expected)) {
    throw new Error("修改影响检查不完整，请重新分析。");
  }
  return review;
}

export async function analyze(host: HostCall, before: Spec, after: Spec): Promise<Review> {
  const { review, deltas } = describeChanges(before, after);
  const report = await analysisRunner.runChecks("afterPlan", "iterate", host, { changes: deltas });
  const step = report.steps[0];
  if (!report.ok || !step?.ok || step.id !== "change-analysis") {
    throw new Error("修改影响检查失败，未生成方案。");
  }
  return checkedReview(review, step.result.evidence);
}

const stages: CheckStage[] = ["afterPlan", "beforeBuild", "afterBuild", "beforeCommit", "beforeRestore", "beforePublish"];
const operations: Operation[] = ["create", "iterate", "restore", "publish"];
const required: Requirement[] = operations.flatMap(operation =>
  stages.map(stage => ({ operation, stage, ids: ["protection"] })));

function evaluate({ candidate, rules }: CheckInput) {
  if (!candidate || !rules) throw new Error("缺少待保护结构或规则");
  return conflictsFor(candidate, rules);
}

const protection: Binding = {
  extension: {
    id: "protection", kind: "check", apiVersion: 1, stages, capabilities: ["candidate", "rules"],
    check(_context, input) {
      const conflicts = evaluate(input);
      if (conflicts.length) return {
        decision: "block", code: "conflict", message: "修改与保护规则冲突", evidence: conflicts,
      };
      return {
        decision: "pass", code: "protected", message: "保护规则检查通过",
        evidence: input.rules!.map(r => r.id),
      };
    },
  },
  grants: ["candidate", "rules"],
  validatePass(result, input) {
    return result.code === "protected" && Array.isArray(result.evidence) &&
      JSON.stringify(result.evidence) === JSON.stringify(input.rules!.map(r => r.id));
  },
};

const policyRunner = createRunner(createRegistry([protection], required), () => false);

export async function verifyRules(
  host: HostCall, operation: Operation, stage: CheckStage, spec: Spec, rules: Rule[],
): Promise<Conflict[]> {
  const expected = conflictsFor(spec, rules);
  const report = await policyRunner.runChecks(stage, operation, host, { candidate: spec, rules });
  const step = report.steps[0];
  if (step?.ok && step.id === "protection") {
    if (report.ok && !expected.length) return [];
    if (!report.ok && report.code === "blocked" && expected.length &&
        JSON.stringify(step.result.evidence) === JSON.stringify(expected)) return expected;
  }
  throw new Error("无法验证保护规则，已阻止本次操作。");
}
