// Against a local server with its configured model enabled. Uses a fresh anonymous project.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, client, confirmProposal } from "./client.mjs";

const author = client();
const visitor = client();
const started = Date.now();
async function api(path, body) {
  const res = await author(BASE + path, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const json = await res.json();
  assert.ok(res.ok, json.error || ("HTTP " + res.status));
  return json;
}
async function ready({ run }) {
  const end = Date.now() + 350_000;
  while (Date.now() < end) {
    const { run: current } = await api("/api/runs/" + run.id);
    if (current.status === "ready") {
      assert.equal(current.source, "llm");
      return current;
    }
    assert.ok(!current.finishedAt, current.error);
    await sleep(800);
  }
  assert.fail("等待生成超时");
}

const prompt = process.env.WEB_TEST_CREATE ||
  "做一个中文实时字数统计工具，空文本框用于输入，显示不含空白的字符数，提供清空按钮。采用米白色与松绿色，简洁且适合手机。";
const edit = process.env.WEB_TEST_EDIT ||
  "增加实时的非空行数统计，保留原来的字符数和清空按钮，标题改为「文字刻度」。";
const first = await api("/api/projects", { prompt });
const path = "/api/projects/" + first.project.id;
const v1 = await ready(first);
const before = await api(path);
assert.ok(before.project.spec.web && !before.project.spec.web.template);
assert.ok(before.files["src/App.tsx"] && before.files["src/styles.css"]);
console.log("AI V1", v1.model, before.project.spec.web.title, Math.round((Date.now() - started) / 1000), "s");
const review = await api(path + "/runs", { prompt: edit });
assert.equal(review.proposal?.source, "llm", review.exchange?.text || review.error);
assert.equal((await api(path)).versions.length, 1);
await ready(await confirmProposal(author, first.project.id, review));
const after = await api(path);
assert.equal(after.versions.length, 2);
assert.ok(after.files["src/App.tsx"] !== before.files["src/App.tsx"] ||
  after.files["src/styles.css"] !== before.files["src/styles.css"]);
const deployment = await api(path + "/publish", {
  versionId: after.project.draftVersionId, expectedDeploymentId: null,
});
const publicPage = await visitor(BASE + deployment.url);
assert.equal(publicPage.status, 200);
assert.match(publicPage.headers.get("content-security-policy"), /connect-src 'none'/);
assert.doesNotMatch(await publicPage.text(), /window\.__ATOMS__/);
console.log("AI V2", after.project.spec.web.title, Math.round((Date.now() - started) / 1000), "s");
console.log("PASS 真实模型生成、源码迭代、确认、发布", BASE + deployment.url);
