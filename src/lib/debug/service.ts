import * as core from "../store";
import { llmModel } from "../llm";
import { buildProject, type BuildArtifact } from "../builder";
import { generateApp } from "../codegen";
import { reviseWithLlm, DataPlanFailure } from "../revise";
import { constrainRevision } from "../dialogue";
import { projectContext, currentDraft } from "../context/project";
import { clean } from "../context/policy";
import { reviewCandidate } from "../orchestrator";
import { verifyRepair } from "../modules/verification";
import { runChecks } from "../qa/debug";
import { buildWeb, webFiles } from "../web/build";
import { debugWeb, generationIssue, verifyCandidate } from "../web/engine";
import { WebFailure } from "../web/model";
import { buildPlan, validPlan } from "./plan";
import { repeatsPlan } from "./intent";
import { repairInstruction } from "./memory";
import { checkpoint, DebugError, getJob, limits, type Command, type Ticket } from "./store";
import type { Project, Spec } from "../types";
import type { DebugAttempt, DebugJob, DebugPlan, Observation } from "./types";

const workers = new Map<string, AbortController>();
export function abortDebug(id: string) { workers.get(id)?.abort(); }

export function constrainDebugRevision(before: Spec, after: Spec, prompt: string) {
  // 复现中“点击新增…”是操作控件。只剔除操作动词，保留模块名以及后文真正的字段修改要求。
  const scope = prompt.replace(/(?:点击|单击|双击|点按|轻触|按下|点)\s*[「“"'《【]?\s*(?:新增|增加|添加|加上|删除|移除|去掉|删掉)/g, "操作");
  const spec = constrainRevision(before, after, scope);
  // 不允许靠删掉旧记录的字段、替换模块或重写基础运行时绕开复现。
  if (!spec || spec.web || before.collections.some(group => {
    const next = spec.collections.find(c => c.name === group.name);
    return !next || group.fields.some(f => !next.fields.some(n => n.name === f.name && n.type === f.type));
  })) throw new DebugError(422, "修改超出数据结构的安全范围，请人工核对平台运行时和字段定义。");
  return spec;
}

async function proposeFix(project: Project, instruction: string, prompt: string, signal: AbortSignal) {
  const before = project.spec!;
  if (before.web) return debugWeb(project, instruction, prompt, signal);
  const revision = await reviseWithLlm(before, instruction, projectContext(project, prompt));
  signal.throwIfAborted();
  return constrainDebugRevision(before, revision.spec, prompt);
}

// 将返回结果与冻结的断言逐一配对。重复、缺项、无观测值和未知状态都不能签发通过证据。
function normalize(plan: DebugPlan, rows: Observation[]): Observation[] {
  const expected = new Set(plan.checks.map(c => c.id));
  const malformed = !Array.isArray(rows) || rows.some(r => !expected.has(r?.id));
  return plan.checks.map(c => {
    const matches = malformed ? [] : rows.filter(o => o.id === c.id);
    const row = matches[0];
    if (matches.length !== 1 || !["failed", "passed", "skipped", "needs_review"].includes(row?.status) ||
        ![row.expected, row.actual, row.detail].every(s => typeof s === "string") ||
        !row.expected.trim() || !row.actual.trim()) {
      return { id: c.id, status: "needs_review", expected: c.title, actual: "没有可靠观测", detail: "证据缺失、重复或无效。" };
    }
    return { id: c.id, status: row.status, expected: clean(row.expected).slice(0, 200),
      actual: clean(row.actual).slice(0, 200), detail: clean(row.detail).slice(0, 240) };
  });
}

export function assess(plan: DebugPlan, checks: Observation[], baseline: boolean) {
  const required = plan.checks.filter(c => c.required && (!baseline || c.role === "goal"));
  const result = (id: string) => checks.find(c => c.id === id);
  const missing = required.find(c => {
    const row = result(c.id);
    if (row?.status === "failed" || row?.status === "passed") return false;
    // 原版没有启动时，不能证明暂停有效。仅允许同一对象已有确凿的前置失败；
    // 不稳定、缺失、无法定位的其他观测仍阻断。候选连同暂停项全部重测。
    const prefix = "第 " + c.after + " 步 · ";
    const reason = row?.detail?.startsWith(prefix) ? row.detail.slice(prefix.length) : row?.detail;
    if (baseline && c.assert === "stable" && row?.status === "needs_review" &&
        ["停止前尚未证实目标在移动", "暂停前缺少变化证据或初始快照", "整帧静止，无法分辨独立对象"].includes(reason ?? "") &&
        required.some(p => p.target === c.target && p.after < c.after &&
          ["progress", "motion", "direction"].includes(p.assert) && result(p.id)?.status === "failed")) return false;
    return true;
  });
  const failed = required.find(c => result(c.id)?.status === "failed");
  if (!required.length || missing) return "unknown";
  return failed ? "failed" : "passed";
}

function summary(plan: DebugPlan, checks: Observation[]) {
  return plan.checks.filter(c => c.required && checks.some(o => o.id === c.id && o.status !== "passed"))
    .map(c => c.title).join("、").slice(0, 140);
}

const engine = { plan: buildPlan, check: runChecks, revise: proposeFix };

// 仅服务端可提供依赖。HTTP 入口始终使用真实规划、编译与隔离执行器。
export async function runDebug(ticket: Ticket, job: DebugJob, mode: Command["mode"], previous?: DebugJob,
  tools = engine) {
  if (previous && (previous.issueId !== job.issueId || ["cancelled", "superseded"].includes(previous.status))) previous = undefined;
  const { pid, owner, deadline, revision } = ticket;
  const controller = new AbortController();
  const { signal } = controller;
  workers.set(job.id, controller);
  const touch = () => {
    try { checkpoint(ticket); } catch { controller.abort(); }
  };
  const timer = setTimeout(() => { controller.abort(); touch(); }, Math.max(1, deadline - Date.now()));
  const pulse = setInterval(touch, 5000);
  function status(state: DebugJob["status"], message: string, call?: "plan" | "repair") {
    signal.throwIfAborted();
    Object.assign(job, { status: state, message });
    checkpoint(ticket, job, call);
  }
  function finish(state: DebugJob["status"], message: string) {
    Object.assign(job, { status: state, message: clean(message).slice(0, 280), finishedAt: Date.now() });
    checkpoint(ticket, job);
  }
  async function observe(plan: DebugPlan, spec: Spec, artifact: BuildArtifact) {
    signal.throwIfAborted();
    checkpoint(ticket);
    const result = await tools.check({ plan, spec, artifact, signal, timeoutMs: Math.min(limits().check, deadline - Date.now()) });
    signal.throwIfAborted();
    checkpoint(ticket);
    if (!validPlan(plan)) throw new core.StaleReview();
    return normalize(plan, result);
  }
  try {
    const project = core.ownedProject(owner, pid);
    if (!project?.spec || project.draftVersionId !== job.baseVersionId) throw new core.StaleReview();
    const { version } = currentDraft(project);
    const base = core.getArtifact(pid, version.artifactHash);
    if (!base || !!base.web !== !!version.spec.web || base.hash !== core.digest(JSON.stringify(version.files)) ||
        JSON.stringify(project.spec) !== JSON.stringify(version.spec))
      return finish("needs_review", "基准版本与实际产物无法核对，请重新加载草稿。");
    const reuse = previous?.baseVersionId === version.id && previous.plan && validPlan(previous.plan) &&
      repeatsPlan(job.prompt, previous.prompt);
    status("planning", "正在确定复现步骤与保留项。", reuse ? undefined : "plan");
    let plan: DebugPlan;
    try { plan = await tools.plan(project, job.prompt, previous, signal); }
    catch (err) {
      signal.throwIfAborted();
      return finish("needs_review", err instanceof Error ? err.message : "请补充操作与预期结果。");
    }
    if (!validPlan(plan)) return finish("needs_review", "计划缺少有效的操作或断言，未修改草稿。");
    job.plan = plan;
    status("reproducing", "正在隔离环境复现原版行为。");
    job.baseline = await observe(plan, version.spec, base);
    const initial = assess(plan, job.baseline, true);
    if (initial === "passed") return finish("not_reproduced", "原版已满足目标。请核对预览版本和实际操作条件。");
    if (initial === "unknown") return finish("needs_review", "未能可靠观测原版行为，未生成修改。");
    if (mode === "reproduce" || !limits().repairs)
      return finish("needs_review", "已复现目标故障。本次仅复现，未生成修改。");
    const seen = new Set(previous?.attempts.map(a => a.digest).filter(Boolean));
    const cause = summary(plan, job.baseline);
    for (let round = 1; round <= limits().repairs; round++) {
      const last = job.attempts.at(-1);
      const instruction = repairInstruction({ ...job, attempts: [...(previous?.attempts ?? []), ...job.attempts] });
      const attempt: DebugAttempt = { round, cause: last ? "根据上一轮结果重新定位：" + last.result :
        "原版未满足：" + cause, change: "尚未生成候选", result: "正在生成", checks: [] };
      job.attempts.push(attempt);
      status("repairing", "正在依据原稿和实测证据生成第 " + round + " 轮候选。", "repair");
      try {
        const spec = await tools.revise(project, instruction, job.prompt, signal);
        signal.throwIfAborted();
        checkpoint(ticket);
        if (!!spec.web !== !!project.spec.web || spec.web?.kind !== project.spec.web?.kind)
          throw new DebugError(422, "候选改变了应用类型，已拒绝。");
        const files = spec.web ? webFiles(spec.web) : generateApp(spec);
        const hash = core.digest(JSON.stringify(files));
        attempt.digest = hash;
        attempt.change = Object.keys(files).filter(f => files[f] !== version.files[f]).join("、").slice(0, 160);
        if (!attempt.change || hash === base.hash || seen.has(hash)) {
          attempt.result = hash === base.hash || !attempt.change ? "没有代码差异" : "候选与已有尝试重复";
          return finish("failed", attempt.result + "，已停止重试，草稿保持不变。");
        }
        seen.add(hash);
        status("checking", "正在编译候选并按原计划检查目标和保留项。");
        const artifact = await (spec.web ? buildWeb(files) : buildProject(files));
        signal.throwIfAborted();
        checkpoint(ticket);
        if (artifact.js === base.js && artifact.css === base.css && spec.accent === version.spec.accent) {
          attempt.result = "可运行产物没有变化";
          return finish("failed", attempt.result + "，保留原稿。");
        }
        const diff = await reviewCandidate(project, spec, revision);
        if (!diff.changes.length || diff.conflicts?.length)
          throw new DebugError(409, "候选没有有效差异或与保护规则冲突，已保留原稿。");
        attempt.checks = await observe(plan, spec, artifact);
        const result = assess(plan, attempt.checks, false);
        if (result === "unknown") {
          attempt.result = "必检项无法核对：" + summary(plan, attempt.checks);
          return finish("needs_review", attempt.result);
        }
        if (result === "passed") {
          await verifyRepair("afterBuild", { projectId: pid, baseVersionId: version.id, requestId: job.id,
            deadlineAt: deadline, signal }, job, artifact.hash);
          if (spec.web) await verifyCandidate(version.spec.web!, spec.web, job.prompt, artifact, project.prompt);
          attempt.result = "目标与全部必检项均已通过";
          status("checking", "正在核对提案基线与通过证据。");
          core.saveReview(pid, { ...diff, spec, debugJobId: job.id, baseVersionId: version.id, model: llmModel(),
            source: "llm", prompt: job.prompt, preparationMs: Date.now() - job.startedAt },
            undefined, ticket.preparation, undefined, { owner, job, files, artifact });
          return;
        }
        attempt.result = "复测仍失败：" + summary(plan, attempt.checks);
      } catch (err) {
        signal.throwIfAborted();
        const issue = generationIssue(err);
        if (!issue) throw err;
        attempt.result = clean(issue.message).slice(0, 180);
        if (issue.code === "compiler" || issue.code === "timeout") return finish("needs_review", attempt.result);
      }
      checkpoint(ticket, job);
    }
    finish("failed", "候选未通过复测，已停止自动修复。未产生新版本。");
  } catch (err) {
    // 取消或失租的终态由存储层持有，其他 409（如保护冲突）仍须立即收尾并释放名额。
    if (signal.aborted || getJob(ticket, job.id)?.finishedAt) return;
    const state = err instanceof core.StaleReview || err instanceof core.ProtectionError ? "superseded" :
      err instanceof DebugError ? "needs_review" : "failed";
    const message = err instanceof DebugError || err instanceof WebFailure || err instanceof DataPlanFailure ||
      err instanceof core.ProtectionError || err instanceof core.StaleReview ? err.message : "调试中断，未能验证候选。";
    const last = job.attempts.at(-1);
    if (last) last.result = clean(message).slice(0, 180);
    finish(state, message);
  } finally {
    clearTimeout(timer);
    clearInterval(pulse);
    workers.delete(job.id);
  }
}
