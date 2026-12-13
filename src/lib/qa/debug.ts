import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { renderPreviewHtml, type BuildArtifact } from "../builder";
import type { DebugPlan, Observation } from "../debug/types";
import type { Spec } from "../types";
import { webResponse } from "../web/render";
import { basePath } from "../app-path";
import { browserEnvironment, pythonExecutable } from "./python";
import { candidateCalculation } from "./service";

type Input = { plan: DebugPlan; spec: Spec; artifact: BuildArtifact; signal?: AbortSignal; timeoutMs?: number };

const actions = new Set(["click", "fill", "press", "tap", "observe", "wait", "reload"]);
const assertions = new Set(["changed", "stable", "progress", "equals", "contains", "visible", "hidden",
  "count", "motion", "direction", "persisted", "absent", "noError"]);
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
    if (step.action === "press" && !/^(?:Arrow(?:Up|Down|Left|Right)|Enter|Space|Escape|Backspace|Delete|Tab|Home|End|[a-zA-Z0-9]| )$/.test(step.value ?? "")) return false;
    if (step.action === "tap" && step.value !== undefined &&
        (!/^\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?$/.test(step.value) || step.value.split(",").some(v => Number(v) > 100))) return false;
    if (step.as !== undefined) {
      if (step.action !== "observe" || !short(step.as, 64) || snapshots.has(step.as)) return false;
      snapshots.set(step.as, i + 1);
    }
  }
  return plan.checks.every(c => {
    if (!c || !assertions.has(c.assert) || !safe(c.target) || !short(c.id, 40) || !c.id || ids.has(c.id) ||
        Object.keys(c).some(k => !["id","title","assert","target","expected","from","role","required","after"].includes(k)) ||
        (["changed","stable"].includes(c.assert) && !c.from) ||
        !Number.isInteger(c.after) || c.after < 1 || c.after > plan.steps.length ||
        (c.from !== undefined && ((snapshots.get(c.from) ?? Infinity) >= c.after ||
          plan.steps[snapshots.get(c.from)! - 1]?.target !== c.target)) ||
        (c.expected !== undefined && !short(c.expected, 120)) ||
        (c.assert === "count" && !/^\d{1,4}$/.test(c.expected ?? "")) ||
        (["equals", "contains", "count", "persisted", "absent", "direction"].includes(c.assert) && c.expected === undefined) ||
        (c.assert === "direction" && !["up","down","left","right"].includes(c.expected!))) return false;
    ids.add(c.id);
    return true;
  });
}

export async function runChecks({ plan, spec, artifact, signal, timeoutMs = 45000 }: Input): Promise<Observation[]> {
  if (!Array.isArray(plan?.checks)) return [];
  const unknown = (detail: string): Observation[] => plan.checks.map(c => ({
    id: c?.id, status: "needs_review", expected: "获得可核验证据", actual: "未可靠完成", detail,
  }));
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
    return await new Promise<Observation[]>((resolve) => {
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
      const browser = launch(pythonExecutable(), ["-X", "utf8", path.join(qa, "debug.py")], line => {
        const answer = JSON.parse(line);
        if (db && answer.request) {
          db.stdin.write(JSON.stringify(answer.request) + "\n");
          return;
        }
        if (!Array.isArray(answer) || answer.length !== plan.checks.length) return fail();
        const rows = answer.map((row, i) => {
          if (row.id !== plan.checks[i].id || !["passed","failed","needs_review","skipped"].includes(row.status) ||
              [row.expected, row.actual, row.detail].some(v => typeof v !== "string" || v.length > 300)) throw Error();
          return { id: row.id, status: row.status, expected: row.expected, actual: row.actual, detail: row.detail };
        });
        resolve(rows);
      });
      const send = (data: object) => browser.stdin.write(JSON.stringify({ ...data, steps: plan.steps,
        checks: plan.checks.map(({ id, assert, target, from, expected, after }) =>
          ({ id, assert, target, from, expected, after })), viewport: plan.viewport }) + "\n");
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
