import type { CheckStage, HostCall, Operation } from "./extensions/contracts";
import type { Project, Spec } from "./types";
import { checkProtection, parseRules } from "./modules";
import { ProtectionError, protection, changeProtection } from "./store";

export function proposeRules(project: Project, prompt: string, expected?: number) {
  if (!project.spec || project.spec.web || !project.draftVersionId) return null;
  let rules;
  try {
    rules = parseRules(prompt, project.spec);
  } catch (error) {
    throw new ProtectionError(error instanceof Error ? error.message : "无法识别保护目标，请明确模块和字段");
  }
  if (!rules) return null;
  return changeProtection(project.id, expected ?? protection(project.id).revision, {
    action: "propose", baseVersionId: project.draftVersionId, prompt, rules,
  });
}

// 模块只接收候选与规则副本。在事务内再对照修订号，避免异步检查期间规则发生变化。
export async function inspectRules(host: HostCall, operation: Operation, stage: CheckStage, spec: Spec,
  expected?: number) {
  const { rules, revision } = protection(host.projectId);
  if (expected !== undefined && revision !== expected) throw new ProtectionError();
  let conflicts;
  try {
    conflicts = await checkProtection(host, operation, stage, spec, rules);
  } catch {
    throw new ProtectionError("保护检查暂不可用，已阻止本次变更");
  }
  if (conflicts.length && stage !== "afterPlan") {
    throw new ProtectionError("与保护规则冲突，" + conflicts.map(c => c.message).join("、"), conflicts);
  }
  return { ruleRevision: revision, conflicts };
}

export function ruleResponse(error: ProtectionError) {
  return Response.json({ error: error.message, conflicts: error.conflicts }, { status: 409 });
}
