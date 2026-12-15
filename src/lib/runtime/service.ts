import path from "node:path";
import { fork, type ChildProcess } from "node:child_process";
import { features } from "../features";
import { getVersion, getArtifact, issueGrant, ownedProject, digest } from "../store";
import { serveApp } from "../app-page";

type Slot = { child: ChildProcess; owner: string; version: string; web: boolean; startedAt: number; requests: number;
  ready: boolean; pending: Map<number, (msg?: Reply) => void> };
type Reply = { seq: number; version: string; ready?: boolean; html?: string; headers?: Record<string, string> };
type Pool = { slots: Map<string,Slot>; stopped: Set<string>; sequence: number };
const shared = globalThis as typeof globalThis & { __atomsProjectPool?: Pool };
const pool: Pool = shared.__atomsProjectPool ??= { slots: new Map(), stopped: new Set(), sequence: 0 };
const disabled = () => process.env.ATOMS_PROJECT_SERVICES === "off";
const changed = () => new Error("运行版本已变化，请刷新草稿。");
function stop(pid: string, slot: Slot) {
  if (pool.slots.get(pid) === slot) pool.slots.delete(pid);
  for (const done of slot.pending.values()) done();
  if (slot.child.connected) slot.child.disconnect();
  if (slot.child.exitCode === null && !slot.child.killed) slot.child.kill();
}

function call(slot: Slot, payload: object): Promise<Reply> {
  if (slot.pending.size >= 8 || !slot.child.connected) return Promise.reject(changed());
  return new Promise((resolve, reject) => {
    const seq = ++pool.sequence;
    const timer = setTimeout(() => slot.pending.get(seq)?.(), 12000);
    slot.pending.set(seq, reply => {
      clearTimeout(timer);
      slot.pending.delete(seq);
      if (!reply || reply.version !== slot.version) reject(changed());
      else resolve(reply);
    });
    slot.child.send({ seq, ...payload }, err => { if (err) slot.pending.get(seq)?.(); });
  });
}

export function runtimeState(owner: string, pid: string) {
  const project = ownedProject(owner,pid);
  if (!project) throw changed();
  const slot = pool.slots.get(pid);
  if (!slot || slot.owner !== owner || !slot.ready) return { status:"stopped" as const };
  return { status:slot.version === project.draftVersionId ? "running" as const : "stale" as const,
    versionId:slot.version, startedAt:slot.startedAt, requests:slot.requests };
}

export async function controlRuntime(owner: string, pid: string, versionId: string, action:"start"|"restart"|"stop") {
  if (!versionId || ownedProject(owner,pid)?.draftVersionId !== versionId) throw changed();
  const previous = pool.slots.get(pid);
  if (previous && previous.owner !== owner) throw changed();
  if (action === "stop") {
    if (previous) stop(pid,previous);
    pool.stopped.add(pid);
    if (pool.stopped.size > 1000) pool.stopped.delete(pool.stopped.values().next().value!);
    return runtimeState(owner,pid);
  }
  if (disabled()) throw new Error("当前环境已停用项目进程。");
  if (previous && !previous.ready) throw new Error("项目正在启动，请稍后刷新。");
  if (previous?.version === versionId && action === "start") return runtimeState(owner,pid);
  const max = Math.min(16, Math.max(1, Math.floor(Number(process.env.ATOMS_PROJECT_SERVICE_LIMIT) || 4)));
  if (!previous && pool.slots.size >= max) throw new Error("运行名额已满，请稍后再试或停止空闲项目。");
  const version = getVersion(pid, versionId);
  const artifact = version && getArtifact(pid, version.artifactHash);
  if (!version || !artifact || !!artifact.web !== !!version.spec.web ||
      digest(JSON.stringify(version.files)) !== artifact.hash) throw changed();
  if (previous) stop(pid, previous);
  const child = fork(path.resolve("src/lib/runtime/project-worker.mjs"), [], {
    execArgv:["--max-old-space-size=128","--disable-warning=MODULE_TYPELESS_PACKAGE_JSON"],
    env:{ NODE_ENV:process.env.NODE_ENV, SYSTEMROOT:process.env.SYSTEMROOT,
      NEXT_PUBLIC_ATOMS_BASE_PATH:process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "", ATOMS_LLM_DISABLED:"1" },
    windowsHide:true, stdio:["ignore","ignore","ignore","ipc"],
  });
  const slot: Slot = { child, version:versionId, startedAt:Date.now(), owner, requests:0, web:!!artifact.web,
    ready:false, pending:new Map() };
  pool.slots.set(pid,slot);
  child.on("error", () => stop(pid, slot));
  child.once("exit", () => stop(pid,slot));
  child.on("message", raw => {
    const msg = raw as Reply;
    slot.pending.get(msg.seq)?.(msg);
  });
  try {
    const init = await call(slot, { action:"start", pid, version:versionId, artifact, artifactHash:version.artifactHash,
      title:version.spec.appName, accent:version.spec.accent });
    if (!init.ready || pool.slots.get(pid) !== slot || ownedProject(owner,pid)?.draftVersionId !== versionId)
      throw changed();
    slot.ready = true;
    pool.stopped.delete(pid);
    return runtimeState(owner,pid);
  } catch {
    stop(pid,slot);
    throw new Error("项目进程未能启动，请核对后端运行依赖和版本。");
  }
}

// 只代理有作者权限的当前预览。后台进程不监听公网端口，不继承模型密钥和数据库路径。
export async function servedPreview(owner:string, pid:string, versionId:string) {
  if (disabled() || pool.stopped.has(pid)) return null;
  let slot = pool.slots.get(pid);
  if (!slot && process.env.ATOMS_PROJECT_SERVICES !== "auto") return null;
  if (!slot || slot.version !== versionId) {
    await controlRuntime(owner,pid,versionId,"start");
    slot = pool.slots.get(pid);
  }
  if (!slot?.ready || slot.owner !== owner || ownedProject(owner,pid)?.draftVersionId !== versionId) return null;
  const reply = await call(slot, { action:"page", pid, version:versionId, diagnostics:features().diagnostics,
    token:slot.web ? undefined : issueGrant(pid,owner,"preview",versionId) });
  if (pool.slots.get(pid) !== slot || !reply.html || ownedProject(owner,pid)?.draftVersionId !== versionId) throw changed();
  slot.requests++;
  const response = slot.web ? new Response(reply.html,{headers:reply.headers}) : serveApp(reply.html,true);
  response.headers.set("x-atoms-runtime","project");
  return response;
}
