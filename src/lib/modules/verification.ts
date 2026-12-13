import type { Binding, HostCall } from "../extensions/contracts";
import { createRegistry } from "../extensions/registry";
import { createRunner } from "../extensions/runner";
import type { DebugJob } from "../debug/types";

// 扩展只接触摘要和检查编号，不接触用户输入、源码、数据库和浏览器。
const gate: Binding = {
  extension: {
    kind: "check", apiVersion: 1, id: "repair-evidence", capabilities: ["verification"],
    stages: ["afterBuild", "beforeCommit"],
    check(context, { verification: report }) {
      if (!report || context.baseVersionId !== report.baseVersionId ||
          report.candidateDigest !== report.checkedDigest ||
          !report.goals.every(id => report.required.includes(id)) ||
          !report.goals.some(id => report.failedBefore.includes(id)) ||
          !report.required.every(id => report.passedAfter.includes(id))) {
        return { decision: "block", code: "unverified", message: "修复证据与候选不一致" };
      }
      return { decision: "pass", code: "verified", message: "原故障已复现且候选必检通过",
        evidence: report.planDigest + ":" + report.checkedDigest };
    },
  },
  grants: ["verification"], operations: ["iterate"],
  validatePass(result, { verification: report }) {
    return !!report && result.code === "verified" && result.evidence === report.planDigest + ":" + report.candidateDigest &&
      report.required.length === report.passedAfter.length;
  },
};

const runner = createRunner(createRegistry([gate], [
  { operation: "iterate", stage: "afterBuild", ids: ["repair-evidence"] },
  { operation: "iterate", stage: "beforeCommit", ids: ["repair-evidence"] },
]), () => false);

export async function verifyRepair(stage: "afterBuild" | "beforeCommit", host: HostCall,
  job: DebugJob, candidateDigest: string) {
  const plan = job.plan;
  const attempt = job.attempts.at(-1);
  if (!plan || !attempt?.digest) throw new Error("修复证据缺失。");
  const required = plan.checks.filter(c => c.required);
  const report = await runner.runChecks(stage, "iterate", host, {
    verification: {
      baseVersionId: job.baseVersionId, planDigest: plan.digest, candidateDigest, checkedDigest: attempt.digest,
      required: required.map(c => c.id), goals: required.filter(c => c.role === "goal").map(c => c.id),
      failedBefore: (job.baseline ?? []).filter(c => c.status === "failed").map(c => c.id),
      passedAfter: attempt.checks.filter(c => c.status === "passed").map(c => c.id),
    },
  });
  if (!report.ok || report.steps.length !== 1) throw new Error("修复证据检查未通过。");
}
