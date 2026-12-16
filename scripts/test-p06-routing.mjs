import assert from "node:assert/strict";
import { local } from "./p06-local.mjs";
import { command } from "./test-p04-fixtures.mjs";

await local(async ({ env, author, meter, live }) => {
  const { api, fixture } = author();
  const site = await fixture("site");
  const path = "projects/" + site.scope.pid;
  const versionId = site.saved.draftVersionId;
  const view = { kind: "draft", ref: versionId };
  const { ticket, job } = env.jobs.enqueue(site.scope, command(env, site, "reproduce"), site.prompt);
  env.jobs.checkpoint(ticket, { ...job, status: "needs_review", message: "可见内容不匹配。", finishedAt: Date.now() });
  const body = { requestId: "q1", prompt: "刚才为什么修改失败了？", view };
  await author().api(path + "/runs", body, 404);
  await api(path + "/runs", { ...body, view: { kind: "history", ref: "unknown" } }, 409);
  await api(path + "/runs", { ...body, image: "no" }, 400);
  if (!live) {
    await api(path + "/runs", body, 503);
    assert.equal(meter.length, 0);
    console.log("PASS 未配置模型、越权、无效视图和非授权图片不执行");
    return;
  }
  const first = await api(path + "/runs", body);
  assert.match(first.exchange?.text ?? "", /可见内容不匹配.*证据/);
  assert.deepEqual(await api(path + "/runs", body), first);
  await api(path + "/runs", { ...body, prompt: "其他内容" }, 409);
  assert.equal(meter.length, 1);
  assert.equal(meter[0].heavy, false);
  assert.equal(env.jobs.getJob(site.scope).id, job.id);
  console.log("PASS 普通对话只读追问使用一次轻量模型决策，同键重发不重复");
  const shot = await api(path + "/visual?versionId=" + versionId + "&viewport=desktop");
  const part = shot.elements.find(el => el.tag === "button");
  const response = await api(path + "/visual", { captureId: shot.captureId, versionId, viewport: "desktop",
    ref: part.ref, prompt: "只问当前版本，不改动" });
  const visualContext = response.visualContext;
  assert.ok(visualContext?.ref);
  const ask = { prompt: "这个草稿当前是第几个版本？只查版本，不改动。", view, visualContext };
  await api(path + "/runs", { ...ask, visualContext: { ...visualContext, viewport: "mobile" } }, 409);
  assert.match((await api(path + "/runs", ask)).exchange.text, /V1/);
  assert.ok(!meter.at(-1).heavy);
  assert.equal(env.store.listVersions(site.scope.pid).length, 1);
  console.log("PASS 实际截图签发选区引用，仅查询版本，草稿未变");
  if (process.argv.includes("--design")) {
    const design = await api("design-sessions", { requestId: "new", prompt: "讨论一个摄影作品集网站，先询问分类需求。" });
    const s = design.session;
    const first = s.messages.at(-1).usage;
    assert.ok(first.requests > 0 && first.inputTokens > 0 && first.outputTokens > 0);
    const replaced = await api("design-sessions/" + s.id + "/messages", { requestId: "next", expectedRevision: s.revision,
      message: "换个项目，之前的都不要了。做一个厘米换算米的单页交互工具，可输入和清空，其余你定。" });
    assert.equal(replaced.session.brief.kind, "tool");
    const messages = (await api("design-sessions/" + s.id)).session.messages;
    const replies = messages.filter(m => m.role === "assistant");
    assert.deepEqual(replies[0].usage, first);
    assert.ok(replies[1].usage.requests >= 2 && replies[1].usage.inputTokens > 0);
    assert.deepEqual(replies[1].usage, replaced.session.messages.at(-1).usage);
    console.log("PASS 需求讨论分轮记录并在重读后保留用量");
    assert.doesNotMatch(JSON.stringify(replaced.session.brief), /摄影|作品集/);
    console.log("PASS 真实讨论换题不继承旧目标");
  }
});
