import type { Project, Run, RunEvent, Spec } from "../types";
import { llmEnabled } from "../llm";
import { BuildError } from "../builder";
import * as store from "../store";
import { buildWeb, webFiles } from "./build";
import { needsService, offlineHint, serviceHint } from "./intent";
import { WebFailure, writeWeb } from "./model";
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

function describeFailure(error: unknown) {
  if (error instanceof Error && error.message === "模型输出超长") {
    return "上次输出超长被截断。用简洁代码重写，样式每条规则一行，图形只用少量几何元素，不重复列出细节。优先保留交互。";
  }
  if (error instanceof Error && ["无法唯一定位修改", "补丁冲突", "补丁目标无效", "缺少有效补丁"].includes(error.message)) {
    return error.message + "。请核对当前文件，避免覆盖无关改动。";
  }
  if (error instanceof BuildError) {
    return error.issues.slice(0, 2).map(e => e.file + " 行 " + e.line + "，列 " + e.column +
      "：" + e.message.slice(0, 120) + "，相关行 " + e.text.slice(0, 180)).join(" / ");
  }
  return "检查响应格式、默认导出和依赖。仅使用 React、本地状态和浏览器自带的绘图能力。";
}

function announceBuild(run: Run, web: WebContent, retry: boolean) {
  if (!retry) {
    store.progress(run.id, "scaffolding", "architect", [
      ["spec.ready", { kind: web.kind, title: web.title }],
    ]);
    store.progress(run.id, "implementing", "engineer");
  }
  const paths = Object.keys(webFiles(web));
  store.progress(run.id, "verifying", "reviewer", [
    ...paths.map((path): ["file.updated", RunEvent["data"]] =>
      ["file.updated", { path, action: retry ? "update" : "create" }]),
    ["build.started", { files: paths.length }],
  ]);
}

/** First versions and private proposals may be repaired once. Confirmed files never go back to the model. */
export async function prepareWeb(project: Project, prompt: string, kind: WebKind, owner: string, run?: Run, preparationId?: string) {
  if (!llmEnabled()) throw new WebFailure(offlineHint);
  if (kind === "site" && /预约|报名|预订/.test(prompt) && needsService(prompt)) throw new WebFailure(serviceHint);
  const previous = project.spec?.web;
  const context = previous ? contextFor(project) : undefined;
  const request = { kind, prompt, previous, context };
  let repair: { error: string; files?: WebContent } | undefined;
  let building = false;
  for (;;) {
    let web: WebContent | undefined;
    try {
      web = await writeWeb(request, repair);
      if (previous && web.tsx === previous.tsx && web.css === previous.css && web.accent === previous.accent
          && previous.title !== web.title) throw new Error("请在源码中落实显示名称和功能改动");
      if (run) {
        announceBuild(run, web, building);
        building = true;
      }
      const files = webFiles(web);
      const artifact = await buildWeb(files);
      return { spec: definition(web), files, source: "llm" as const, artifact };
    } catch (error) {
      if (error instanceof WebFailure) throw error;
      if (repair) {
        if (error instanceof Error && error.message === "模型输出超长") {
          throw new WebFailure("模型返回的代码超出单次长度限制。建议先生成主要页面，再分轮添加细节");
        }
        throw new WebFailure("应用文件未通过校验，请简化需求或换一种描述后重试");
      }
      const limit = store.reserveRequest(owner, true, run?.id ?? preparationId);
      if (limit) throw new WebFailure(limit);
      if (run && building) {
        store.progress(run.id, "repairing", "engineer", [["repair.started", { round: 1 }]]);
      }
      repair = { error: describeFailure(error), files: web };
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
