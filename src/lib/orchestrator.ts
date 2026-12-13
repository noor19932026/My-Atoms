import { generateApp } from "./codegen";
import { BuildError, buildProject } from "./builder";
import { diffSummary, planWithLlm, reviseWithLlm } from "./revise";
import { constrainRevision } from "./dialogue";
import { planIteration } from "./planner";
import { llmModel } from "./llm";
import * as store from "./store";
import type { Project, Run, Version } from "./types";

export async function startRun(
  project: Project, prompt: string, mode: Run["mode"], parentRunId?: string, restore?: Version,
): Promise<Run> {
  const run: Run = {
    id: store.uid("run_"), projectId: project.id, prompt, mode, parentRunId,
    baseVersionId: project.draftVersionId, status: "queued", phase: "queued",
    model: restore ? "snapshot" : llmModel(), costUsd: 0, credits: 0, repairRound: 0,
    cancelRequested: false, startedAt: Date.now(), heartbeatAt: Date.now(),
  };
  store.beginRun(run);
  void execute(run, project, restore);
  return run;
}

async function execute(run: Run, project: Project, restore?: Version) {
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
    const result = project.spec
      ? await reviseWithLlm(project.spec, run.prompt)
      : await planWithLlm(run.prompt);
    let { spec } = result;
    run.source = result.source;
    if (project.spec) {
      if (result.source === "llm") {
        const checked = constrainRevision(project.spec, spec, run.prompt);
        if (!checked) run.source = "rules";
        spec = checked ?? planIteration(run.prompt, project.spec);
      }
      if (JSON.stringify(project.spec) === JSON.stringify(spec)) {
        store.finishUnchanged(run, "没有可安全应用的变化。已保留原草稿，未生成新版本。");
        return;
      }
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
    const message = error instanceof BuildError ? "编译失败，请检查生成的页面" : "生成未完成，请重试";
    store.stopRun(run.id, "failed", message);
  }
}
