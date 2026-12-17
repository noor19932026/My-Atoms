import { generateApp } from "./codegen";
import { buildProject } from "./builder";
import { DataPlanFailure, diffSummary } from "./revise";
import { prepareData } from "./debug/data-delivery";
import { describeChanges, type Candidate, type Proposal } from "./review";
import { analyzeChange, keepProtected } from "./modules";
import { verifyRepair } from "./modules/verification";
import { inspectRules } from "./protection";
import { features } from "./features";
import { buildFinding, finding } from "./diagnosis";
import { afterCommit } from "./qa/service";
import { traceStep, llmEnabled, llmModel } from "./llm";
import { prepareWeb, webSummary } from "./web/engine";
import { buildWeb, webFiles } from "./web/build";
import { offlineHint, webIntent } from "./web/intent";
import { WebFailure } from "./web/model";
import { verifyReplay } from "./web/replay";
import { PatchIssue } from "./web/repair-patch";
import type { WebKind } from "./web/types";
import * as store from "./store";
import type { Project, Run, Spec, Version } from "./types";
import type { DebugJob } from "./debug/types";
import { commitWhenReady } from "./agents/activity";

function host(project: Project, run?: Run) {
  return { projectId: project.id, baseVersionId: project.draftVersionId, requestId: run?.id ?? store.uid("req_"),
    runId: run?.id, proposalId: run?.proposalId };
}

export async function reviewCandidate(project: Project, spec: Spec, revision: number) {
  const call = host(project);
  const diff = await analyzeChange(call, project.spec!, spec);
  const protection = await inspectRules(call, "iterate", "afterPlan", spec, revision);
  return { ...diff, ...protection };
}

// A repeated edit may match the pending proposal even when it differs from the saved draft.
export function noChangeFeedback(next: Spec, pending: Spec | undefined, hasDraftChanges: boolean, hasProposal: boolean) {
  const sameProposal = pending && !describeChanges(pending, next).review.changes.length;
  if (hasDraftChanges && !sameProposal) return null;
  const baseline = sameProposal ? "待确认方案" : "当前草稿";
  const scope = next.web ? "代码、样式或应用设置" : "应用结构或设置";
  const retained = hasProposal ? "原草稿和待确认方案均已保留。" : "原草稿保持不变。";
  const hint = next.web ? "请说明要改的控件、触发操作和预期效果。" : "请说明要调整的模块、字段和预期行为。";
  return `与${baseline}相比，本次结果没有可应用的${scope}差异。未创建新版本，${retained}\n${hint}`;
}

export async function propose(project: Project, prompt: string, owner: string, preparationId?: string,
  discussion?: store.DiscussionGuard, task?: DebugJob["task"]) {
  const startedAt = Date.now();
  const before = project.spec!;
  const previous = store.pendingReview(project.id);
  if (previous?.debugJobId) throw new store.StaleReview();
  const { revision } = store.protection(project.id);
  // 连续补充需求时，沿用尚未确认的文件，最终仍然相对已提交的版本计算差异。
  const supplement = previous?.source === "llm";
  const pending = supplement ? store.proposalEntry(project.id, previous.id) : null;
  if (supplement && (pending?.state !== "pending" || pending.candidate.spec.web?.kind !== before.web?.kind ||
      previous.baseVersionId !== project.draftVersionId)) throw new store.StaleReview();
  if (pending) store.verifyReview(project.id, pending.candidate);
  const current = pending?.candidate.spec ?? before;
  const renew = preparationId && setInterval(() => {
    try { store.renewPreparation(project.id, preparationId); } catch { /* 写入时重新核对 */ }
  }, 20_000);
  let stage: Parameters<typeof store.recordPreparationResult>[4] | undefined = "prepare";
  try {
    const result = await (before.web
      ? prepareWeb(pending ? { ...project, spec: pending.candidate.spec } : project,
        prompt, before.web.kind, owner, undefined, preparationId, task)
      : prepareData(project, prompt, owner, preparationId!, current, task));
    const { spec, verification } = result;
    stage = "review";
    const diff = await reviewCandidate(project, spec, revision);
    // 追问得到明确指令时，同一次请求已先完成一次需求分析。
    const elapsed = (discussion?.answer?.durationMs ?? 0) + Math.max(0, Date.now() - startedAt);
    const unchanged = noChangeFeedback(spec, pending?.candidate.spec, !!diff.changes.length, !!previous);
    stage = "save";
    if (unchanged) {
      const exchange = { id: store.uid("msg_"), ts: Date.now(), durationMs: elapsed, prompt, kind: "unchanged" as const,
        text: unchanged, baseVersionId: project.draftVersionId };
      await commitWhenReady(preparationId, () => store.savePreparedExchange(project.id, exchange, preparationId, discussion));
      stage = "unchanged";
      return { exchange };
    }
    const combined = pending && !prompt.startsWith(pending.candidate.prompt)
      ? pending.candidate.prompt + "\n补充：" + prompt : prompt;
    const proposal = await commitWhenReady(preparationId, () => store.saveReview(project.id, {
      ...diff, spec, verification, prompt: combined, source: result.source,
      preparationMs: (pending?.candidate.preparationMs ?? 0) + elapsed,
      model: llmModel("DEVELOPMENT"), baseVersionId: project.draftVersionId! }, previous?.id, preparationId, discussion,
      { owner, files: result.files, artifact: result.artifact, task: result.task ?? task }));
    stage = undefined;
    traceStep("RESULT", "proposal");
    return { proposal };
  } finally {
    if (renew) clearInterval(renew);
    if (stage && preparationId && project.draftVersionId) {
      try { store.recordPreparationResult(project.id, owner, project.draftVersionId, preparationId, stage); }
      catch { /* A missing diagnostic must not change the original proposal response. */ }
    }
  }
}

export async function reviseProposal(project: Project, candidate: Candidate, adjust: boolean) {
  const startedAt = Date.now();
  if (candidate.source !== "llm" || candidate.debugJobId) throw new store.StaleReview();
  store.verifyReview(project.id, candidate);
  const { rules, revision } = store.protection(project.id);
  if (revision !== (candidate.ruleRevision ?? 0)) throw new store.ProtectionError();
  if (adjust && !candidate.conflicts?.length) throw new store.StaleReview();
  const spec = adjust ? keepProtected(project.spec!, candidate.spec, rules) : candidate.spec;
  const diff = await reviewCandidate(project, spec, revision);
  if (!diff.changes.length) throw new store.ProtectionError("保留受保护内容后没有其他改动，请取消方案或补充需求。");
  const preparationMs = candidate.preparationMs === undefined ? undefined
    : candidate.preparationMs + Math.max(0, Date.now() - startedAt);
  const changed = JSON.stringify(spec) !== JSON.stringify(candidate.spec);
  // 调整保护冲突改变了实际产物。重新构建后只能标记未验证，不能沿用旧产物的行为结论。
  let build: store.VerifiedBuild | undefined;
  if (changed) {
    const files = spec.web ? webFiles(spec.web) : generateApp(spec);
    build = { files, artifact: await (spec.web ? buildWeb(files) : buildProject(files)) };
  }
  const repair = changed ? undefined : candidate.repair;
  return store.saveReview(project.id, { ...candidate, spec, repair, ...diff, preparationMs,
    verification: changed ? undefined : candidate.verification }, candidate.id, undefined, undefined, build);
}

// 状态前缀只来自服务端的复验记录，模型给出的操作建议不参与判定。
export function repairSummary(repair: NonNullable<Proposal["repair"]>) {
  const passed = repair.replay?.status === "passed";
  const fallback = "该方案没有自动复验记录，请在预览中按原步骤验证。";
  return ["修复已应用 · " + (passed ? "已验证" : "待复测"), repair.replay?.detail || fallback,
    "建议复测 · " + repair.verification].join("\n");
}

type RunOptions = {
  parentRunId?: string;
  restore?: Version;
  candidate?: Candidate;
  owner?: string;
  requester?: string;
  bind?: store.InitialBinding;
  buildPrompt?: string;
  approvedKind?: WebKind | "data";
  approvedBrief?: import("./design/types").DesignBrief;
};

export async function startRun(project: Project, prompt: string, mode: Run["mode"], options: RunOptions = {}): Promise<Run> {
  const { parentRunId, restore, candidate, owner } = options;
  if ((mode === "iterate") !== !!candidate || (mode === "restore") !== !!restore) throw new store.StaleReview();
  if (mode === "create" && !llmEnabled()) throw Object.assign(new Error(offlineHint), { status: 503 });
  if (candidate && candidate.source !== "llm") throw new store.StaleReview();
  const run: Run = {
    id: store.uid("run_"), projectId: project.id, prompt, mode, parentRunId,
    preparationMs: candidate?.preparationMs,
    baseVersionId: project.draftVersionId, status: "queued", phase: "queued",
    proposalId: candidate?.id, model: restore ? "snapshot" : candidate?.model ?? llmModel("DEVELOPMENT"), costUsd: 0, credits: 0, repairRound: 0,
    cancelRequested: false, startedAt: Date.now(), heartbeatAt: Date.now(),
  };
  if (candidate) {
    store.verifyReview(project.id, candidate);
    // 复验服务端保存的差异，确认时不重新调用模型，也不接受客户端提交候选。
    const diff = await analyzeChange(host(project, run), project.spec!, candidate.spec);
    if (JSON.stringify(diff.changes) !== JSON.stringify(candidate.changes)) throw new store.StaleReview();
    const checked = await inspectRules(host(project, run), mode, "beforeBuild", candidate.spec, candidate.ruleRevision ?? 0);
    run.ruleRevision = checked.ruleRevision;
  } else if (restore) {
    const checked = await inspectRules({ ...host(project, run), targetVersionId: restore.id }, mode, "beforeRestore", restore.spec);
    run.ruleRevision = checked.ruleRevision;
  }
  const reserved = store.beginRun(run, owner ? {
    owner, project, bind: options.bind, reserveModel: llmEnabled(),
  } : undefined);
  if (reserved.id !== run.id) return reserved;
  // Keep the frozen build instruction out of the public project, run and chat log.
  const execution = options.buildPrompt ? { ...run, prompt: options.buildPrompt } : run;
  void execute(execution, project, owner ?? options.requester, restore, candidate, options.approvedKind, options.approvedBrief);
  return run;
}

async function execute(run: Run, project: Project, owner?: string, restore?: Version, candidate?: Candidate,
  approvedKind?: RunOptions["approvedKind"], approved?: RunOptions["approvedBrief"]) {
  // A confirmed design already contains the model's goals. Re-extracting them from
  // flattened prose can truncate long briefs and lose the author's confirmed constraints.
  const frozen = approved && run.mode === "create" && approved.kind === approvedKind ? {
    grounded: true, goals: [...new Set([approved.goal, ...approved.features, ...approved.acceptanceCriteria])],
    preserve: [...approved.constraints],
  } : undefined;
  async function checkRepair(build: store.VerifiedBuild) {
    if (!candidate?.debugJobId) return;
    const job = store.verifyReview(project.id, candidate, build);
    if (!job) throw new store.StaleReview();
    if (candidate.manualReview && job.manualReview === candidate.manualReview) return;
    await verifyRepair("beforeCommit", host(project, run), job, build.artifact.hash);
  }
  try {
    if (restore) {
      store.progress(run.id, "verifying", "restore");
      const artifact = store.getArtifact(project.id, restore.artifactHash);
      if (!artifact) throw new Error("历史产物缺失或校验失败");
      run.source = "snapshot";
      run.summary = "已从历史版本恢复草稿。线上版本和业务记录保持不变。";
      await inspectRules({ ...host(project, run), targetVersionId: restore.id }, "restore", "beforeCommit",
        restore.spec, run.ruleRevision);
      store.commitVersion(run, "恢复 · " + restore.label.slice(0, 28), restore.spec, restore.files, artifact, restore.id);
      afterCommit(project.id,run.id);
      return;
    }

    store.progress(run.id, "planning", "pm");
    // 已确认的类型随冻结需求一起交接。内容中提到其他产品不能改变生成路径。
    const kind = candidate ? candidate.spec.web?.kind
      : approvedKind === "data" ? null : approvedKind ?? webIntent(run.prompt);
    if (kind) {
      const timer = setInterval(() => {
        try { if (!store.renewRun(run.id)) clearInterval(timer); }
        catch { clearInterval(timer); }
      }, 20_000);
      try {
        const prepared = candidate ? await buildConfirmed(run, candidate) :
          await prepareWeb(project, run.prompt, kind, owner!, run, undefined, frozen);
        const { spec, source, artifact, files } = prepared;
        run.source = source;
        run.summary = candidate?.manualReview ? "已按用户确认保存新草稿，请核对实际效果。" : candidate?.debugJobId
          ? "已将通过调试复测的候选保存为新草稿。请在预览中核对，线上版本保持不变。"
          : candidate?.repair
            ? repairSummary(candidate.repair)
            : webSummary(spec, run.prompt, !!candidate);
        const delivery = prepared.verification;
        if (delivery) run.summary += "\n" + delivery.message;
        await checkRepair({ files, artifact });
        await inspectRules(host(project, run), run.mode, "beforeCommit", spec, run.ruleRevision ?? 0);
        store.commitVersion(run, candidate ? "迭代 · " + run.prompt.slice(0, 24) : "初始生成",
          spec, files, artifact);
        afterCommit(project.id,run.id);
        traceStep("RESULT", "committed");
      } finally {
        clearInterval(timer);
      }
      return;
    }
    const timer = !candidate && setInterval(() => {
      try { store.renewRun(run.id); } catch { /* 写入版本时再次核对租约 */ }
    }, 20_000);
    const data = candidate ? undefined : await prepareData(project, run.prompt, owner!, run.id, undefined, frozen)
      .finally(() => { if (timer) clearInterval(timer); });
    const { spec, source, verification } = candidate ?? data!;
    run.source = source;
    if (project.spec) {
      run.summary = (candidate?.manualReview ? "用户已确认，实际效果待核对。" : "") + diffSummary(project.spec, spec) + "。" + (project.publishedVersionId ? "线上版本保持不变。" : "");
    } else {
      run.summary = "已生成「" + spec.appName + "」。\n" +
        spec.collections.map(c => c.label + " · " + c.fields.length + " 个字段").join("\n") +
        "\n在预览中新增一条记录，或继续描述修改。";
    }
    if (verification) run.summary += "\n" + verification.message;
    store.progress(run.id, "scaffolding", "architect", [
      ["assistant.reply", { text: run.summary, source: run.source }],
      ["spec.ready", { spec }],
    ]);
    // 候选文件只属于本次任务。取消和失败都不触碰已提交的草稿。
    const files = data?.files ?? generateApp(spec);
    store.progress(run.id, "implementing", "engineer", Object.keys(files).map(path =>
      ["file.updated", { path, action: "create" }]));
    store.progress(run.id, "verifying", "reviewer", [
      ["build.started", { files: Object.keys(files).length }],
    ]);
    const artifact = data?.artifact ?? await buildProject(files);
    await checkRepair({ files, artifact });
    await inspectRules(host(project, run), run.mode, "beforeCommit", spec, run.ruleRevision ?? 0);
    const label = run.mode === "iterate" ? "迭代 · " + run.prompt.slice(0, 24) : "初始生成";
    store.commitVersion(run, label, spec, files, artifact);
    afterCommit(project.id,run.id);
    traceStep("RESULT", "committed");
  } catch (error) {
    traceStep("RESULT", error instanceof WebFailure ? "web_failure" : error instanceof DataPlanFailure ? "data_failure" : "run_failed");
    if (error instanceof WebFailure || error instanceof DataPlanFailure) {
      const diagnostic = { ...finding("generation", "构建", error.message, run.baseVersionId),
        title: error instanceof WebFailure ? "Web 应用未生成" : "数据应用未生成",
        action: "检查模型状态或调整需求后，在项目对话中重试。" };
      store.stopRun(run.id, "failed", error.message + "，未保存新版本。", diagnostic);
      return;
    }
    let diagnostic;
    try {
      if (features().diagnostics && !(error instanceof store.ProtectionError)) diagnostic = buildFinding(run, error);
    } catch { /* 分类失败时仍以同一个任务结束。 */ }
    const title = error instanceof store.ProtectionError ? error.message : diagnostic?.title ?? "生成未完成";
    store.stopRun(run.id, "failed", title + "，未保存新版本。", diagnostic);
  }
}

// A confirmation reuses the server-owned candidate. A failed build cannot change approved code.
async function buildConfirmed(run: Run, candidate: Candidate) {
  const web = candidate.spec.web!;
  store.progress(run.id, "scaffolding", "architect", [["spec.ready", { kind: web.kind, title: web.title }]]);
  const files = webFiles(web);
  const prior = store.getVersion(run.projectId, candidate.baseVersionId)?.files;
  const changed = Object.keys(files).filter(path => files[path] !== prior?.[path]);
  store.progress(run.id, "implementing", "engineer",
    changed.map(path => ["file.updated", { path, action: "update" }]));
  store.progress(run.id, "verifying", "reviewer", [["build.started", { files: Object.keys(files).length }]]);
  const artifact = await buildWeb(files);
  // 确认会重新编译。对实际将保存的产物再运行同一用例，不能让旧的通过标记替代本次结果。
  if (candidate.repair?.replay?.status === "passed") {
    try {
      await verifyReplay({ status: "reproduced" }, artifact, web);
    } catch (error) {
      const reason = error instanceof PatchIssue ? error.message : "无法完成隔离浏览器检查，请稍后重试";
      throw new WebFailure("修复产物复验未通过。" + reason);
    }
  }
  return { spec: candidate.spec, source: candidate.source, verification: candidate.verification, files, artifact };
}
