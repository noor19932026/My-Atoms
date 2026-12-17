import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { z } from "zod";
import { renderPreviewHtml, type BuildArtifact } from "../builder";
import type { DebugEvidence, DebugPlan, Observation } from "../debug/types";
import { alias, countTargetIssue, layoutIssue, layoutRef, validGrid, weakGridCheck } from "../debug/targets";
import type { Spec } from "../types";
import { webResponse } from "../web/render";
import { basePath } from "../app-path";
import { browserEnvironment, pythonExecutable } from "./python";
import { acquireBrowser } from "./browser";
import { sourceHints } from "./source-hints";
import { traceStep } from "../llm";
import { reuse } from "../agents/turn-cache";
import { candidateCalculation } from "./calculation";

type Input = { plan: DebugPlan; spec: Spec; artifact: BuildArtifact; signal?: AbortSignal; timeoutMs?: number };

const actions = new Set(["click", "fill", "press", "tap", "observe", "wait", "reload"]);
const assertions = new Set(["changed", "stable", "progress", "equals", "contains", "visible", "hidden",
  "count", "grid", "layout", "motion", "direction", "restarted", "persisted", "absent", "noError"]);
function valid(plan: DebugPlan) {
  const short = (s: unknown, n: number) => typeof s === "string" && s.length <= n &&
    !/[\u0000-\u001f<>]|(?:https?|file|javascript|blob|data):|(?:document|window|globalThis|process)\s*\.|=>|(?:fetch|require|eval|exec|import)\s*\(|(?:password|token|api[_-]?key|密钥|密码)\s*[:=]/i.test(s);
  const safe = (s: string) => short(s, 90) && !!s.trim() &&
    !/(?:css|xpath|text)=|\/\/|[{}]|^\s*[#.\[]|密码|口令|密钥|password|cookie|token/i.test(s) &&
    (!s.startsWith("@") || alias.test(s));
  if (!["desktop", "mobile"].includes(plan.viewport) || !Array.isArray(plan.steps) || !plan.steps.length ||
      plan.steps.length > 12 || !plan.checks.length || plan.checks.length > 6 ||
      Object.keys(plan).some(k => !["goal","steps","checks","viewport","digest"].includes(k))) return false;
  const snapshots = new Map<string, number>();
  const ids = new Set<string>();
  let wait = 0;
  for (const [i, step] of plan.steps.entries()) {
    if (!step || !actions.has(step.action) || Object.keys(step).some(k => !["action","target","value","ms","as"].includes(k)) ||
        (step.target !== undefined && !safe(step.target)) || (step.value !== undefined && !short(step.value, 120)) ||
        (step.ms !== undefined && (!Number.isInteger(step.ms) || step.ms < 50 || step.ms > 6000))) return false;
    wait += step.ms ?? 0;
    if (wait > 15000 || (step.action === "wait") !== (step.ms !== undefined) ||
        (step.action === "observe") !== (step.as !== undefined) ||
        (["reload", "wait"].includes(step.action) && step.target !== undefined) ||
        (!["press", "tap", "fill"].includes(step.action) && step.value !== undefined)) return false;
    if (["click", "fill", "tap", "observe"].includes(step.action) && !step.target) return false;
    if (step.action === "fill" && typeof step.value !== "string") return false;
    if (step.action === "wait" && !step.ms) return false;
    if (step.action === "press" && !/^(?:Arrow(?:Up|Down|Left|Right|Turn)|Enter|Space|Escape|Backspace|Delete|Tab|Home|End|[a-zA-Z0-9]| )$/.test(step.value ?? "")) return false;
    if (step.action === "tap" && step.value !== undefined &&
        (!/^\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?$/.test(step.value) || step.value.split(",").some(v => Number(v) > 100))) return false;
    if (step.as !== undefined) {
      if (step.action !== "observe" || !short(step.as, 64) || snapshots.has(step.as)) return false;
      snapshots.set(step.as, i + 1);
    }
  }
  for (const [index, step] of plan.steps.entries()) {
    if (step.value === "ArrowTurn" && (step.action !== "press" || step.target !== "@page" ||
        plan.checks.filter(c => c?.after === index + 1 && c.assert === "direction" && c.expected === "turn").length !== 1)) return false;
  }
  return plan.checks.every(c => {
    if (!c || !assertions.has(c.assert) || (!safe(c.target) && !layoutRef.test(c.target)) || !short(c.id, 40) || !c.id || ids.has(c.id) ||
        Object.keys(c).some(k => !["id","title","assert","target","expected","from","role","required","after"].includes(k)) ||
        (["changed","stable","restarted"].includes(c.assert) && !c.from) ||
        !Number.isInteger(c.after) || c.after < 1 || c.after > plan.steps.length ||
        (c.from !== undefined && ((snapshots.get(c.from) ?? Infinity) >= c.after ||
          plan.steps[snapshots.get(c.from)! - 1]?.target !== c.target)) ||
        (c.expected === "" ? c.assert !== "equals" || !/^@input:[1-9]\d*$/.test(c.target)
          : c.expected !== undefined && !short(c.expected, 120)) ||
        typeof c.title !== "string" || layoutIssue(c) ||
        weakGridCheck(plan.checks, c) ||
        (c.assert === "grid" && ((c.target !== "@page" && !layoutRef.test(c.target)) || !validGrid(c.expected))) ||
        (c.assert === "count" && (!/^\d{1,4}$/.test(c.expected ?? "") || countTargetIssue(c))) ||
        (["equals", "contains", "count", "persisted", "absent", "direction"].includes(c.assert) && c.expected === undefined) ||
        (c.assert === "direction" && !["up","down","left","right","turn"].includes(c.expected!)) ||
        (c.assert === "restarted" && (c.target !== "@canvas" || plan.steps[c.after - 1]?.action !== "click" ||
          !plan.checks.some(p => p?.assert === "motion" && p.target === c.target && p.after < c.after))) ||
        (c.assert === "direction" && c.expected === "turn" && (c.target !== "@canvas" ||
          plan.steps[c.after - 1].value !== "ArrowTurn" ||
          !plan.checks.some(p => p?.assert === "motion" && p.target === c.target && p.after < c.after)))) return false;
    ids.add(c.id);
    return true;
  });
}

// 临时测试只读取本次浏览器测量的数值。模型不能传脚本、属性名、选择器或地址。
const measures = ["width", "height", "x", "y", "fontSize", "contrast", "overflowX", "overflowY",
  "visible", "rows", "cols", "children", "cells", "regular", "depth", "inView", "covered",
  "fontWeight", "lineHeight", "lines", "overlap", "backgroundContrast", "backgroundLuminance", "borderWidth", "borderContrast", "borderInnerContrast"] as const;
const reference = z.string().regex(/^e[0-9a-f]{8}$/);
const previewTests = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/), ref: reference, metric: z.enum(measures),
  op: z.enum(["<=", "=", ">="]), value: z.number().finite().min(-100000).max(100000),
}).strict()).max(6).refine(items => new Set(items.map(row => row.id)).size === items.length);
export type PreviewTest = z.infer<typeof previewTests>[number];
export function validPreviewTests(tests: unknown): tests is PreviewTest[] {
  return previewTests.safeParse(tests).success;
}
export const previewTestGuide = [
  '首屏可选临时断言 tests:[{"id":"titleContrast","ref":"e12345678","metric":"contrast","op":">=","value":4.5}]。',
  "最多 6 项，id 是唯一英文短标识，ref 只能抄本页 elements 中的引用，op 为 <=、= 或 >=，value 为数字。",
  "metric 可选 " + measures.join(",") + "。尺寸和溢出量为像素，visible=1 为具有可见布局盒，contrast 仅为该元素直接文字与背景的对比度。backgroundContrast 为合成背景与父背景对比度，backgroundLuminance 为背景相对亮度。borderWidth 是四边最小有效宽度，borderContrast 为边框与外部底色最低对比度，borderInnerContrast 为边框与贴边实色子项最低对比度。属性缺失表示无法可靠测量。",
  "depth 是层级，inView 是视口内面积百分比，covered 是被其他元素挡住的命中测试点百分比，overlap 是与单个兄弟元素相交的最大面积百分比。重叠可能是设计选择。lines 为直接文本行数。",
  "rows、cols 按子项的实际坐标计数，cells 是参与测量的数量，regular=1 表示网格完整且无重叠和越界。",
  "仅检验与目标相关且可测的条件。不推断点击后状态，不用首屏几何代替交互或功能检查。",
].join("");

const distance = z.number().finite().min(-100000).max(100000);
const element = z.object({
  collapsedGrid: z.number().int().min(2).max(1024).optional(),
  ref: reference, parent: reference.optional(), hitMask:z.number().int().min(0).max(33554431).optional(),
  paintKeys: z.array(reference).max(22).optional(),
  backgroundContrast: z.number().min(1).max(21).optional(),
  backgroundLuminance: z.number().min(0).max(1).optional(),
  borderWidth: z.number().min(0).max(100000).optional(),
  borderContrast: z.number().min(1).max(21).optional(),
  borderInnerContrast: z.number().min(1).max(21).optional(),
  tag: z.enum(["root","main","section","article","header","footer","nav","aside","div","form","label",
    "h1","h2","h3","h4","h5","h6","p","span","button","a","input","textarea","select","canvas","img",
    "output","ul","ol","li","table","tr","td","th","svg","dialog","other"]),
  display: z.enum(["grid","flex","block","inline","contents","none","other"]),
  visible: z.union([z.literal(0), z.literal(1)]),
  x: distance, y: distance, width: distance, height: distance, children: distance, fontSize: distance,
  overflowX: distance, overflowY: distance, contrast: z.number().min(1).max(21).optional(),
  rows: distance.optional(), cols: distance.optional(), cells: distance.optional(), regular: distance.optional(),
  depth: z.number().int().min(0).max(48), inView: z.number().min(0).max(100),
  covered: z.number().min(0).max(100).optional(), overlap: z.number().min(0).max(100).optional(),
  fontWeight: distance.optional(), lineHeight: distance.optional(), lines: distance.optional(),
  disabled: z.boolean().optional(), target: z.string().regex(/^@(input|button):[1-9]\d?$/).optional(),
});
const layoutResult = z.object({
  elements: z.array(element).max(600), screenshotHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  image: z.string().max(3_740_000).optional(),
});
export type PreviewElement = z.infer<typeof element> & {sourceLine?:number;cssLines?:number[]};
export type PreviewInspection = {
  ready: boolean; status: "ready" | "failed" | "unavailable";
  summary: string; evidence: DebugEvidence[]; checks: Observation[]; elements: PreviewElement[]; screenshotHash?: string;
};

export function horizontalRegression(viewport: DebugPlan["viewport"], before: PreviewInspection | undefined,
  after: PreviewInspection): Observation | undefined {
  const root = (page?: PreviewInspection) => page?.elements.find(e => e.tag === "root");
  const previous = root(before)?.overflowX;
  const current = root(after)?.overflowX;
  const device = viewport === "mobile" ? "手机 390×844" : "桌面 1120×800";
  if (current === undefined || (before && previous === undefined)) return {
    id: "overflow_" + viewport, status: "needs_review", expected: device + " 核对横向溢出",
    actual: "无法读取文档宽度", detail: after.summary,
  };
  if (current > (previous ?? 0)) return {
    id: "overflow_" + viewport, status: "failed", expected: device + " 不增加横向溢出",
    actual: "横向溢出 " + current + " px", detail: after.summary,
  };
}
type Result = { checks: Observation[]; evidence: DebugEvidence[]; layout?: z.infer<typeof layoutResult> };

function compareMeasure(test: PreviewTest, items: PreviewElement[]): Observation {
  const matches = items.filter(item => item.ref === test.ref);
  const actual = matches.length === 1 ? matches[0][test.metric] : undefined;
  const expected = test.ref + " " + test.metric + " " + test.op + " " + test.value;
  if (actual === undefined || (test.metric !== "visible" && !matches[0].visible)) {
    return { id: test.id, status: "needs_review", expected, actual: "未取得对应测量值",
      detail: "元素引用已失效、当前不可见或该属性不能可靠测量。" };
  }
  const ok = test.op === "=" ? actual === test.value : test.op === "<=" ? actual <= test.value : actual >= test.value;
  return { id: test.id, status: ok ? "passed" : "failed", expected, actual: String(actual),
    detail: "来自隔离浏览器当前首屏的实测值。" };
}

type InspectInput = Omit<Input, "plan"> & { viewport?: DebugPlan["viewport"]; tests?: unknown };
export type CapturedPreview = {
  width: number; height: number; image: string; elements: PreviewElement[]; summary: string;
};

function inspectionPlan(viewport: DebugPlan["viewport"], open: string[] = []): DebugPlan {
  const steps: DebugPlan["steps"] = [{ action: "wait", ms: 300 }];
  for (const target of open) steps.push({ action: "click", target }, { action: "wait", ms: 350 });
  return {
    viewport, goal: "检查应用首屏", digest: "inspection", steps,
    checks: [{ id: "load", role: "regression", title: "首屏运行", target: "@page",
      assert: "noError", required: true, after: steps.length }],
  };
}

// 只在隔离 Web 预览执行经原有动作校验的可见按钮点击。未进入目标界面时不使用首屏替代。
export async function inspectPaint(input: Omit<Input, "plan">, open: string[], viewport: DebugPlan["viewport"]) {
  if (!input.artifact.web || open.length > 3) return;
  const result = await run({ ...input, plan: inspectionPlan(viewport, open) }, true, "inspect");
  if (result.checks[0]?.status === "passed") return result.layout?.elements;
}

function layoutSummary(all: PreviewElement[]) {
  const overflow = all[0]?.overflowX;
  const vertical = all[0]?.overflowY;
  const shown = all.filter(e => e.visible && e.inView > 0);
  const sizes = shown.filter(e => e.lines).map(e => e.fontSize);
  const covered = shown.filter(e => e.target && (e.covered ?? 0) >= 50).length;
  return "首屏已加载" + (overflow ? "，横向溢出 " + overflow + " px" : "") +
    (vertical ? "，文档超出首屏 " + vertical + " px" : "") +
    (sizes.length ? "，文字 " + Math.min(...sizes) + "–" + Math.max(...sizes) + " px" : "") +
    (covered ? "，" + covered + " 个控件至少一半采样点被遮挡" : "");
}

// 仅在显式请求视觉工具时回传一次性图片，不要将返回对象写入任务、日志或证据表。
export async function capturePreview({ viewport = "desktop", ...input }: Omit<InspectInput, "tests">): Promise<CapturedPreview> {
  const result = await run({ ...input, plan: inspectionPlan(viewport) }, true, "capture");
  const { elements = [], image } = result.layout ?? {};
  if (input.signal?.aborted) throw new Error("已取消预览截图。");
  if (result.checks[0]?.status === "failed") throw new Error("首屏未能正常运行，未提供截图。");
  if (result.checks[0]?.status !== "passed" || !image?.startsWith("data:image/png;base64,"))
    throw new Error("未取得可用的脱敏预览截图。");
  const header = Buffer.from(image.slice(22, 54), "base64");
  if (header.length !== 24 || header.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
    throw new Error("预览图像格式无效。");
  const width = header.readUInt32BE(16), height = header.readUInt32BE(20);
  if (width !== (viewport === "mobile" ? 390 : 1120) || height !== (viewport === "mobile" ? 844 : 800))
    throw new Error("预览图像与布局坐标不一致。");
  return { width, height, image, elements: elements.filter(e => e.visible && e.inView > 0).map(sourceHints(input.spec.web)),
    summary: width + "×" + height + " " + layoutSummary(elements) + "。已遮蔽表单输入与识别出的敏感区域。" };
}

export async function inspectPreview(input: InspectInput): Promise<PreviewInspection> {
  if (input.tests !== undefined || !input.artifact?.hash || !input.spec?.web) return inspect(input);
  // Only the initial layout snapshot can be shared. Never cache clicks, fresh checks or data operations.
  const key = [input.artifact.hash, input.viewport ?? "desktop", input.timeoutMs, input.spec.appName, input.spec.accent];
  return reuse("inspection", JSON.stringify(key), () => inspect(input), page => page.ready, input.signal);
}

async function inspect({ viewport = "desktop", tests = [], ...input }: InspectInput): Promise<PreviewInspection> {
  const parsed = previewTests.safeParse(tests);
  const id = viewport === "mobile" ? "preview_mobile" : "preview_desktop";
  const unavailable = (summary: string): PreviewInspection => ({
    status: "unavailable", ready: false, summary, elements: [],
    checks: parsed.success ? parsed.data.map(t => compareMeasure(t, [])) : [],
    evidence: [{ id, code: "preview.unavailable", source: "browser", summary }],
  });
  if (!parsed.success) return unavailable("临时检查项无效，未执行。");
  const result = await run({ ...input, plan: inspectionPlan(viewport) }, true, "inspect");
  const load = result.checks[0];
  if (load?.status !== "failed" && load?.status !== "passed") return unavailable(load?.detail || "未能读取预览。");
  if (load.status === "passed" && !result.layout?.elements.length) return unavailable("未能读取首屏布局。");
  const all = result.layout?.elements ?? [];
  const status = load.status === "passed" ? "ready" : "failed";
  const checks = parsed.data.map(test => compareMeasure(test, status === "ready" ? all : []));
  const device = viewport === "mobile" ? "手机 390×844" : "桌面 1120×800";
  const summary = device + " " + (status === "ready" ? layoutSummary(all) : load.actual + "。" + load.detail);
  const evidence: DebugEvidence[] = [{ id, code: "preview." + status, source: "browser", summary }];
  for (const e of all.filter(item => item.collapsedGrid).slice(0, 3)) {
    evidence.push({ id: id + "_grid_" + e.ref, code: "preview.collapsed_grid", source: "browser",
      summary: device + " 网格声明未生效，容器 " + e.width + "×" + e.height + " px，display=" + e.display +
        "，" + e.collapsedGrid + " 个直接子项均无面积。请检查布局类是否有对应 CSS 定义。" });
  }
  for (const e of all.filter(item => item.tag === "canvas" && item.visible).slice(0, 3)) {
    evidence.push({ id: id + "_" + e.ref, code: "preview.layout", source: "browser",
      summary: device + " 画布显示尺寸 " + e.width + "×" + e.height + " px，位置 " + e.x + "," + e.y +
        (e.covered === undefined ? "" : "，当前状态遮挡采样 " + e.covered + "%") });
  }
  const groups = all.filter(e => e.visible && (e.cells ?? 0) >= 4 &&
    (e.display === "grid" || e.display === "flex" || e.cells! > e.children));
  for (const row of groups.sort((a,b) => b.cells! - a.cells!).slice(0, 3)) {
    evidence.push({ id: id + "_" + row.ref, code: "preview.layout", source: "browser",
      summary: device + " " + row.tag + " " + row.ref + " 实测 " + row.width + "×" + row.height + " px，" +
        row.cells + " 项分布在 " + row.rows + " 个纵坐标、" + row.cols + " 个横坐标" });
  }
  // 仅发有限数量的结构和数值信息；优先本轮引用、异常位置及交互控件。
  const priority = (e: PreviewElement) => {
    if (e.collapsedGrid) return 5;
    if (e.tag === "root" || parsed.data.some(t => e.ref === t.ref)) return 4;
    if (e.overflowX || (e.contrast ?? 21) < 3 || (e.cells ?? 0) >= 4 || (e.covered ?? 0) >= 50) return 3;
    return /^(?:button|a|input|select|textarea|canvas|output|h[1-6])$/.test(e.tag) ? 2 : 1;
  };
  const elements = [...all].sort((a,b) => priority(b) - priority(a)).slice(0, 32).map(({ paintKeys: _, ...e }) => e);
  evidence.push(...result.evidence.filter(e => e.code === "runtime").slice(0, 3)
    .map(e => ({ ...e, id: id + "_" + e.id })));
  return { status, ready: status === "ready", summary, evidence, checks, elements, screenshotHash: result.layout?.screenshotHash };
}

function sourceLocation(artifact: BuildArtifact, firstLine: number, line: number, column: number) {
  if (!firstLine) return;
  const map = artifact.previewMap;
  const segments = map?.lines[line - firstLine];
  if (!map || !segments) return;
  let match: (typeof segments)[number] | undefined;
  for (const segment of segments) {
    if (segment[0] >= column) break;
    match = segment;
  }
  if (match?.length !== 4) return;
  const file = map.files[match[1]];
  if (!/^src\/(?:[\w-]+\/)*[\w.-]+\.tsx?$/.test(file)) return;
  return { file, line: match[2] + 1, column: match[3] + 1 };
}

export async function runChecks(input: Input): Promise<Observation[]> {
  return (await run(input, false)).checks;
}

export async function runDebugObservation(input: Input): Promise<Result> {
  return run(input, true);
}

async function run({ plan, spec, artifact, signal, timeoutMs = 45000 }: Input, probe: boolean,
  mode: "run" | "inspect" | "capture" = "run"): Promise<Result> {
  const inspect = mode !== "run", capture = mode === "capture";
  if (!Array.isArray(plan?.checks)) return { checks: [], evidence: [] };
  let settled = false;
  const unknown = (detail: string, reason: string): Result => {
    if (!settled) traceStep("BROWSER", reason, { field: mode });
    settled = true;
    return { evidence: [], checks: plan.checks.map(c => ({
      id: c?.id, status: "needs_review", expected: "获得可核验证据", actual: "未可靠完成", detail,
    })) };
  };
  if (!valid(plan) || !artifact?.js || !!spec.web !== !!artifact.web)
    return unknown("计划不合规或应用产物不匹配。", "invalid_input");
  if (signal?.aborted) return unknown("本次验证已取消。", "cancelled");
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) return unknown("运行验证超时。", "timeout");
  const env = { ...browserEnvironment(), ATOMS_LLM_DISABLED: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const children: ChildProcessWithoutNullStreams[] = [];
  const exits: Promise<void>[] = [];
  let dir: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  let permit: Awaited<ReturnType<typeof acquireBrowser>> = null;
  try {
    const page = spec.web && webResponse({ artifact, title: spec.appName, accent: spec.accent, diagnostics: inspect }, true);
    const html = await page?.text();
    if (!page) dir = await mkdtemp(path.join(tmpdir(), "atoms-debug-"));
    permit = await acquireBrowser(timeoutMs, signal);
    if (!permit) return signal?.aborted ? unknown("本次验证已取消。", "cancelled") : unknown("隔离浏览器繁忙，未完成本次验证。", "busy");
    const remaining = permit.remaining;
    return await new Promise<Result>((resolve) => {
      const fail = () => resolve(unknown("隔离浏览器或临时数据接口不可用，请核对运行环境。", "tool_failed"));
      cancel = () => resolve(unknown("本次验证已取消。", "cancelled"));
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) return cancel();
      timer = setTimeout(() => resolve(unknown("运行验证超时，未取得完整结果。", "timeout")), remaining);
      function launch(command: string, args: string[], receive: (msg: string) => void) {
        const child = spawn(command, args, { windowsHide: true,
          env: dir ? { ...env, ATOMS_DATA_DIR: dir } : env, stdio: "pipe" });
        children.push(child);
        exits.push(new Promise(done => child.once("close", () => { done(); fail(); })));
        child.on("error", fail);
        child.stdin.on("error", fail);
        child.stderr.resume();
        let bytes = 0;
        child.stdout.on("data", chunk => { if ((bytes += chunk.length) > (capture ? 4_500_000 : 4_000_000)) fail(); });
        createInterface({ input: child.stdout }).on("line", line => {
          try { receive(line); } catch { fail(); }
        });
        return child;
      }
      const qa = path.join(process.cwd(), "src/lib/qa");
      let db: ChildProcessWithoutNullStreams | undefined;
      let firstLine = 0;
      const browser = launch(pythonExecutable(), ["-X", "utf8", path.join(qa, "debug.py")], line => {
        const answer = JSON.parse(line);
        if (db && answer.request) {
          db.stdin.write(JSON.stringify(answer.request) + "\n");
          return;
        }
        if (!Array.isArray(answer.checks) || answer.checks.length !== plan.checks.length) return fail();
        const rows = answer.checks.map((row: Observation, i: number) => {
          if (row.id !== plan.checks[i].id || !["passed","failed","needs_review","skipped"].includes(row.status) ||
              [row.expected, row.actual, row.detail].some(v => typeof v !== "string" || v.length > 300)) throw Error();
          return { id: row.id, status: row.status, expected: row.expected, actual: row.actual, detail: row.detail };
        });
        const evidence: DebugEvidence[] = [];
        const labels = new Map([["input","真实输入事件"],["frame","动画帧回调执行"],["timer","计时回调执行"],
          ["draw","已连接画布绘制调用"],["dom","应用根节点内容变动"]]);
        if (probe && Array.isArray(answer.evidence)) for (const item of answer.evidence.slice(0, 80)) {
          if (!item || !Number.isInteger(item.step) || item.step < 0 || item.step > plan.steps.length) continue;
          const next = { id: "browser_" + (evidence.length + 1), source: "browser" as const, step: item.step };
          if (item.code === "runtime") {
            const frames: number[][] = Array.isArray(item.frames) ? item.frames.slice(0, 8)
              .filter((row: unknown) => Array.isArray(row) && row.length === 2 &&
                row.every(n => Number.isSafeInteger(n) && n > 0 && n <= 9999999)) : [];
            const position = frames.map(([line, column]) => sourceLocation(artifact, firstLine, line, column)).find(Boolean);
            const summary = "捕获浏览器运行异常" + (!position && frames.length ? "，预览第 " + frames[0][0] + " 行" : "");
            evidence.push({ ...next, code: "runtime", summary, ...(position && { location: position }) });
          } else {
            const label = labels.get(item.code);
            const count = item.count;
            if (label && Number.isSafeInteger(count) && count > 0 && count <= 100000)
              evidence.push({ ...next, code: item.code, summary: label + " " + count + " 次" });
          }
        }
        // 汇总层还会限制证据数，优先保留异常，再按操作顺序展示其余计数。
        const runtime = evidence.filter(item => item.code === "runtime");
        const measured = inspect && layoutResult.safeParse(answer.layout);
        const layout = capture && measured && !measured.success
          ? layoutResult.safeParse({ elements: [], image: answer.layout?.image }) : measured;
        settled = true;
        resolve({ checks: rows, evidence: [...runtime, ...evidence.filter(item => item.code !== "runtime")],
          ...(layout && layout.success && { layout: layout.data }) });
      });
      const send = (data: { html?: string; policy: string | null; [key: string]: unknown }) => {
        const normalized = data.html?.replace(/\r\n?/g, "\n") ?? "";
        const marker = artifact.web ? "try {\n" : '<script type="module">\n';
        // 开启诊断时沙箱会在 try 之前加入监控脚本。以真实产物前缀定位，避免匹配用户代码内同名块。
        const offset = normalized.indexOf(marker + artifact.js.replace(/\r\n?/g, "\n")
          .replace(/<\/script/gi, tag => "<\\/" + tag.slice(2)).slice(0, 64));
        if (probe && offset >= 0) firstLine = normalized.slice(0, offset + marker.length).split("\n").length;
        browser.stdin.write(JSON.stringify({ ...data, steps: plan.steps,
        checks: plan.checks.map(({ id, assert, target, from, expected, after }) =>
          ({ id, assert, target, from, expected, after })), viewport: plan.viewport, probe, inspect, capture }) + "\n");
      };
      if (page) send({ html, policy: page.headers.get("content-security-policy"),
        arithmetic: candidateCalculation(plan.goal) });
      else {
        db = launch(process.execPath, [path.join(qa, "debug-data.ts")], line => {
          const reply = JSON.parse(line);
          if (!reply.pid) return void browser.stdin.write(line + "\n");
          send({ html: renderPreviewHtml({ artifact, title: spec.appName, accent: spec.accent,
            projectId: reply.pid, token: reply.token }), pid: reply.pid, token: reply.token, base: basePath,
            collections: spec.collections.map(c => c.name),
            policy: "sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline'; " +
              "style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'" });
        });
        db.stdin.write(JSON.stringify({ spec, artifact }) + "\n");
      }
    });
  } catch {
    return unknown("未能启动隔离验证。", "launch_failed");
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await Promise.all(exits);
    permit?.release();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
