// Isolated real-model checks. Only questions, no changes to existing user projects.
import assert from "node:assert/strict";
import { local } from "./p06-local.mjs";

assert.ok(process.argv.includes("--live"));
await local(async ({ author, env, meter }) => {
  const { fixture, api } = author();
  const game = await fixture("game");
  const tool = await fixture("tool");
  const failures = [];
  for (const [i, [item, prompt, general]] of [
    [game, "2048游戏核心逻辑是什么？", true],
    [game, "2048游戏是什么游戏？", true],
    [tool, "摄氏度和华氏度之间一般怎么换算？", true],
    [tool, "只分析当前草稿，点击换算时实际使用什么计算公式？请核实代码，先不要修改。", false],
  ].entries()) {
    const start = Date.now(), before = meter.length;
    const request = { prompt, requestId: "question_" + i, view: { kind: "draft", ref: item.saved.draftVersionId },
      discuss: i === 1, baseVersionId: item.saved.draftVersionId };
    const path = "projects/" + item.saved.id + "/runs";
    const result = await api(path, request);
    const note = result.exchange;
    const count = meter.length - before;
    const trace = env.store.readTransaction(sql => sql.prepare(`SELECT stage, outcome, details FROM turn_trace
      WHERE turn IN (SELECT turn FROM turn_usage_links WHERE scope=? AND ref=?) ORDER BY seq`)
      .all("project:" + item.saved.id, "exchange:" + note?.id));
    assert.ok(trace.some(e => e.stage === "ROUTE" && e.outcome === "question"));
    assert.equal(trace.filter(e => e.outcome === "sent").length, count);
    assert.ok(trace.some(e => e.stage === "REQUEST" && JSON.parse(e.details).http === 200));
    assert.ok(!JSON.stringify(trace).includes(prompt));
    console.log(i, note?.kind, count, Date.now() - start, note?.usage?.stages, note?.text?.slice(0, 90));
    try {
      assert.equal(note?.kind, "answer");
      assert.equal(note.usage.requests, count);
      assert.ok(!meter[before].heavy);
      if (general) {
        assert.equal(count, 1);
        assert.equal(note.memoryEligible, false);
        assert.match(note.text, /通用说明/);
        assert.match(note.text, i === 2 ? /32/ : /合并/);
      } else {
        assert.ok(count >= 2 && count <= 3);
        assert.match(note.text, /10|十/);
        assert.doesNotMatch(note.text, /依据不足|通用说明/);
      }
      assert.deepEqual(await api(path, request), result);
      assert.equal(meter.length - before, count);
    } catch { failures.push(i); }
    assert.equal(env.store.listVersions(item.saved.id).length, 1);
    assert.equal(env.store.pendingReview(item.saved.id), null);
  }
  assert.deepEqual(failures, []);
  console.log("PASS 常识答疑首轮直接返回，项目实现另查证，重放不重复，无修改副作用");
});
