import { traceStep } from "../llm";
import type { Project, Run, RunEvent, Spec } from "../types";
import { llmEnabled } from "../llm";
import { BuildError, type BuildArtifact } from "../builder";
import ts from "typescript";
import * as store from "../store";
import { buildWeb, describeBuildFailure, webFiles } from "./build";
import { needsService, offlineHint, serviceHint } from "./intent";
import { WebFailure, WebOutputError, needsMobileCheck, writeWeb } from "./model";
import type { RepairRange } from "../debug/repair-scope";
import { candidateCalculation, checkEditCandidate } from "../qa/service";
import { behaviorIntent, changeClauses, cosmeticEdit, ruleCopy } from "./change-intent";
import { gameAudioIntent, gameEffects } from "./directions/game";
import { gameAudioCalls } from "./game-audio";
import type { WebContent, WebKind } from "./types";
import { projectContext } from "../context/project";
import { checkPaint, paintSummary } from "../qa/paint";
import { limits } from "../debug/store";
import { baselineOf, productAgent, ScopeError } from "../agents/team";
import { attachPartial, partialEvidence } from "../agents/partial";
import { checkDelivery, type DeliveryChecks, type DeliveryReport } from "../debug/delivery";
import type { DebugJob, Observation } from "../debug/types";

function definition(web: WebContent): Spec {
  return { web, appName: web.title, accent: web.accent, tagline: web.summary, collections: [], pages: [] };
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

// 排除格式、注释、静态文案、容器和视觉属性。差异只能证明候选修改过逻辑，不能替代操作验证。
function logicTokens(source: string) {
  const tree = ts.createSourceFile("src/App.tsx", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const tokens: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && /^(?:style|className|id|width|height|color|title|placeholder|aria-label)$/.test(node.name.getText(tree))) return;
    if (ts.isJsxText(node) || ts.isJsxClosingElement(node)) return;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      node.attributes.properties.forEach(visit);
      return;
    }
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) tokens.push(node.text);
    else if (!ts.isJsxElement(node) && !ts.isJsxFragment(node)) tokens.push(String(node.kind));
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return JSON.stringify(tokens);
}

// 构建器负责接口安全，这里只检查需求与实际调用是否相符。触发时机需在浏览器中另验。
export function verifyGameAudio(web: WebContent, prompt: string, previous?: WebContent) {
  if (web.kind !== "game") return;
  const intent = gameAudioIntent(prompt);
  const calls = gameAudioCalls(web.tsx);
  const prior = gameAudioCalls(previous?.tsx ?? "");
  if (intent.silent) {
    if (calls.size) throw new WebOutputError("behavior", "要求静音，请移除所有游戏声音调用。");
    return;
  }
  if (gameEffects.some(event => intent.excluded.has(event) && calls.has(event)))
    throw new WebOutputError("behavior", "请移除明确排除的音效调用，保留其他交互。");
  if (!intent.effects && gameEffects.some(event => calls.has(event) && !prior.has(event)))
    throw new WebOutputError("behavior", "没有新增事件音效的要求，请勿添加额外的音效调用。");
  if (!intent.effects && !intent.track) {
    if (!prior.size && calls.size) throw new WebOutputError("behavior", "未要求声音，请保持静音，移除声音调用。");
    if (!intent.change && [...prior].some(key => !calls.has(key)))
      throw new WebOutputError("behavior", "本次未要求更改声音，请保留已有的游戏声音调用。");
    return;
  }
  const missing = ["start", "pause", "resume", "restart", "stop"].filter(name => !calls.has(name))
    .map(name => "gameAudio." + name + "()");
  for (const event of intent.events) {
    if (!calls.has(event)) missing.push("gameAudio.play('" + event + "')");
  }
  if (intent.effects && !intent.events.size && !gameEffects.some(event => calls.has(event)))
    missing.push("至少一种符合玩法的 gameAudio.play 调用");
  if (missing.length) throw new WebOutputError("behavior",
    "游戏缺少声音接线。请在对应的实际状态转换和事件中补充 " + missing.join("、") + "，不能仅修改说明或样式。");
}

// 每次都与本轮开始时的草稿比较，不能把首次失败的候选当作交付基准。
export async function verifyCandidate(previous: WebContent, web: WebContent, prompt: string, artifact: BuildArtifact,
  originalRequest = ""): Promise<WebContent> {
  verifyGameAudio(web, prompt, previous);
  const mobile = needsMobileCheck(prompt);
  const { required, enter, field, places } = behaviorIntent(prompt);
  const explanation = ruleCopy(prompt);
  if (!required && !mobile && !explanation) return web;
  const changed = !required || (previous.tsx !== web.tsx && logicTokens(previous.tsx) !== logicTokens(web.tsx));
  const kind = enter || places !== undefined
    ? candidateCalculation([previous.title, previous.summary, originalRequest].join("\n")) : undefined;
  const candidate = kind && changed ? { kind, enter, field, places } : undefined;
  const stackInputs = mobile && changeClauses(prompt).some(part =>
    /单列|一列|上下排|垂直排|纵向排/.test(part) && (kind || /输入框|控件/.test(part)));
  const checks = mobile || candidate || explanation
    ? await checkEditCandidate(artifact, web, { mobile, candidate, stackInputs, explanation }) : null;
  const failed = checks?.filter(check => check.status === "failed") ?? [];
  const issues = failed.map(check => check.detail);
  if (!changed) issues.unshift("没有检测到对应的功能代码变更。请在组件中实际修改交互或计算结果的输出逻辑，不能只改样式和说明");
  if (issues.length) {
    const layout = changed && mobile && failed.some(check => check.id === "mobile");
    throw new WebOutputError(layout ? "layout" : "behavior",
      (layout ? "手机预览未通过。" : "功能检查未通过。") + issues.join("。") + "。");
  }
  const passed = (id: string) => checks?.some(check => check.id === id && check.status === "passed");
  const pending = [];
  if (mobile && !passed("mobile")) pending.push("手机布局");
  if (explanation && !passed("explanation")) pending.push("规则说明");
  if (required && !passed("behavior")) pending.push("功能修改");
  if (!pending.length) return web;
  // 检查条件不足时不转述可能声称已完成的模型摘要。
  const detail = checks?.find(check => check.status === "skipped")?.detail;
  return { ...web, summary: pending.join("和") + "待人工复测。" + (detail || "请在预览中核对本次修改。") };
}

// 每轮只申请一次真实补丁。编辑基准可以是已核验部分行为的隔离候选。
export async function debugWeb(project: Project, instruction: string, prompt: string, signal: AbortSignal,
  working?: WebContent, range?: RepairRange, format?: "literal" | "line" | "css", styleProbe?: { open: string[] },
  task?: DebugJob["task"]) {
  const previous = project.spec?.web;
  if (!previous || !llmEnabled()) throw new WebFailure(offlineHint);
  const memory = projectContext(project, prompt);
  signal.throwIfAborted();
  const web = await writeWeb({ kind: previous.kind, prompt: instruction, memory, previous, task,
    diagnosticRepair: true, feedback: prompt, styleProbe, diagnosticBase: working, diagnosticRange: format ? undefined : range,
    diagnosticFormat: format }, undefined, signal);
  signal.throwIfAborted();
  return definition(web);
}

// 工作台生成与修改只记录请求，按任务有效期和验证进展决定是否继续。确认时复用候选，不再规划或生成。
export async function prepareWeb(project: Project, prompt: string, kind: WebKind, owner: string,
  run?: Run, preparationId?: string, task?: DebugJob["task"]) {
  const frozen: DeliveryChecks = {};
  try {
    return await generateWeb(project, prompt, kind, owner, frozen, run, preparationId, task);
  } catch (error) {
    throw attachPartial(error, frozen.progress);
  }
}

async function generateWeb(project: Project, prompt: string, kind: WebKind, owner: string, frozen: DeliveryChecks,
  run?: Run, preparationId?: string, task?: DebugJob["task"]) {
  if (!llmEnabled()) throw new WebFailure(offlineHint);
  if (kind === "site" && /预约|报名|预订/.test(prompt) && needsService(prompt)) throw new WebFailure(serviceHint);
  const previous = project.spec?.web;
  const memory = previous && project.draftVersionId ? projectContext(project, prompt) : undefined;
  const managed = !!(run || preparationId);
  const signal = AbortSignal.timeout(limits().total);
  if (task?.rebuildPlan && (!previous || !preparationId || run))
    throw new WebFailure("请从当前草稿单独重建已选择的目标。");
  let announced = false;
  let round = 0;
  const errors = new Set<string>();
  function reserve() {
    if (signal.aborted) return false;
    const expired = store.reserveRequest(owner, true, run?.id ?? preparationId);
    if (expired) throw new WebFailure(expired);
    return true;
  }
  if (managed && !task?.grounded && reserve()) {
    try {
      const layout = task?.layout;
      task = await productAgent({ prompt, task, kind, signal, baseline:previous && project.spec ? baselineOf(project.spec) : undefined, prior:memory?.originalRequest });
      if (layout) task.layout = layout;
    } catch (error) {
      throw new WebFailure(error instanceof ScopeError ? error.message : "产品目标暂未整理完成，请重试。");
    }
  }
  const styleProbe = previous && cosmeticEdit(prompt, task?.presentation) ? { open: [] as string[] } : undefined;
  const request = { kind, prompt, previous, memory,
    task: task?.rebuildPlan ? { goals: task.goals, preserve: task.preserve, presentation: task.presentation } : task,
    adaptive: managed, styleProbe };
  let original: BuildArtifact | undefined;
  let paintFailed = false;
  let correction: { issue: Issue; files?: WebContent } | undefined;
  for (;;) {
    signal.throwIfAborted();
    let web: WebContent | undefined;
    try {
      if (styleProbe) styleProbe.open = [];
      web = await writeWeb(request, correction && {
        error: correction.issue.message, files: correction.files, byLine: correction.issue.code === "patch",
        syntax: correction.issue.code === "syntax",
      }, signal);
      if (previous && web.tsx === previous.tsx && web.css === previous.css && web.accent === previous.accent &&
          (previous.title !== web.title || previous.summary !== web.summary)) {
        throw new WebOutputError("patch", "修改仅更新了说明或标题，请在组件或样式中落实本次需求。");
      }
      if (run) {
        announceBuild(run, web, announced, correction?.issue);
        announced = true;
      }
      const files = webFiles(web);
      traceStep("BUILD", "started");
      const artifact = await buildWeb(files);
      traceStep("BUILD", "passed");
      if (previous) web = await verifyCandidate(previous, web, prompt, artifact, project.prompt);
      else verifyGameAudio(web, prompt);
      let verification: DeliveryReport | undefined;
      if (managed) {
        let paint: Observation[] | undefined;
        if (styleProbe && previous && web.tsx === previous.tsx && web.css.startsWith(previous.css)) {
          original ??= await buildWeb(webFiles(previous));
          paint = await checkPaint({ spec: definition(previous), artifact: original }, { spec: definition(web), artifact },
            prompt, styleProbe.open, signal);
          if (paint.some(row => row.status === "failed") ||
              (paintFailed && (!paint.length || paint.some(row => row.status !== "passed")))) {
            paintFailed = true;
            frozen.progress = partialEvidence(task, prompt, frozen.plan, paint);
            throw new WebOutputError("behavior", "样式复测未通过。" + paintSummary(paint));
          }
        }
        verification = await checkDelivery({ spec: definition(web), files, artifact, task, prompt, signal, paint,
          original: previous && (async () => ({
            spec: definition(previous), artifact: original ??= await buildWeb(webFiles(previous)),
          })),
        }, reserve, frozen);
        if (paint?.length && verification.outcome !== "failed") {
          const partial = paint.some(r => r.status !== "passed");
          if (partial) verification.outcome = "partial";
          verification.message = ("样式复测　" + paintSummary(paint) + "。" +
            (partial ? "部分样式请在预览中核对。" : "") + verification.message).slice(0, 480);
        }
        signal.throwIfAborted();
        if (task?.rebuildPlan && verification.outcome === "partial") throw new WebFailure("重建目标尚未全部核实，保留原稿。");
        if (verification.retryGeneration === false) throw new WebFailure(verification.message);
        if (verification.outcome === "failed") throw new WebOutputError("behavior", verification.message);
      }
      // 确认前的提案也读取 web.summary，不把模型对素材或播放状态的猜测写入版本。
      if (web.kind === "game") web = { ...web, summary: gameSummary(web, prompt, true) };
      return { spec: definition(web), files, source: "llm" as const, artifact, verification, task };
    } catch (error) {
      const issue = generationIssue(error);
      // 服务不可用、取消、租约和事务冲突不属于模型输出错误。
      if (!issue) throw error;
      const stage = error instanceof BuildError ? "构建" : "生成结果";
      const key = issue.code + ":" + issue.message;
      traceStep("GENERATION", errors.has(key) ? "no_progress" : "rejected", { field: issue.code });
      if (issue.code === "timeout" || issue.code === "compiler" || errors.has(key) || !reserve()) {
        const attempt = correction ? "自动修正后仍未通过" : "未通过";
        const detail = issue.code === "patch"
          ? "未能准确定位需要修改的代码。请说明要调整的区域及希望保留的内容后重试。" : issue.message;
        throw new WebFailure(stage + attempt + "校验。" + detail + (previous ? "已保留原草稿。" : ""));
      }
      errors.add(key);
      round++;
      if (run && announced && store.getRun(run.id)?.status === "verifying") {
        store.progress(run.id, "repairing", "engineer", [
          ...(error instanceof BuildError ? [["build.failed", { errors: [issue] }] as [RunEvent["type"], RunEvent["data"]]] : []),
          ["repair.started", { round, stage: error instanceof BuildError ? "build" : "output", ...issue }],
        ]);
      }
      // 有完整文件时仅纠正候选的局部错误；无效补丁始终从可信的原稿重新定位。
      correction = { issue, files: error instanceof BuildError || issue.code === "layout" || issue.code === "behavior" ? web : undefined };
    }
  }
}

export function gameSummary(app: WebContent, prompt: string, compact = false) {
  const calls = gameAudioCalls(app.tsx);
  // 模型看不到本地音轨，也不能据代码判断已播放。声音状态由宿主单独说明。
  const description = app.summary.split(/(?<=[。！？；\n])/).filter(line =>
    !/音乐|音轨|配乐|bgm|音效|声音|静音|音频|sound/i.test(line)).join("").trim();
  const labels = { collision: "碰撞", score: "得分", click: "点击" };
  const effects = gameEffects.filter(event => calls.has(event)).map(event => labels[event]);
  const controls = compact
    ? "「声音」支持本地音轨，需自行确认使用权并选择文件，不随发布传播。"
    : "打开「声音」可独立调节音量和静音。背景音轨需自行提供，请确认有权使用，选择本地音轨后点「播放」。没有音轨也能玩。音轨仅在当前页面有效，刷新或关闭即清空，不随发布或分享传播。";
  return [description,
    effects.length ? "已接入" + effects.join("、") + "音效，请操作游戏复测。" : "",
    calls.size ? controls : "",
    !calls.size && gameAudioIntent(prompt).silent ? "游戏保持静音。" : "",
  ].filter(Boolean).join("\n") || app.title;
}

export function webSummary(spec: Spec, prompt: string, editing: boolean) {
  const app = spec.web!;
  const category = { game: "H5 游戏", site: "网站", tool: "交互工具", general: "Web 应用" }[app.kind];
  const heading = (editing ? "已修改" : "已生成") + "「" + app.title + "」 · " + category;
  if (app.kind === "game") return heading + "\n" + gameSummary(app, prompt);
  return [heading, app.summary,
    /背景音乐|配乐|BGM/i.test(prompt) ? "未添加背景音乐，需另行提供可用音轨。" : "",
  ].filter(Boolean).join("\n");
}
