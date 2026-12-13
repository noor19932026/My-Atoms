import { generateApp } from "./codegen";
import { buildProject } from "./builder";
import { diffSummary, planWithLlm, reviseWithLlm } from "./revise";
import { constrainRevision } from "./dialogue";
import { planIteration } from "./planner";
import { compareSpecs, type Candidate } from "./review";
import { buildFinding, finding } from "./diagnosis";
import { llmEnabled, llmModel } from "./llm";
import * as store from "./store";
import type { Project, Run, Version } from "./types";

export async function propose(project: Project, prompt: string) {
  const before = project.spec!;
  const previous = store.pendingReview(project.id);
  const result = await reviseWithLlm(before, prompt);
  let { spec, source } = result;
  if (source === "llm") {
    const checked = constrainRevision(before, spec, prompt);
    if (!checked) source = "rules";
    spec = checked ?? planIteration(prompt, before);
  }
  if (source === "rules" && llmEnabled()) {
    store.recordDiagnostic(project.id, finding("fallback", "规划", "未采用模型返回的结构。", project.draftVersionId));
  }
  const diff = compareSpecs(before, spec);
  if (!diff.changes.length) {
    const exchange = { id: store.uid("msg_"), ts: Date.now(), prompt, kind: "unchanged" as const,
      text: "没有可安全应用的变化，未创建新版本。", baseVersionId: project.draftVersionId };
    store.saveExchange(project.id, exchange);
    return { exchange };
  }
  const proposal = store.saveReview(project.id, { ...diff, spec, prompt, source,
    model: llmModel(), baseVersionId: project.draftVersionId! }, previous?.id);
  return { proposal };
}

export async function startRun(
  project: Project, prompt: string, mode: Run["mode"], parentRunId?: string, restore?: Version, candidate?: Candidate,
): Promise<Run> {
  if (mode === "iterate" && !candidate) throw new store.StaleReview();
  const run: Run = {
    id: store.uid("run_"), projectId: project.id, prompt, mode, parentRunId,
    baseVersionId: project.draftVersionId, status: "queued", phase: "queued",
    proposalId: candidate?.id, model: restore ? "snapshot" : candidate?.model ?? llmModel(), costUsd: 0, credits: 0, repairRound: 0,
    cancelRequested: false, startedAt: Date.now(), heartbeatAt: Date.now(),
  };
  const reserved = store.beginRun(run);
  if (reserved.id !== run.id) return reserved;
  void execute(run, project, restore, candidate);
  return run;
}

async function execute(run: Run, project: Project, restore?: Version, candidate?: Candidate) {
  try {
    if (restore) {
      store.progress(run.id, "verifying", "restore");
      const artifact = store.getArtifact(project.id, restore.artifactHash);
      if (!artifact) throw new Error("历史产物缺失或校验失败");
      run.source = "snapshot";
      run.summary = "已从历史版本恢复草稿。线上版本和业务记录保持不变。";
      store.commitVersion(run, "恢复 · " + restore.label.slice(0, 28), restore.spec, restore.files, artifact, restore.id);
      return;
    }

    store.progress(run.id, "planning", "pm");
    const { spec, source } = candidate ?? await planWithLlm(run.prompt);
    run.source = source;
    if (!candidate && source === "rules" && llmEnabled()) {
      store.recordDiagnostic(project.id, finding("fallback", "规划", "首次规划未采用模型返回的结构。"));
    }
    if (project.spec) {
      run.summary = diffSummary(project.spec, spec) + "。" + (project.publishedVersionId ? "线上版本保持不变。" : "");
    } else {
      run.summary = "已生成「" + spec.appName + "」。\n" +
        spec.collections.map(c => c.label + " · " + c.fields.length + " 个字段").join("\n") +
        "\n在预览中新增一条记录，或继续描述修改。";
    }
    store.progress(run.id, "scaffolding", "architect", [
      ["assistant.reply", { text: run.summary, source: run.source }],
      ["spec.ready", { spec }],
    ]);
    // 候选文件只属于本次任务。取消和失败都不触碰已提交的草稿。
    const files = generateApp(spec);
    store.progress(run.id, "implementing", "engineer", Object.keys(files).map(path =>
      ["file.updated", { path, action: "create" }]));
    store.progress(run.id, "verifying", "reviewer", [
      ["build.started", { files: Object.keys(files).length }],
    ]);
    const artifact = await buildProject(files);
    const label = run.mode === "iterate" ? "迭代 · " + run.prompt.slice(0, 24) : "初始生成";
    store.commitVersion(run, label, spec, files, artifact);
  } catch (error) {
    const diagnostic = buildFinding(run, error);
    store.stopRun(run.id, "failed", diagnostic.title + "，未保存新版本。", diagnostic);
  }
}
