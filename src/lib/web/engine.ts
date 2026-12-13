import type { Project, Run, RunEvent, Spec } from "../types";
import { llmEnabled } from "../llm";
import { BuildError } from "../builder";
import * as store from "../store";
import { buildWeb, describeBuildFailure, webFiles } from "./build";
import { needsService, offlineHint, serviceHint } from "./intent";
import { WebFailure, WebOutputError, needsMobileCheck, writeWeb } from "./model";
import { checkMobileCandidate } from "../qa/service";
import type { WebContent, WebKind } from "./types";

function definition(web: WebContent): Spec {
  return { web, appName: web.title, accent: web.accent, tagline: web.summary, collections: [], pages: [] };
}

// A restore or a Remix starts from the selected snapshot. Never mix in superseded instructions.
function contextFor(project: Project) {
  const history: string[] = [];
  const runs = new Map(store.listRuns(project.id).map(r => [r.id, r]));
  let id = project.draftVersionId;
  for (let n = 0; id && n < 6; n++) {
    const version = store.getVersion(project.id, id);
    if (!version) break;
    const run = runs.get(version.runId);
    if (run && run.source !== "snapshot") history.unshift(run.prompt.slice(0, 1200));
    id = version.restoredFrom ?? version.parentVersionId;
  }
  return history;
}

// 对外错误和事件仅使用受控分类。原始编译器输出可能包含用户源码或宿主机路径。
export function generationIssue(error: unknown) {
  if (error instanceof BuildError) return describeBuildFailure(error);
  if (error instanceof WebOutputError) return { code: error.code, message: error.message };
  return null;
}

type Issue = NonNullable<ReturnType<typeof generationIssue>>;

function announceBuild(run: Run, web: WebContent, built: boolean, corrected?: Issue) {
  if (!built) {
    // 输出不完整时还未进入构建，不能虚报一次编译失败。
    const events: [RunEvent["type"], RunEvent["data"]][] = [];
    if (corrected) events.push(["repair.started", { round: 1, stage: "output", ...corrected }]);
    store.progress(run.id, "scaffolding", "architect", [
      ...events, ["spec.ready", { kind: web.kind, title: web.title }],
    ]);
    store.progress(run.id, "implementing", "engineer");
  }
  const paths = Object.keys(webFiles(web));
  store.progress(run.id, "verifying", "reviewer", [
    ...paths.map((path): ["file.updated", RunEvent["data"]] =>
      ["file.updated", { path, action: built ? "update" : "create" }]),
    ["build.started", { files: paths.length }],
  ]);
}

// 每轮任务仅纠正一次可恢复的输出或构建问题。用户可以重新提交，确认候选时不再调用模型。
export async function prepareWeb(project: Project, prompt: string, kind: WebKind, owner: string, run?: Run, preparationId?: string) {
  if (!llmEnabled()) throw new WebFailure(offlineHint);
  if (kind === "site" && /预约|报名|预订/.test(prompt) && needsService(prompt)) throw new WebFailure(serviceHint);
  const previous = project.spec?.web;
  const context = previous ? contextFor(project) : undefined;
  const request = { kind, prompt, previous, context };
  let correction: { issue: Issue; files?: WebContent } | undefined;
  for (;;) {
    let web: WebContent | undefined;
    try {
      web = await writeWeb(request, correction && {
        error: correction.issue.message, files: correction.files, byLine: correction.issue.code === "patch",
      });
      if (previous && web.tsx === previous.tsx && web.css === previous.css && web.accent === previous.accent &&
          (previous.title !== web.title || previous.summary !== web.summary)) {
        throw new WebOutputError("patch", "修改仅更新了说明或标题，请在组件或样式中落实本次需求。");
      }
      if (run) announceBuild(run, web, !!correction?.files, correction?.issue);
      const files = webFiles(web);
      const artifact = await buildWeb(files);
      if (previous && needsMobileCheck(prompt)) {
        const result = await checkMobileCandidate(artifact, web);
        if (result?.status === "failed") {
          throw new WebOutputError("layout", "手机预览未通过。" + result.detail + "。请核对容器与控件的宽度。");
        }
        if (result?.status !== "passed") {
          web = { ...web, summary: "手机布局待人工复测。" + web.summary };
        }
      }
      return { spec: definition(web), files, source: "llm" as const, artifact };
    } catch (error) {
      const issue = generationIssue(error);
      // 服务不可用、取消、租约和事务冲突不属于模型输出错误。
      if (!issue) throw error;
      const stage = error instanceof BuildError ? "构建" : "生成结果";
      if (correction || issue.code === "timeout" || issue.code === "compiler") {
        const attempt = correction ? "自动修正后仍未通过" : "未通过";
        const detail = issue.code === "patch"
          ? "未能准确定位需要修改的代码。请说明要调整的区域及希望保留的内容后重试。" : issue.message;
        throw new WebFailure(stage + attempt + "校验。" + detail + (previous ? "已保留原草稿。" : ""));
      }
      const expired = store.reserveRequest(owner, true, run?.id ?? preparationId);
      if (expired) throw new WebFailure(expired);
      if (run && error instanceof BuildError) {
        store.progress(run.id, "repairing", "engineer", [
          ["build.failed", { errors: [issue] }],
          ["repair.started", { round: 1, stage: "build", ...issue }],
        ]);
      }
      // 有完整文件时仅纠正候选的局部错误；无效补丁始终从可信的原稿重新定位。
      correction = { issue, files: error instanceof BuildError || issue.code === "layout" ? web : undefined };
    }
  }
}

export function webSummary(spec: Spec, prompt: string, editing: boolean) {
  const app = spec.web!;
  const category = { game: "H5 游戏", site: "网站", tool: "交互工具", general: "Web 应用" }[app.kind];
  const heading = (editing ? "已修改" : "已生成") + "「" + app.title + "」 · " + category;
  return [heading, app.summary,
    /背景音乐|配乐|BGM/i.test(prompt) ? "未添加背景音乐，需另行提供可用音轨。" : "",
  ].filter(Boolean).join("\n");
}
