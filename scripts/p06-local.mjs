import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";

// Instrument only this disposable child. No prompt, content, key or response is logged.
if (process.env.P06_LOCAL_METER === "1") {
  assert.ok(process.send && /[\\/]atoms-p04-[\w-]+$/.test(process.env.ATOMS_DATA_DIR));
  const send = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const parsed = new URL(typeof url === "string" ? url : url.url ?? url.href);
    if (parsed.hostname === "127.0.0.1") return send(url, opts);
    const body = JSON.parse(opts?.body ?? "{}");
    assert.ok(parsed.protocol === "https:" && parsed.pathname.endsWith("/chat/completions") &&
      body.model === process.env.P06_EXPECT_MODEL && process.env.ATOMS_LLM_DISABLED === "0");
    const content = body.messages[1].content;
    const heavy = /"tsx"|"component"|"styles"|"controls"|data:image|export default|出现开放提示|可见内容不匹配/.test(content);
    process.send({ meter: true, heavy, chars: content.length });
    return send(url, opts);
  };
}
export async function local(work, settings = {}) {
  const live = process.argv.includes("--live");
  Object.assign(process.env, { ATOMS_LLM_DISABLED: live ? "0" : "1", ATOMS_SHARED_DEMO: "0",
    ATOMS_AGENT_READONLY: "1", ATOMS_CONCURRENCY: "2", NEXT_TELEMETRY_DISABLED: "1" }, settings);
  const env = await isolated();
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const prefix = JSON.parse(await readFile(".next/required-server-files.json", "utf8")).config.basePath;
  const base = "http://127.0.0.1:" + port + prefix;
  const server = spawn(process.execPath, ["--import", "./scripts/p06-local.mjs", "node_modules/next/dist/bin/next",
    "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, P06_EXPECT_MODEL: live ? env.llm.llmModel("TASK") : "", P06_LOCAL_METER: "1", NEXT_PUBLIC_ATOMS_BASE_PATH: prefix },
    windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const meter = [];
  server.on("message", data => { if (data.meter) meter.push(data); });
  const author = () => {
    const raw = randomBytes(32).toString("hex");
    const owner = env.store.digest("atoms_author:" + raw);
    async function api(path, body, status = 200) {
      const r = await fetch(base + "/api/" + path, {
        headers: { cookie: "atoms_author=" + raw, "content-type": "application/json" },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
      });
      const data = await r.json();
      assert.equal(r.status, status, path.split("/").at(-1) + " returned " + r.status + " " + (data.error ?? "").slice(0, 70));
      return data;
    }
    async function fixture(kind, custom) {
      const item = await seed(env, kind, custom);
      env.store.agentTransaction(db => db.prepare("UPDATE projects SET owner=? WHERE id=?").run(owner, item.scope.pid));
      item.scope.owner = owner;
      return item;
    }
    return { api, fixture, owner, raw };
  };
  try {
    for (let i = 0; i < 100; i++) {
      if ((await fetch(base + "/api/projects").catch(() => null))?.ok) break;
      assert.ok(i < 99 && server.exitCode === null, "服务未就绪");
      await sleep(150);
    }
    await work({ env, base, meter, live, author, sleep });
  } finally {
    if (server.exitCode === null) {
      const done = once(server, "exit");
      server.kill();
      await done;
    }
    console.log("LLM requests:", meter.length);
  }
}
