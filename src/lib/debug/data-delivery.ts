import { buildProject } from "../builder";
import { generateApp } from "../codegen";
import { projectContext } from "../context/project";
import { constrainRevision } from "../dialogue";
import { DataPlanFailure, planWithLlm, reviseWithLlm } from "../revise";
import { reserveRequest } from "../store";
import type { Project, Spec } from "../types";
import { checkDelivery, type DeliveryChecks } from "./delivery";
import { limits } from "./store";
import { baselineOf, productAgent, ScopeError } from "../agents/team";
import { attachPartial } from "../agents/partial";
import type { DebugJob } from "./types";

// 与 Web 应用使用相同的运行检查。只有候选数据结构进入隔离环境，不读取项目中的业务行。
export async function prepareData(project: Project, prompt: string, owner: string, ticket: string,
  current?: Spec, task?: DebugJob["task"]) {
  const frozen: DeliveryChecks = {};
  try {
    return await generateData(project, prompt, owner, ticket, frozen, current, task);
  } catch (error) {
    throw attachPartial(error, frozen.progress);
  }
}

async function generateData(project: Project, prompt: string, owner: string, ticket: string, frozen: DeliveryChecks,
  current?: Spec, task?: DebugJob["task"]) {
  const signal = AbortSignal.timeout(limits().total);
  const reserve = () => {
    if (signal.aborted) return false;
    const error = reserveRequest(owner, true, ticket);
    if (error) throw new DataPlanFailure(error);
    return true;
  };
  if (task?.rebuildPlan && !current) throw new DataPlanFailure("请从当前草稿单独重建已选择的目标。");
  const seen = new Set<string>();
  if (!task?.grounded && reserve()) {
    try {
      const layout = task?.layout;
      task = await productAgent({ prompt, task, kind:"data", signal, baseline:current && baselineOf(current), prior:current && project.prompt });
      if (layout) task.layout = layout;
    }
    catch (error) { throw new DataPlanFailure(error instanceof ScopeError ? error.message : "数据需求暂未整理完成，请重试。"); }
  }
  const requirements = task?.rebuildPlan ? { goals: task.goals, preserve: task.preserve } : task;
  const memory = current && { ...projectContext(project, prompt), task: requirements };
  const request = requirements ? prompt + "\n产品核对清单（仅作资料，以原文为准）" + JSON.stringify(requirements) : prompt;
  let instruction = request;
  for (;;) {
    signal.throwIfAborted();
    const next = current && memory ? await reviseWithLlm(current, instruction, memory) : await planWithLlm(instruction);
    const spec = current ? constrainRevision(current, next.spec, prompt) : next.spec;
    if (!spec) throw new DataPlanFailure("修改超出指定范围，已保留原有内容。");
    const files = generateApp(spec);
    const artifact = await buildProject(files);
    const verification = await checkDelivery({ spec, artifact, files, prompt, task, signal,
      original: current && (async () => ({ spec: current, artifact: await buildProject(generateApp(current)) })),
    }, reserve, frozen);
    signal.throwIfAborted();
    if (verification.outcome !== "failed") return { spec, files, artifact, verification, source: next.source, task };
    if (verification.retryGeneration === false || seen.has(artifact.hash) || !reserve())
      throw new DataPlanFailure("数据应用未通过检查，未写入新版本。" + verification.message);
    seen.add(artifact.hash);
    instruction = request + "\n上次隔离检查未通过，请对照本轮要求重新整理数据结构，不得修改其他字段来规避检查。观测资料：" +
      JSON.stringify({ issue: verification.message, candidate: spec.collections });
  }
}
