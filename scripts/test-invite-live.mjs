// Create and modify a real application only on an isolated, invitation-enabled loopback instance.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { local } from "./p06-local.mjs";

assert.ok(process.argv.includes("--live"), "真实生成需显式指定 --live");
const code = randomBytes(24).toString("base64url");
await local(async ({ base, meter, sleep }) => {
  let cookie = "";
  async function request(path, data, editor = true) {
    const r = await fetch(base + "/api/" + path, {
      headers: { "Content-Type": "application/json", cookie: editor ? cookie : "" },
      ...(data && { method: "POST", body: JSON.stringify(data) }),
    });
    const result = await r.json();
    if (path === "invite" && r.ok) cookie = r.headers.get("set-cookie").split(";")[0];
    if (data && !editor) {
      assert.ok([403, 404].includes(r.status));
      return;
    }
    assert.ok(r.ok, path + " HTTP " + r.status + " " + (result.error || ""));
    return result;
  }
  async function ready(id) {
    for (let step = 0; step < 500; step++) {
      const { run } = await request("runs/" + id);
      if (run.finishedAt) {
        assert.equal(run.status, "ready", run.error);
        assert.equal(run.source, "llm");
        return run;
      }
      await sleep(500);
    }
    throw Error("等待生成超时");
  }
  const create = { requestId: "first", prompt: "直接创建持久化的数据管理应用「书目登记」，仅图书一个模块。依次包含书名（必填文本）、作者（可选文本）、馆藏号（可选文本）。支持新增、搜索、编辑、删除，刷新后保留记录。" };
  await request("projects", create, false);
  assert.equal(meter.length, 0);
  await request("invite", { code });
  const { project, run } = await request("projects", create);
  const first = await ready(run.id);
  const path = "projects/" + project.id;
  const initial = await request(path, null, false);
  assert.equal(initial.versions.length, 1);
  assert.equal(first.usage.requests, meter.length);
  const change = { requestId: "second", prompt: "给图书新增一个书架字段，类型为可选文本。保留原有字段和已有记录。",
    baseVersionId: initial.project.draftVersionId, debug: true };
  await request(path + "/runs", change, false);
  assert.equal(first.usage.requests, meter.length);
  const { proposal } = await request(path + "/runs", change);
  assert.ok(proposal?.source === "llm");
  const confirm = path + "/proposals/" + proposal.id;
  await request(confirm, { action: "confirm" }, false);
  assert.equal((await request(path)).versions.length, 1);
  const result = await request(confirm, { action: "confirm" });
  await ready(result.run.id);
  const updated = await request(path, null, false);
  assert.equal(updated.versions.length, 2);
  assert.ok(updated.project.spec.collections[0].fields.some(f => f.label.includes("书架")));
  assert.equal(first.usage.requests + proposal.usage.requests, meter.length);
  console.log("PASS 持码者真实创建和修改，未验证访客只读两版且拒绝写操作", first.usage.requests, proposal.usage.requests);
}, { ATOMS_INVITE_REQUIRED: "1", ATOMS_INVITE_CODES: code, ATOMS_SHARED_DEMO: "1" });
