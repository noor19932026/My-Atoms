import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { renderPreviewHtml, type BuildArtifact } from "../builder";
import type { DebugEvidence, DebugPlan, Observation } from "../debug/types";
import type { Spec } from "../types";
import { webResponse } from "../web/render";
import { basePath } from "../app-path";
import { browserEnvironment, pythonExecutable } from "./python";
import { candidateCalculation } from "./service";

type Input = { plan: DebugPlan; spec: Spec; artifact: BuildArtifact; signal?: AbortSignal; timeoutMs?: number };

const actions = new Set(["click", "fill", "press", "tap", "observe", "wait", "reload"]);
const assertions = new Set(["changed", "stable", "progress", "equals", "contains", "visible", "hidden",
  "count", "motion", "direction", "restarted", "persisted", "absent", "noError"]);
function valid(plan: DebugPlan) {
  const short = (s: unknown, n: number) => typeof s === "string" && s.length <= n &&
    !/[\u0000-\u001f<>]|(?:https?|file|javascript|blob|data):|(?:document|window|globalThis|process)\s*\.|=>|(?:fetch|require|eval|exec|import)\s*\(|(?:password|token|api[_-]?key|密钥|密码)\s*[:=]/i.test(s);
  const safe = (s: string) => short(s, 90) && !!s.trim() &&
    !/(?:css|xpath|text)=|\/\/|[{}]|^\s*[#.\[]|密码|口令|密钥|password|cookie|token/i.test(s) &&
    (!s.startsWith("@") || /^@(canvas|page|output|list|row|status|(?:input|button):[1-9]\d?)$/.test(s));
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
    if (!c || !assertions.has(c.assert) || !safe(c.target) || !short(c.id, 40) || !c.id || ids.has(c.id) ||
        Object.keys(c).some(k => !["id","title","assert","target","expected","from","role","required","after"].includes(k)) ||
        (["changed","stable","restarted"].includes(c.assert) && !c.from) ||
        !Number.isInteger(c.after) || c.after < 1 || c.after > plan.steps.length ||
        (c.from !== undefined && ((snapshots.get(c.from) ?? Infinity) >= c.after ||
          plan.steps[snapshots.get(c.from)! - 1]?.target !== c.target)) ||
        (c.expected !== undefined && !short(c.expected, 120)) ||
        (c.assert === "count" && !/^\d{1,4}$/.test(c.expected ?? "")) ||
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

type Result = { checks: Observation[]; evidence: DebugEvidence[] };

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

async function run({ plan, spec, artifact, signal, timeoutMs = 45000 }: Input, probe: boolean): Promise<Result> {
  if (!Array.isArray(plan?.checks)) return { checks: [], evidence: [] };
  const unknown = (detail: string): Result => ({ evidence: [], checks: plan.checks.map(c => ({
    id: c?.id, status: "needs_review", expected: "获得可核验证据", actual: "未可靠完成", detail,
  })) });
  if (!valid(plan) || !artifact?.js || !!spec.web !== !!artifact.web)
    return unknown("计划不合规或应用产物不匹配。");
  if (signal?.aborted) return unknown("本次验证已取消。");
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) return unknown("运行验证超时。");
  const env = { ...browserEnvironment(), ATOMS_LLM_DISABLED: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const children: ChildProcessWithoutNullStreams[] = [];
  const exits: Promise<void>[] = [];
  let dir: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const page = spec.web && webResponse({ artifact, title: spec.appName, accent: spec.accent }, true);
    const html = await page?.text();
    if (!page) dir = await mkdtemp(path.join(tmpdir(), "atoms-debug-"));
    return await new Promise<Result>((resolve) => {
      const fail = () => resolve(unknown("隔离浏览器或临时数据接口不可用，请核对运行环境。"));
      cancel = () => resolve(unknown("本次验证已取消。"));
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) return cancel();
      timer = setTimeout(() => resolve(unknown("运行验证超时，未取得完整结果。")), Math.min(timeoutMs, 120000));
      function launch(command: string, args: string[], receive: (msg: string) => void) {
        const child = spawn(command, args, { windowsHide: true,
          env: dir ? { ...env, ATOMS_DATA_DIR: dir } : env, stdio: "pipe" });
        children.push(child);
        exits.push(new Promise(done => child.once("close", () => { done(); fail(); })));
        child.on("error", fail);
        child.stdin.on("error", fail);
        child.stderr.resume();
        let bytes = 0;
        child.stdout.on("data", chunk => { if ((bytes += chunk.length) > 4_000_000) fail(); });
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
        resolve({ checks: rows, evidence: [...runtime, ...evidence.filter(item => item.code !== "runtime")] });
      });
      const send = (data: { html?: string; policy: string | null; [key: string]: unknown }) => {
        const normalized = data.html?.replace(/\r\n?/g, "\n") ?? "";
        const marker = artifact.web ? "<script>try {\n" : '<script type="module">\n';
        const offset = normalized.lastIndexOf(marker);
        if (probe && offset >= 0) firstLine = normalized.slice(0, offset + marker.length).split("\n").length;
        browser.stdin.write(JSON.stringify({ ...data, steps: plan.steps,
        checks: plan.checks.map(({ id, assert, target, from, expected, after }) =>
          ({ id, assert, target, from, expected, after })), viewport: plan.viewport, probe }) + "\n");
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
    return unknown("未能启动隔离验证。");
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await Promise.all(exits);
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
