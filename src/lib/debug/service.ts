import * as core from "../store";
import { InvalidModelOutput, ModelHttpError, ModelTimeout, traceStep, llmEnabled, llmModel } from "../llm";
import { buildProject, type BuildArtifact } from "../builder";
import { generateApp } from "../codegen";
import { reviseWithLlm, DataPlanFailure } from "../revise";
import { constrainRevision } from "../dialogue";
import { projectContext, currentDraft } from "../context/project";
import { clean } from "../context/policy";
import { reviewCandidate } from "../orchestrator";
import { verifyRepair } from "../modules/verification";
import { horizontalRegression, inspectPreview, runChecks, runDebugObservation } from "../qa/debug";
import { checkPaint, paintSummary } from "../qa/paint";
import { workbench, viewFacts } from "./workbench";
import { buildWeb, webFiles } from "../web/build";
import { debugWeb, generationIssue, verifyCandidate } from "../web/engine";
import { preferredPatch, WebFailure } from "../web/model";
import { buildPlan, layoutGaps, preservesBaseline, retargetsLayout, ungroundedPageChecks, validPlan, verifyVisualGoal } from "./plan";
import { repeatsPlan } from "./intent";
import { layoutGoal, visualRequest } from "./visual-request";
import { candidateDiff, failedAttempts, repairInstruction } from "./memory";
import { DiagnosisRecovery, baselineDiagnosis, boundedEvidence, refineDiagnosis, normalizeDiagnosis } from "./diagnosis";
import { reviewProgress, reviewSourceFix, reviewUncovered } from "./source-review";
import { productAgent, resolveDispute, ScopeError } from "../agents/team";
import { improves, retain, restoreProgress } from "./progress";
import { debugProgress } from "../agents/partial";
import { sourceObservations } from "./source-observations";
import { repairRange } from "./repair-scope";
import { normalizeClockOrder } from "./clock-order";
import { normalizeFrameContinuity } from "./frame-continuity";
import { projectEvidence } from "./evidence";
import { verifyOffline } from "./replay";
import { replayRecordConstraint } from "./record-replay";
import { checkpoint, DebugError, getJob, limits, type Command, type Ticket } from "./store";
import type { Project, Spec } from "../types";
import type { DebugAttempt, DebugDiagnosis, DebugEvidence, DebugJob, DebugPlan, Observation } from "./types";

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

async function proposeFix(project: Project, instruction: string, prompt: string, signal: AbortSignal,
  working?: Spec, evidence: DebugEvidence[] = [], format?: "literal" | "line" | "css", styleProbe?: { open: string[] },
  task?: DebugJob["task"]) {
  const before = project.spec!;
  if (before.web) return debugWeb(project, instruction, prompt, signal, working?.web,
    repairRange(working?.web?.tsx ?? before.web.tsx, evidence), format, styleProbe, task);
  const memory = { ...projectContext(project, prompt), task };
  const revision = await reviseWithLlm(before, instruction, memory);
  signal.throwIfAborted();
  return constrainDebugRevision(before, revision.spec, prompt);
}

function usefulCandidate(plan: DebugPlan, baseline: Observation[], candidate: Observation[],
  beforeEvidence: DebugEvidence[], afterEvidence: DebugEvidence[]) {
  const actual = (rows: Observation[], id: string) => rows.find(row => row.id === id)?.status;
  if (plan.checks.some(c => c.required && (c.assert === "noError" || actual(baseline, c.id) === "passed") &&
      actual(candidate, c.id) === "failed")) return false;
  if (plan.checks.some(c => c.required && actual(baseline, c.id) === "failed" &&
      actual(candidate, c.id) === "passed")) return true;
  const frames = (evidence: DebugEvidence[], step: number | undefined) => evidence.filter(e => e.code === "frame" && e.step === step)
    .map(e => Number(e.summary.match(/(\d+) 次$/)?.[1]) || 0).reduce((sum, count) => sum + count, 0);
  const start = plan.checks.find(c => c.required && c.role === "goal" && c.assert === "motion")?.after;
  if (start && frames(beforeEvidence, start) === 1 && frames(afterEvidence, start) >= 3 &&
      !afterEvidence.some(e => e.code === "runtime")) return true;
  const codes = afterEvidence.filter(e => e.source === "source").map(e => e.code);
  return afterEvidence.some(e => e.source === "browser" && e.code === "draw" && !!e.step) &&
    beforeEvidence.some(e => e.code === "draw.mount-effect") && !codes.includes("draw.mount-effect") &&
    !afterEvidence.some(e => e.code === "runtime");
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
    // 页面和临时库都必须读回，未保存时列表行并不存在。候选仍须逐项通过两项检查。
    if (baseline && c.assert === "contains" && c.target === "@row" && row?.actual === "未能读取目标" &&
        required.some(p => p.assert === "persisted" && p.after === c.after && p.expected === c.expected &&
          result(p.id)?.status === "failed")) return false;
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

function summary(plan: DebugPlan, checks: Observation[], status: "failed" | "needs_review" = "failed") {
  return plan.checks.filter(c => c.required && checks.some(o => o.id === c.id && o.status === status))
    .map(c => c.title).join("、").slice(0, 140);
}

type Engine = {
  plan: typeof buildPlan;
  check: typeof runChecks;
  collect?: typeof runDebugObservation;
  evidence?: typeof projectEvidence;
  diagnose?: typeof refineDiagnosis;
  alternate?: typeof verifyOffline;
  recordReplay?: typeof replayRecordConstraint;
  revise: typeof proposeFix;
};
const engine: Engine = { plan: buildPlan, check: runChecks, collect: runDebugObservation, evidence: projectEvidence,
  diagnose: refineDiagnosis, alternate: verifyOffline, recordReplay: replayRecordConstraint, revise: proposeFix };

// 仅服务端可提供依赖。HTTP 入口始终使用真实规划、编译与隔离执行器。
export async function runDebug(ticket: Ticket, job: DebugJob, mode: Command["mode"], previous?: DebugJob,
  tools: Engine = engine) {
  if (previous && (previous.issueId !== job.issueId || previous.baseVersionId !== job.baseVersionId ||
      ["cancelled", "superseded"].includes(previous.status))) previous = undefined;
  // 旧验收计划失效后只沿用用户反馈。错误的失败结论和候选摘要不得阻止新计划重新实测。
  if (previous?.plan && !validPlan(previous.plan))
    previous = { ...previous, plan: undefined, baseline: undefined, attempts: [] };
  const { pid, owner, deadline, revision } = ticket;
  const controller = new AbortController();
  const { signal } = controller;
  workers.set(job.id, controller);
  const touch = () => {
    try { checkpoint(ticket); } catch { controller.abort(); }
  };
  const timer = setTimeout(() => { controller.abort(); touch(); }, Math.max(1, deadline - Date.now()));
  const pulse = setInterval(touch, 5000);
  function status(state: DebugJob["status"], message: string, call?: "product" | "plan" | "replan" | "diagnosis" | "repair" | "review") {
    signal.throwIfAborted();
    traceStep("DEBUG", state, { field: call });
    Object.assign(job, { status: state, message });
    checkpoint(ticket, job, call);
  }
  function finish(state: DebugJob["status"], message: string) {
    if (job.diagnosis) job.diagnosis = normalizeDiagnosis(job.diagnosis, true);
    if (state === "failed" || state === "needs_review" || state === "timed_out") job.partial = debugProgress(job);
    Object.assign(job, { status: state, message: clean(message).slice(0, 280), finishedAt: Date.now() });
    checkpoint(ticket, job);
    traceStep("RESULT", state, { count: job.attempts.length, ms: Date.now() - job.startedAt });
  }
  async function observe(plan: DebugPlan, spec: Spec, artifact: BuildArtifact) {
    signal.throwIfAborted();
    checkpoint(ticket);
    const input = { plan, spec, artifact, signal, timeoutMs: Math.min(limits().check, deadline - Date.now()) };
    const started = Date.now();
    const checks = normalize(plan, await tools.check(input));
    for (const row of checks) traceStep("BROWSER", row.status, {
      field: plan.checks.find(c => c.id === row.id)?.assert, ms: Date.now() - started,
    });
    signal.throwIfAborted();
    checkpoint(ticket);
    if (!validPlan(plan)) throw new core.StaleReview();
    let trace: DebugEvidence[] = [];
    const measuredOnly = tools === engine && checks.every((row,i) => row.status === "passed" ||
      (row.status === "failed" && ["grid","layout"].includes(plan.checks[i]?.assert)));
    if (tools.collect && !measuredOnly && checks.some(row => row.status !== "passed") && deadline - Date.now() > 7000) {
      const collected = await tools.collect({ ...input, timeoutMs: Math.min(input.timeoutMs, deadline - Date.now()) });
      signal.throwIfAborted();
      checkpoint(ticket);
      // 探针若改变了可见结果，只保留原始运行的断言，不把探针结果当事实。
      if (checks.every((row, index) => row.status === collected.checks[index]?.status))
        trace = collected.evidence;
    }
    const results = checks.filter(row => row.status === "passed").map((row, i): DebugEvidence => ({
      id: "verified_" + i, source: "verification",
      summary: (plan.checks.find(c => c.id === row.id)?.title ?? "检查项") + "通过。实测：" + row.actual,
    }));
    return { checks, evidence: boundedEvidence([...trace, ...results]) };
  }
  try {
    const project = core.ownedProject(owner, pid);
    if (!project?.spec || project.draftVersionId !== job.baseVersionId) throw new core.StaleReview();
    const { version } = currentDraft(project);
    const base = core.getArtifact(pid, version.artifactHash);
    if (!base || !!base.web !== !!version.spec.web || base.hash !== core.digest(JSON.stringify(version.files)) ||
        JSON.stringify(project.spec) !== JSON.stringify(version.spec))
      return finish("needs_review", "基准版本与实际产物无法核对，请重新加载草稿。");
    const isolated = tools === engine && llmEnabled();
    const input = { spec: version.spec, artifact: base, signal, timeoutMs: limits().check };
    const bench = isolated ? workbench(input, version.files) : undefined;
    if (bench) status("reproducing", "正在打开当前版本，核对首屏、布局与运行记录。");
    const layout = layoutGoal(job.task);
    const visual = visualRequest(job.prompt, layout);
    const first = bench && await inspectPreview({ ...input, viewport: visual?.viewport });
    const context = bench && { tools: bench, task: job.task, preview: first && viewFacts(first), reserve() {
      status("planning", "已取得新的项目证据，正在选择下一步检查。", "replan");
      return true;
    } };
    const projectFacts = [...(first?.evidence ?? []), ...(tools.evidence?.(project, owner, version.id) ?? [])];
    job.diagnosis = baselineDiagnosis(job.prompt, projectFacts, "unverified");
    const reuse = previous?.baseVersionId === version.id && previous.plan && validPlan(previous.plan) &&
      JSON.stringify(layoutGoal(previous.task)) === JSON.stringify(layout) &&
      repeatsPlan(job.prompt, previous.prompt);
    if (isolated && !reuse && !job.task?.grounded && context && mode === "repair") {
      status("planning", "产品经理正在整理实际目标和需要保留的行为。", "product");
      try {
        job.task = context.task = await productAgent({ prompt:job.prompt, task:job.task, prior:previous?.prompt,
          kind:version.spec.web?.kind ?? "data", signal });
        if (layout) job.task.layout = layout;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ScopeError) {
          job.diagnosis.next = error.message;
          return finish("needs_review", error.message + "没有生成修改。");
        }
        return finish("needs_review", "未能核实本轮需求，未修改草稿。");
      }
    }
    status("planning", "正在核对项目证据、复现步骤与保留项。", reuse || (tools === engine && !llmEnabled()) ? undefined : "plan");
    let plan: DebugPlan | undefined;
    let planError = "";
    let replanned = false;
    try { plan = await tools.plan(project, job.prompt, previous, signal, job.diagnosis.evidence, undefined, context); }
    catch (err) {
      signal.throwIfAborted();
      planError = err instanceof Error ? err.message : "请补充操作与预期结果。";
    }
    if (plan && !validPlan(plan)) {
      plan = undefined;
      planError = "计划缺少有效的操作或断言。";
    }
    if (!plan && tools === engine && llmEnabled() && mode === "repair" && deadline - Date.now() > 65000 &&
        /^无法安全复测/.test(planError)) {
      replanned = true;
      status("planning", "首份计划未通过校验，正在重新确定真实可执行的步骤。", "replan");
      try {
        const revised = await tools.plan(project, job.prompt, previous, signal, projectFacts, { reason: planError }, context);
        if (validPlan(revised)) { plan = revised; planError = ""; }
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof Error) planError = err.message;
      }
    }
    if (layout?.size || layout?.fit || layout?.preserveSize) {
      if (!plan) return finish("needs_review", "还没有能核对布局目标的检查方法。已保留草稿。" + planError);
      verifyVisualGoal(plan, job.prompt, layout);
    }
    let observed: DebugEvidence[] = [];
    let initial: ReturnType<typeof assess> = "unknown";
    if (plan) {
      job.plan = plan;
      status("reproducing", "正在隔离环境复现原版行为。");
      const result = await observe(plan, version.spec, base);
      job.baseline = result.checks;
      observed = result.evidence;
      initial = assess(plan, job.baseline, true);
      if (!replanned && isolated && mode === "repair" && initial !== "passed" && deadline - Date.now() > 65000 &&
          job.baseline.some(row => row.status === "needs_review" && row.actual === "操作未完成")) {
        status("planning", "原计划有操作缺少前置条件，正在修正并重新运行原版。", "replan");
        try {
          const revised = await tools.plan(project, job.prompt, previous, signal, [...projectFacts, ...observed],
            { plan, baseline: job.baseline, reason: "有控件未能定位。请核对已提供的实际控件，使用可见原文，避免跨页面的序号。" }, context);
          // 只重置未执行的步骤。原先可测的故障断言必须保留，并在新计划里重新证实。
          const originalGoals = plan.checks.filter(c => c.required &&
            (c.role === "goal" || job.baseline?.some(b => b.id === c.id && b.status === "passed")) &&
            (initial !== "unknown" || job.baseline?.some(b => b.id === c.id && ["failed", "passed"].includes(b.status))));
          if (validPlan(revised) && revised.digest !== plan.digest &&
              originalGoals.every(c => revised.checks.some(r => r.required && r.role === c.role &&
                r.assert === c.assert && r.target === c.target && r.expected === c.expected))) {
            const retried = await observe(revised, version.spec, base);
            const gaps = (rows: Observation[]) => rows.filter(row => row.status === "needs_review").length;
            if (assess(revised, retried.checks, true) === "failed" && gaps(retried.checks) < gaps(job.baseline)) {
              initial = "failed";
              plan = job.plan = revised;
              job.baseline = retried.checks;
              observed = retried.evidence;
            }
          }
        } catch { signal.throwIfAborted(); }
      }
    }
    let reviewPreservation = false;
    if (isolated && mode === "repair" && plan && job.baseline && deadline - Date.now() > 65000) {
      const gaps = layoutGaps(plan, job.baseline);
      if (gaps.some(c => c.assert === "grid" ?
          first?.elements.some(e => e.children >= 2 && (e.display === "grid" || e.collapsedGrid)) : c.target !== "@page")) {
        status("planning", "布局对象无法可靠定位，正在核对目标并重测原稿。", "replan");
        try {
          const revised = await tools.plan(project, job.prompt, previous, signal, projectFacts, {
            plan, baseline: job.baseline,
            reason: "只修正未定位布局项 " + gaps.map(c => c.id).join("、") +
              " 的 target。网格必须选对应容器的 @ref:结构引用，其他用同一对象的语义目标或预览引用。保持 id、指标、步骤、视口和其他检查不变。",
          }, context);
          if (revised.digest !== plan.digest && retargetsLayout(plan, revised, gaps)) {
            const retry = await observe(revised, version.spec, base);
            const resolved = gaps.some(c => retry.checks.some(r => r.id === c.id &&
              (r.status === "passed" || (c.role === "goal" && r.status === "failed"))));
            if (resolved && layoutGaps(revised, retry.checks).length < gaps.length) {
              plan = job.plan = revised;
              job.baseline = retry.checks;
              observed = retry.evidence;
              initial = assess(plan, retry.checks, true);
            }
          }
        } catch { signal.throwIfAborted(); }
      }
    }
    if (isolated && mode === "repair" && plan && job.baseline &&
        plan.steps[0].action === "wait" && layoutGaps(plan, job.baseline).some(c => c.assert === "visible" && c.after === 1)) {
      return finish("needs_review", "原稿首屏无法确认要保留的控件，未按猜测的页面结构修改草稿。");
    }
    if (isolated && mode === "repair" && plan && job.baseline &&
        deadline - Date.now() > 65000) {
      const disputed = ungroundedPageChecks(plan, job.baseline, [job.prompt, previous?.prompt ?? ""]);
      if (disputed.length) {
        status("planning", "部分保留项在原版中也不成立，正在复核检查方法。", "replan");
        try {
          const revised = await tools.plan(project, job.prompt, previous, signal, projectFacts, {
            plan, baseline: job.baseline,
            reason: "仅复核原版不满足的整页文字保留项 " + disputed.map(c => c.id).join("、") +
              "。不能把多处文字拼接成连续字符串。保持原视口、所有步骤、故障目标和其余检查原样。用可实测的保留项替代推测，数据映射另由源码复核。不要输出 digest。",
          }, context);
          if (revised.digest !== plan.digest && preservesBaseline(plan, revised, disputed)) {
            const retry = await observe(revised, version.spec, base);
            if (assess(revised, retry.checks, true) === initial && revised.checks.every(c =>
              c.role !== "regression" || retry.checks.some(row => row.id === c.id && row.status === "passed"))) {
              reviewPreservation = true;
              plan = job.plan = revised;
              job.baseline = retry.checks;
              observed = retry.evidence;
            }
          }
        } catch { signal.throwIfAborted(); }
      }
    }
    const reproduction: DebugDiagnosis["reproduction"] =
      initial === "failed" ? "reproduced" : initial === "passed" ? "not_reproduced" : "unverified";
    const alternateInput = { before: version.spec, feedback: job.prompt, observations: projectFacts, files: version.files };
    const alternate = initial !== "failed" ? await tools.alternate?.(alternateInput) : null;
    const recordBefore = alternate?.checks.some(row => row.status === "failed") && tools.recordReplay
      ? await tools.recordReplay(version.spec, base, alternate.field, signal) : null;
    signal.throwIfAborted();
    const sourceFacts = (initial === "failed" || isolated) ? sourceObservations(version.files, observed) : [];
    const alternateFailed = (tools.recordReplay ? recordBefore : alternate)?.checks.some(row => row.status === "failed");
    const sourceOnly = initial !== "failed" && (!alternateFailed || isolated);
    const missing = !plan ? "当前目标没有可执行的自动检查" :
      initial === "passed" ? "本次浏览器操作未复现反馈" : "浏览器未能可靠测量目标";
    const investigation = { task: job.task, preview: context?.preview, toolResults: bench?.history, visual,
      previousRequest: previous && clean(previous.prompt), priorAttempts: previous && failedAttempts(previous),
      observations: job.baseline, planError };
    job.diagnosis = baselineDiagnosis(job.prompt,
      [...sourceFacts, ...projectFacts, ...(alternate?.evidence ?? []), ...(recordBefore?.evidence ?? []), ...observed],
      reproduction, plan, job.baseline, planError ? "自动检查未覆盖目标，请在预览中核对具体操作。" : undefined);
    const hasAnchor = () => !!job.diagnosis?.findings.some(f => f.evidenceIds.some(id =>
      job.diagnosis?.evidence.some(e => e.id === id && e.source === "source" && e.location)));
    let reason = "";
    let extra: unknown;
    if (tools.diagnose && llmEnabled()) {
      for (let pass = 0; pass < 2; pass++) {
        if (pass && (mode !== "repair" || limits().reproduceOnly || deadline - Date.now() < 5000)) break;
        status("reproducing", pass ? "正在按上次诊断的具体缺口核实证据。" :
          "正在结合运行记录和对应版本源码定位故障。", "diagnosis");
        try {
          job.diagnosis = await tools.diagnose(job.diagnosis, version.files, visual?.request ?? job.prompt, signal,
            investigation, pass ? { reason, extra: { requested: extra, observations: job.baseline } } : undefined);
          if (!sourceOnly || job.diagnosis.scope === "external" || (job.diagnosis.scope === "project" && hasAnchor())) break;
          reason = hasAnchor() ? "尚未确认能否由项目内代码解决，请明确 scope。" :
            "没有匹配到可验证的源码位置，请缩短引用并确保它在对应文件中唯一。";
          traceStep("RECOVERY", hasAnchor() ? "need_scope" : "need_source");
        } catch (error) {
          signal.throwIfAborted();
          const action = error instanceof DiagnosisRecovery ? error.action : undefined;
          if (action?.tool === "clarify") {
            job.diagnosis.next = clean(action.question);
            traceStep("RECOVERY", "clarify");
            return finish("needs_review", "需要确认一项条件。 " + job.diagnosis.next);
          }
          if (action && !pass && bench && mode === "repair" && await bench.execute(action)) {
            extra = bench.history.at(-1);
            reason = "已执行你申请的只读检查，请根据结果核实原因和源码。";
            traceStep("RECOVERY", "new_observation", { field: action.tool });
            continue;
          }
          reason = error instanceof DiagnosisRecovery ? error.message :
            error instanceof ModelTimeout ? "诊断请求超时" :
            error instanceof InvalidModelOutput ? "诊断响应不是有效 JSON" :
            error instanceof ModelHttpError ? "诊断服务返回 HTTP " + error.statusCode : "未能取得有效诊断结果";
          traceStep("RECOVERY", action ? "tool_unavailable" : "diagnosis_rejected");
          if (error instanceof ModelHttpError && error.statusCode < 500) break;
        }
      }
    }
    const anchored = hasAnchor();
    traceStep("REPAIR_GATE", sourceOnly ? anchored ? "anchored" : "no_source_anchor" : "observed_failure",
      { field: job.diagnosis.scope ?? "missing_scope" });
    if (job.diagnosis.scope === "external")
      return finish("needs_review", "最终效果依赖项目以外的设备或服务。当前只能调整应用内部行为，未生成修改。");
    if (sourceOnly && ((isolated && job.diagnosis.scope !== "project") || mode === "reproduce" ||
        limits().reproduceOnly || !anchored)) {
      const fact = job.baseline?.find(row => row.status === "needs_review")?.actual;
      const next = job.diagnosis.next && job.diagnosis.next !== planError
        && !planError ? job.diagnosis.next : "如果问题只在特定页面或设备出现，可以告诉我你当时看到的内容。";
      job.diagnosis.next = next;
      return finish(initial === "passed" && (!isolated || job.diagnosis.scope === "project") ? "not_reproduced" : "needs_review",
        [missing, fact, reason || (anchored ? "仅完成源码分析" : "源码证据不足"), "未修改原稿。"].filter(Boolean).join("。"));
    }
    if (mode === "reproduce" || limits().reproduceOnly)
      return finish("needs_review", alternateFailed ? "独立检查已复现部分故障。仅复现模式未修改草稿。" : "已复现目标故障。本次仅复现，未生成修改。");
    if (sourceOnly) delete job.diagnosis.next;
    const primary = visual?.viewport ?? "desktop";
    const secondary = primary === "mobile" ? "desktop" : "mobile";
    const checkWidth = bench && (visual?.size || plan?.checks.some(c => c.assert === "layout" || c.assert === "grid")) &&
      !(layout ? layout.allowOverflowX : /允许横向滚动|允许左右滚动|需要水平滚动|横向溢出允许/.test(visual?.request ?? job.prompt));
    const otherBase = checkWidth ? await inspectPreview({ ...input, viewport: secondary }) : undefined;
    const seen = new Set(previous?.plan?.digest === plan?.digest
      ? previous?.attempts.map(a => a.digest).filter(Boolean) : []);
    const cause = sourceOnly ? missing : plan && job.baseline ? summary(plan, job.baseline) : "独立检查发现目标异常";
    const saved = isolated && reuse && previous && plan && !sourceOnly ? restoreProgress(ticket,previous,plan) : undefined;
    let best = saved?.prior;
    let bestSpec = saved?.spec;
    let working: Spec | undefined = bestSpec;
    if (saved) traceStep("RECOVERY","checkpoint_restored");
    const locations = job.diagnosis.evidence.flatMap(e => e.source === "source" && e.location ? [e.location.file] : []);
    let format: "literal" | "line" | undefined = project.spec.web?.tsx.includes("\n") && locations.length &&
      locations.every(f => f.endsWith(".tsx")) && !repairRange(project.spec.web.tsx, sourceFacts) ? "line" : undefined;
    if (project.spec.web?.css && plan?.checks.some(c => ["grid","layout"].includes(c.assert) && c.role === "goal"))
      format = "literal";
    const collapsedLayout = first?.evidence.some(e => e.code === "preview.collapsed_grid") &&
      initial === "failed" && plan?.checks.every(c => c.role === "goal" ? c.assert === "grid" :
        job.baseline?.some(r => r.id === c.id && r.status === "passed"));
    let repeated = 0;
    // 只停止无进展的尝试。一个新假设可以继续验证，不按模型调用次数截断。
    const failures = new Set<string>();
    const disputedRequirements = new Set<string>();
    let rejectedStyles: string | undefined;
    for (let round = 1; ; round++) {
      signal.throwIfAborted();
      const last = job.attempts.at(-1);
      if (last) {
        const fingerprint = JSON.stringify([last.result.replace(/。下一轮请.*$/, ""), last.checks.map(c => {
          const rule = plan?.checks.find(r => r.id === c.id);
          // With no pixel target, a different box size alone cannot establish progress on grid geometry.
          const actual = rule?.assert === "grid" && !rule.expected?.includes("@")
            ? c.actual.replace(/\d+×\d+ px/g, "尺寸") : c.actual;
          return [c.id, c.status, actual];
        })]);
        if (failures.has(fingerprint)) {
          if (plan && job.baseline && last.checks.length) {
            const disputed = ungroundedPageChecks(plan, job.baseline, [job.prompt, previous?.prompt ?? ""]);
            const gaps = layoutGaps(plan, last.checks);
            const unresolved = [...gaps, ...disputed.filter(c => last.checks.some(o => o.id === c.id && o.status === "failed"))];
            if (unresolved.length)
              return finish("needs_review", "复核发现以下检查缺少可靠依据，已停止自动修改并保留草稿。" +
                unresolved.map(c => c.title).join("、"));
          }
          traceStep("RECOVERY", "repeated_failure");
          const observed = last.checks.find(c => c.status === "failed")?.actual;
          return finish("failed", "不同尝试出现相同失败，已停止重复修改。草稿未变。" +
            (observed ? "最近实测：" + observed : ""));
        }
        failures.add(fingerprint);
      }
      const instruction = repairInstruction({ ...job, attempts: [...(previous?.attempts ?? []), ...job.attempts] }, !!working) +
        (best && working === bestSpec ? "\n当前基于已验证进展的版本，保留通过的目标，结合最新失败记录继续。该基准的检查：" +
          JSON.stringify(best.checks.map(c=>[c.id,c.status,c.actual])) : "") +
        (previous ? "\n同一问题的前次反馈（与本轮冲突时以本轮为准）：" + clean(previous.prompt) : "");
      const attempt: DebugAttempt = { round, cause: last ? "根据上一轮结果重新定位：" + last.result :
        sourceOnly ? missing : "原版未满足：" + cause, change: "尚未生成候选", result: "正在生成", checks: [] };
      job.attempts.push(attempt);
      status("repairing", "正在依据原稿和实测证据生成第 " + round + " 轮候选。", "repair");
      try {
        const styleProbe = { open: [] as string[] };
        // Try the narrowest edit matching the model's measured goals first. Reopen component edits if it fails.
        const retryStyles = round === 2 && rejectedStyles && (last?.evidence?.some(e => e.code === "preview.collapsed_grid") ||
          last?.checks.some(r => r.status === "failed" && plan?.checks.some(c => c.id === r.id && c.assert === "grid")));
        const method = !working && collapsedLayout && (round === 1 || retryStyles) ? "css" : format;
        const inputPrompt = method === "css" ? JSON.stringify({
          checks: plan?.checks.filter(c => c.role === "goal").map(c => c.expected),
          baseline: job.baseline?.map(c => c.actual), rejected: last?.result,
          measurements: last?.checks.map(c => c.actual), rejectedStyles,
        }) : instruction;
        traceStep("REPAIR", "edit_method", { field: method ?? "auto" });
        let spec = await tools.revise(project, inputPrompt, job.prompt, signal, working,
          working ? (last?.evidence ?? []) : sourceFacts, method, styleProbe, job.task);
        signal.throwIfAborted();
        checkpoint(ticket);
        if (method === "css" && spec.web && project.spec.web)
          rejectedStyles = spec.web.css.slice(project.spec.web.css.length).trim().slice(0, 5000);
        if (!!spec.web !== !!project.spec.web || spec.web?.kind !== project.spec.web?.kind)
          throw new DebugError(422, "候选改变了应用类型，已拒绝。");
        let normalized: DebugEvidence[] = [];
        if (spec.web && sourceFacts.some(e => e.code === "frame.unused-elapsed" || e.code === "frame.premature-clock-reset")) {
          const adjusted = normalizeClockOrder(spec.web.tsx);
          if (adjusted.fixes) {
            spec = { ...spec, web: { ...spec.web, tsx: adjusted.source } };
            normalized = [{ id: "clock_order", source: "verification", code: "patch.clock-order",
              summary: "已纠正候选在间隔判断前更新时间基准的顺序，运行结果仍须复测。" }];
          }
        }
        if (spec.web && sourceFacts.some(e => e.code === "frame.no-direct-reschedule")) {
          const firstPaint = observed.some(e => e.source === "browser" && e.code === "draw" && e.step === 0);
          const adjusted = normalizeFrameContinuity(spec.web.tsx, firstPaint);
          if (adjusted.fixes) {
            spec = { ...spec, web: { ...spec.web, tsx: adjusted.source } };
            normalized.push({ id: "frame_continuity", source: "verification", code: "patch.frame-continuity",
              summary: "已修正候选可确认的帧调度或绘制衔接。行为仍须复测。" });
          }
        }
        const files = spec.web ? webFiles(spec.web) : generateApp(spec);
        const hash = core.digest(JSON.stringify(files));
        attempt.digest = hash;
        attempt.change = Object.keys(files).filter(f => files[f] !== version.files[f]).join("、").slice(0, 160);
        attempt.diff = candidateDiff(version.files, files);
        if (!attempt.change || hash === base.hash || seen.has(hash)) {
          attempt.result = hash === base.hash || !attempt.change ? "没有代码差异" : "候选与已有尝试重复";
          if (isolated && ++repeated < 2) {
            working = bestSpec;
            attempt.result += "。请换一个方向检查触发逻辑、组件层级和样式。";
            checkpoint(ticket, job);
            continue;
          }
          return finish("failed", attempt.result + "，已停止重试，草稿保持不变。");
        }
        repeated = 0;
        seen.add(hash);
        status("checking", sourceOnly ? "正在编译候选并复核源码差异。" : "正在编译候选并按原计划检查目标和保留项。");
        const artifact = await (spec.web ? buildWeb(files) : buildProject(files));
        signal.throwIfAborted();
        checkpoint(ticket);
        if (artifact.hash !== hash) throw new core.StaleReview();
        if (artifact.js === base.js && artifact.css === base.css && spec.accent === version.spec.accent) {
          attempt.result = "可运行产物没有变化";
          return finish("failed", attempt.result + "，保留原稿。");
        }
        const diff = await reviewCandidate(project, spec, revision);
        if (!diff.changes.length || diff.conflicts?.length)
          throw new DebugError(409, "候选没有有效差异或与保护规则冲突，已保留原稿。");
        const previewInput = { ...input, artifact, spec };
        const [current, other] = await Promise.all([
          bench && inspectPreview({ ...previewInput, viewport: primary }),
          otherBase && inspectPreview({ ...previewInput, viewport: secondary }),
        ]);
        signal.throwIfAborted();
        const measured = bench && await bench.recheck(previewInput);
        const runtime = current?.evidence ?? [];
        // 同一首屏新增的文档横向溢出需要修复。长页面纵向滚动只在明确要求时核对。
        if (measured && current && other && otherBase) {
          measured.evidence.push(...other.evidence);
          for (const row of [horizontalRegression(primary, first, current), horizontalRegression(secondary, otherBase, other)]) {
            if (row) measured.checks.push(row);
          }
        }
        if (measured && spec.web && version.spec.web && spec.web.css.startsWith(version.spec.web.css)) {
          const paint = await checkPaint(input, previewInput, job.prompt, styleProbe.open, signal);
          for (const row of paint) measured.evidence.push({ id: row.id, source: "browser", code: "preview.paint",
            summary: paintSummary([row]) });
          if (sourceOnly || paint.some(row => row.status === "failed")) measured.checks.push(...paint);
        }
        const collapse = current?.evidence.find(e => e.code === "preview.collapsed_grid");
        if (collapse && measured) measured.checks.push({ id: collapse.id, expected: "网格具有实际尺寸",
          status: "failed", actual: collapse.summary, detail: "布局模板未生效" });
        if (current?.status === "failed" || measured?.checks.some(c => c.status === "failed")) {
          attempt.evidence = boundedEvidence([...runtime, ...(measured?.evidence ?? [])]);
          attempt.checks = measured?.checks ?? [];
          attempt.result = current?.status === "failed" ? "当前候选运行异常：" + current.summary :
            "页面测量未达标：" + attempt.checks.filter(c => c.status === "failed")
              .map(c => c.expected + " 实际 " + c.actual).join("、");
          checkpoint(ticket, job);
          continue;
        }
        if (sourceOnly) {
          let extra: DebugEvidence[] = [];
          if (alternateFailed) {
            const shape = await tools.alternate?.({ ...alternateInput, after: spec, candidateFiles: files });
            const outcome = tools.recordReplay && shape?.checks.every(row => row.status === "passed")
              ? await tools.recordReplay(spec, artifact, shape.field, signal) : shape;
            attempt.checks = outcome?.checks ?? [];
            extra = outcome?.evidence ?? [];
            if (!outcome || !outcome.checks.length || outcome.checks.some(row => row.status !== "passed")) {
              attempt.result = "数据规则与隔离记录读回未通过";
              checkpoint(ticket, job);
              continue;
            }
          }
          attempt.checks.push(...(measured?.checks ?? []));
          attempt.evidence = boundedEvidence([...extra, ...runtime, ...(measured?.evidence ?? [])]);
          if (plan) {
            const checked = await observe(plan, spec, artifact);
            attempt.checks.push(...checked.checks);
            attempt.evidence = boundedEvidence([...attempt.evidence, ...checked.evidence]);
            if (checked.checks.some(c => c.status === "failed")) {
              attempt.result = "候选存在实测失败：" + summary(plan, attempt.checks);
              checkpoint(ticket, job);
              continue;
            }
          }
          status("checking", "正在复核原始需求与候选实现，检查是否遗漏相关改动。", "review");
          let review = await reviewSourceFix(job, files, signal, current && viewFacts(current));
          signal.throwIfAborted();
          if (!review) {
            status("checking", "复核格式无效，正在复查同一份候选。", "review");
            review = await reviewSourceFix(job, files, signal, current && viewFacts(current),
              "上轮未返回有效结构。只输出 accept 布尔值和 feedback 简短文字。");
          }
          if (review && !review.accept && !attempt.checks.some(c => c.status === "failed")) {
            status("checking", "产品经理正在对照原始要求复核测试异议。", "product");
            const decision = await resolveDispute(job,review.feedback,signal);
            if (decision.required) {
              const { requirement, key } = reviewProgress(job.task, decision.quote ?? "", attempt.checks);
              if (disputedRequirements.has(key)) {
                traceStep("SOURCE_REVIEW", "no_new_evidence");
                attempt.result = review.feedback;
                return finish("needs_review", "复核仍未确认「" + requirement.slice(0, 70) +
                  "」，没有新的实测证据。已停止重复修改，保留原稿。" + review.feedback);
              }
              disputedRequirements.add(key);
              review.feedback = decision.reason + "。" + review.feedback;
            } else {
              status("checking", "测试人员正在按已确认的范围重新检查。", "review");
              review = await reviewSourceFix(job, files, signal, current && viewFacts(current),
                "产品复核发现额外要求：" + decision.reason + "。原异议：" + review.feedback);
              if (review && !review.accept) {
                traceStep("SOURCE_REVIEW", "scope_disputed");
                attempt.result = review.feedback;
                return finish("needs_review", "复核对修改范围仍有分歧，未按未经确认的要求继续改动。" + review.feedback);
              }
            }
            signal.throwIfAborted();
          }
          if (!review) {
            attempt.result = "复核未返回有效结论，不能据此判定候选有误。";
            return finish("needs_review", attempt.result + "未继续修改，保留原稿。");
          }
          if (!review.accept) {
            attempt.result = review.feedback;
            checkpoint(ticket, job);
            continue;
          }
          job.manualReview = "自动检查尚未覆盖全部反馈。已通过构建和源码复核" + (current?.ready ? "，已加载最新预览" : "，运行效果未核实") + "。请试用后决定是否应用。";
          job.diagnosis.next = review.feedback;
          attempt.result = "已生成试用候选，实际效果待你确认";
          status("checking", job.manualReview);
          core.saveReview(pid, { ...diff, spec, debugJobId: job.id, manualReview: job.manualReview,
            baseVersionId: version.id, model: llmModel("REPAIR"), source: "llm", prompt: job.prompt,
            preparationMs: Date.now() - job.startedAt }, undefined, ticket.preparation, undefined,
            { owner, job, files, artifact });
          return;
        }
        if (alternateFailed) {
          const shape = await tools.alternate?.({ ...alternateInput, after: spec, candidateFiles: files });
          const replay = tools.recordReplay && shape?.checks.every(row => row.status === "passed")
            ? await tools.recordReplay(spec, artifact, shape.field, signal) : shape;
          signal.throwIfAborted();
          attempt.checks = replay?.checks ?? [];
          attempt.evidence = boundedEvidence([...(shape?.evidence ?? []), ...(replay?.evidence ?? [])]);
          const required = alternate!.checks.filter(row => row.status === "failed").map(row => row.id);
          const verified = required.every(id => attempt.checks.find(row => row.id === id)?.status === "passed");
          if (verified) {
            attempt.result = "独立检查已通过，完整用户操作仍待复测";
            return finish("needs_review", "已验证故障相关的底层行为。完整用户操作未验证，未生成可确认版本。");
          }
          attempt.result = replay ? "独立复验仍有未通过项" : "未取得可比较的独立复验结果";
          if (!replay) return finish("needs_review", attempt.result);
          checkpoint(ticket, job);
          continue;
        }
        if (!plan) throw new DebugError(422, "缺少可以复测的验收计划。");
        let resultRows = await observe(plan, spec, artifact);
        // A missing locator is not a defect in the generated source. Re-plan only
        // the unresolved measurements and compare both artifacts using the same method.
        if (isolated && context && job.baseline && current?.ready && deadline - Date.now() > 65000 &&
            !resultRows.checks.some(row => row.status === "failed")) {
          const gaps = layoutGaps(plan, resultRows.checks).filter(c => c.assert === "grid" || (c.assert === "layout" && c.target !== "@page"));
          if (gaps.length) {
            status("checking", "正在修正无法定位的检查项，沿用当前候选核对原稿和修改结果。", "replan");
            try {
              const revised = await tools.plan(project, job.prompt, previous, signal, projectFacts, {
                plan, baseline: job.baseline, reason: "候选已有产物。只修正无法定位项 " + gaps.map(c => c.id).join("、") +
                  " 的 target，选原稿与候选中都能唯一确定的同一元素。保留所有编号、角色、要求、时机和步骤。",
              }, { ...context, preview: viewFacts(current) });
              if (revised.digest !== plan.digest && retargetsLayout(plan, revised, gaps)) {
                verifyVisualGoal(revised, job.prompt, layout);
                const before = await observe(revised, version.spec, base);
                const matches = job.baseline.every(row => before.checks.some(r =>
                  r.id === row.id && r.status === row.status));
                if (matches && assess(revised, before.checks, true) === "failed") {
                  const replay = await observe(revised, spec, artifact);
                  if (layoutGaps(revised, replay.checks).length < gaps.length) {
                    normalized.push({ id: "method_update", source: "verification", code: "method.retarget",
                      summary: "同一候选已按新定位复测。检查依据 " + plan.digest.slice(0, 12) + " → " + revised.digest.slice(0, 12) });
                    plan = job.plan = revised;
                    job.baseline = before.checks;
                    resultRows = replay;
                  }
                }
              }
            } catch { signal.throwIfAborted(); }
          }
        }
        attempt.checks = resultRows.checks;
        const result = assess(plan, attempt.checks, false);
        const candidateFacts = result === "passed" ? [] : sourceObservations(files, resultRows.evidence)
          .map(row => ({ ...row, id: "candidate_" + row.id }));
        attempt.evidence = boundedEvidence([...candidateFacts, ...normalized, ...resultRows.evidence, ...runtime,
          ...(measured?.evidence ?? [])]);
        if (spec.web && result !== "passed") {
          const useful = usefulCandidate(plan, job.baseline ?? [], attempt.checks,
            [...sourceFacts, ...observed], attempt.evidence);
          if (isolated && useful && improves(plan,best,attempt) && retain(ticket,job,attempt,spec)) {
            job.bestRound = attempt.round;
            best = attempt;
            bestSpec = spec;
            traceStep("RECOVERY","checkpoint_saved",{count:attempt.round});
          }
          working = bestSpec ?? (useful ? spec : undefined);
          if (bestSpec && best !== attempt) traceStep("RECOVERY","checkpoint_restored");
        }
        if (result === "unknown") {
          const runtimeFailed = plan.checks.some(c => c.assert === "noError" &&
            attempt.checks.some(row => row.id === c.id && row.status === "failed"));
          const goalFailed = plan.checks.some(c => c.required && c.role === "goal" &&
            attempt.checks.some(row => row.id === c.id && row.status === "failed"));
          if (runtimeFailed || (goalFailed && resultRows.evidence.some(e => e.source === "browser"))) {
            attempt.result = runtimeFailed ? "候选启动或运行异常，后续交互受阻。下一轮应先处理已观察到的运行错误。"
              : "候选仍有已证实的目标失败，另有未验证项。下一轮只修理能从证据定位的故障。";
            checkpoint(ticket, job);
            continue;
          }
          attempt.result = "必检项无法核对：" + summary(plan, attempt.checks, "needs_review");
          return finish("needs_review", attempt.result);
        }
        if (result === "passed") {
          if (measured?.checks.some(c => c.status !== "passed")) {
            attempt.result = "修改后无法核对原先的页面元素，未签发通过记录。";
            return finish("needs_review", attempt.result);
          }
          if (isolated && (reviewPreservation || plan.checks.some(c => c.assert === "grid" || c.assert === "layout") ||
              (job.task && job.task.goals.length > 1))) {
            status("checking", "正在逐项核对本次要求与保留功能。", "review");
            const inspectRemaining = () => status("checking", "正在核实浏览器尚未覆盖的要求。", "review");
            let review = await reviewUncovered(job, files, signal, inspectRemaining);
            if (!review) {
              status("checking", "复核意见缺少可核对依据，正在重新核对候选。", "review");
              review = await reviewUncovered(job, files, signal, inspectRemaining);
            }
            if (!review) {
              attempt.result = "浏览器检查通过，其余需求尚未核实。";
              return finish("needs_review", attempt.result + "没有继续改动候选，保留了原草稿。");
            }
            if (!review.accept) {
              attempt.result = review.feedback;
              checkpoint(ticket, job);
              continue;
            }
          }
          await verifyRepair("afterBuild", { projectId: pid, baseVersionId: version.id, requestId: job.id,
            deadlineAt: deadline, signal }, job, artifact.hash);
          if (spec.web) await verifyCandidate(version.spec.web!, spec.web, job.prompt, artifact, project.prompt);
          attempt.result = "目标与全部必检项均已通过";
          status("checking", "正在核对提案基线与通过证据。");
          core.saveReview(pid, { ...diff, spec, debugJobId: job.id, baseVersionId: version.id, model: llmModel("REPAIR"),
            source: "llm", prompt: job.prompt, preparationMs: Date.now() - job.startedAt },
            undefined, ticket.preparation, undefined, { owner, job, files, artifact });
          return;
        }
        attempt.result = "复测仍失败：" + summary(plan, attempt.checks);
        if (method === "css" && round === 1) {
          checkpoint(ticket, job);
          continue;
        }
      } catch (err) {
        signal.throwIfAborted();
        const issue = generationIssue(err);
        if (!issue) throw err;
        attempt.result = clean(issue.message).slice(0, 180);
        if (issue.code === "compiler" || issue.code === "timeout") return finish("needs_review", attempt.result);
        if (isolated && project.spec.web && (issue.code === "patch" || issue.code === "syntax")) {
          // 编辑定位或语法失败不能证明原诊断错误。保留有效版本，换用另一种受校验的局部编辑。
          const currentFormat: string = format ?? (repairRange(project.spec.web.tsx, sourceFacts)
            ? "section" : preferredPatch(working?.web ?? project.spec.web));
          format = currentFormat === "literal" ? "line" : "literal";
          attempt.result = attempt.result.replace(/。$/, "");
          attempt.result += format === "literal" ? "。下一轮请精确替换原文片段。" : "。下一轮请改用带编号的完整行。";
          checkpoint(ticket, job);
          continue;
        }
      }
      checkpoint(ticket, job);
      if (tools.diagnose && llmEnabled()) {
        status("repairing", "正在根据上轮差异和复测结果重新分析。", "diagnosis");
        try {
          job.diagnosis = await tools.diagnose(job.diagnosis, version.files, job.prompt, signal, {
            ...investigation, attempts: failedAttempts(job), diff: attempt.diff,
          });
        } catch { signal.throwIfAborted(); }
      }
    }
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
