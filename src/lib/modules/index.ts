import type { CheckStage, HostCall, Operation } from "../extensions/contracts";
import type { Conflict, Rule } from "../protection-types";
import type { Review } from "../review";
import type { Spec } from "../types";
import { analyze, verifyRules } from "./checks";

export { parseRules, conflictsFor, keepProtected } from "./rules";

// 只在事务外使用。宿主仍须在保存、确认和提交时复查基线及统计指纹。
export async function analyzeChange(host: HostCall, before: Spec, after: Spec): Promise<Review> {
  return analyze(host, before, after);
}

export async function checkProtection(
  host: HostCall, operation: Operation, stage: CheckStage, spec: Spec, rules: Rule[],
): Promise<Conflict[]> {
  if (!rules.length) return [];
  if (process.env.ATOMS_DISABLE_PROTECTION === "1") throw new Error("需求保护模块不可用，已阻止本次操作。");
  return verifyRules(host, operation, stage, spec, rules);
}
