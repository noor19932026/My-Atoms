// 独立 Node 24 进程。仅在本轮新建的空目录加载平台存储与真实记录接口，不监听端口。
import { registerHooks } from "node:module";
import { createInterface } from "node:readline";
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Spec } from "../types";

async function serve() {
  const dir = process.env.ATOMS_DATA_DIR;
  if (!dir || !path.basename(dir).startsWith("atoms-debug-") || readdirSync(dir).length ||
      process.env.ATOMS_LLM_DISABLED !== "1") throw Error();
  const file = (name: string) => pathToFileURL(path.resolve("src", name + ".ts")).href;
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (name === "@/lib/store") name = file("lib/store");
    if (name === "next/server") name += ".js";
    return next(name, ctx);
  } });
  const store = await import(file("lib/store"));
  const api = await import(file("app/api/runtime/[projectId]/[collection]/route"));
  hooks.deregister();
  let spec: Spec | undefined;
  const pid = store.uid("p_"), owner = store.uid("test_");
  let token = "";
  const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
  for await (const line of createInterface({ input: process.stdin })) {
    const msg = JSON.parse(line);
    if (!spec) {
      const shape: Spec = msg.spec;
      if (!shape || shape.web) throw Error();
      spec = shape;
      const now = Date.now();
      const run = { id: store.uid("run_"), projectId: pid, mode: "create", prompt: "隔离运行",
        status: "queued", phase: "queued", credits: 0, startedAt: now, heartbeatAt: now };
      store.beginRun(run, { owner, project: { id: pid, slug: pid, name: shape.appName, prompt: run.prompt,
        createdAt: now, updatedAt: now, status: "draft", spec: null } });
      for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, phase, phase);
      store.commitVersion(run, "临时版本", shape, {}, msg.artifact);
      token = store.issueGrant(pid, owner, "preview", store.ownedProject(owner, pid).draftVersionId);
      send({ pid, token });
      continue;
    }
    const { method, collection, id, body } = msg;
    if (!["GET", "POST", "PATCH", "DELETE"].includes(method) ||
        !spec.collections.some(row => row.name === collection) ||
        (id && !/^r_[a-f0-9]{32}$/.test(id)) || (body && (typeof body !== "string" || body.length > 32768))) throw Error();
    const nextUrl = new URL("https://debug.invalid/");
    if (id) nextUrl.searchParams.set("id", id);
    const req = Object.assign(new Request(nextUrl, { method, headers: {
      "content-type": "application/json", "x-app-token": token,
    }, body: body || undefined }), { nextUrl });
    const response: Response = await api[method](req, { params: Promise.resolve({ projectId: pid, collection }) });
    send({ status: response.status, json: await response.json() });
  }
}
serve().catch(() => process.exit(1));
