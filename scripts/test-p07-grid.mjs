// Synthetic layout fault, actual browser measurements. Only --live runs a real repair.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { local } from "./p06-local.mjs";

await local(async ({ author, env, meter, sleep, live }) => {
  const { api, fixture } = author();
  const prompt = process.argv.includes("--short") ? "现在的游戏界面有问题，2048游戏是4*4的网格的" :
    "现在的游戏界面有问题，应该是4*4的网格，网格里面有两个可见数字方块。请修复并保留加分功能。";
  const body = (extra = "") => `export default function App(){
    const [score,setScore] = useState(0);
    const cells = Array.from({length:16},(_,i)=><div className="cell" key={i}/>);
    return <main><h1>2048</h1><output>{score}</output>
      <div className="relative aspect-square">
        <div className="absolute grid gap-2" style={{gridTemplateColumns:"repeat(4,1fr)",gridTemplateRows:"repeat(4,1fr)"}}>{cells}</div>
        <div className="absolute overlay"><div className="tile">2</div><div className="tile">4</div></div>
      </div>
      <button onClick={()=>setScore(score+1)}>加分</button>${extra}
    </main>
  }`;
  const css = "body{margin:0}.tile{background:orange}.cell{background:silver}";
  const item = await fixture("game", ["数字格练习", prompt, body(), { css }]);
  const plan = (expected, target = "@page", extra = []) => env.planner.validatePlan({
    goal:"检查数字格", viewport:"desktop", steps:[{action:"wait",ms:200}],
    checks:[{id:"board", role:"goal", required:true, assert:"grid", title:"网格行列", target, expected, after:1}, ...extra],
  });
  const verify = plan("4x4 numbers=2");
  const check = async (sample, rule = verify) => (await env.qa.runChecks({ ...sample, plan:rule }))[0];
  const broken = await check(item);
  assert.equal(broken.status, "failed", JSON.stringify(broken));
  assert.match(broken.actual, /display=block.*16.*可见 0/);
  console.log("PASS 原版定位到折叠网格", broken.actual);
  if (live) {
    const path = "projects/" + item.scope.pid;
    const start = Date.now();
    const response = await api(path + "/runs", { requestId:"grid-fix", prompt, debug:true, baseVersionId:item.saved.draftVersionId });
    assert.ok(response.debugJob);
    let job;
    for (let i=0;i<900;i++) {
      job = env.jobs.getJob(item.scope, response.debugJob.id);
      if (job?.finishedAt) break;
      await sleep(500);
    }
    console.log(job.status, job.message, job.attempts.length, Date.now()-start, meter.length,
      job.plan?.checks.map(c => [c.assert,c.expected]), job.baseline?.map(c => [c.status,c.actual]), job.attempts.at(-1)?.result);
    assert.equal(job.status, "pending_confirmation");
    assert.equal(!!job.manualReview, false, "本场景必须有完整自动验收");
    assert.ok(job.plan.checks.some(c => c.assert === "grid" && job.baseline.some(r => r.id===c.id && r.status==="failed")));
    assert.ok(job.attempts.at(-1).checks.every(c => c.status==="passed"));
    const stages = env.store.readTransaction(db => db.prepare("SELECT stage,outcome FROM turn_trace ORDER BY seq").all());
    assert.ok(stages.some(e => e.stage==="ROUTE" && e.outcome==="repair"));
    assert.ok(stages.some(e => e.stage==="COVERAGE" && ["covered","inspect"].includes(e.outcome)));
    assert.equal(stages.filter(e => e.outcome==="sent").length, meter.length);
    const { candidate } = env.store.proposalEntry(item.scope.pid, job.proposalId);
    const inspect = async spec => {
      const artifact = await env.web.buildWeb(env.web.webFiles(spec.web));
      for (const viewport of ["desktop","mobile"]) {
        const checked = env.planner.validatePlan({ viewport, goal:"检查数字格与加分",
          steps:[{action:"wait",ms:200},{action:"click",target:"加分"}],checks:[verify.checks[0],
            {id:"score",title:"加分后读数",role:"regression",required:true,assert:"equals",target:"@output",expected:"1",after:2}] });
        const rows = await env.qa.runChecks({ spec, artifact, plan:checked });
        assert.ok(rows.every(c => c.status==="passed"), JSON.stringify(rows));
      }
    };
    await inspect(candidate.spec);
    const confirmed = await api(path + "/proposals/" + job.proposalId, { action:"confirm" });
    for (let i=0;i<120 && !env.store.getRun(confirmed.run.id)?.finishedAt;i++) await sleep(500);
    const saved = (await api(path)).project;
    assert.notEqual(saved.draftVersionId, item.saved.draftVersionId);
    await inspect(saved.spec);
    console.log("PASS 真实生成候选并确认，桌面和手机均复核行列、数字与加分");
    return;
  }
  const hook = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name,ctx);
  } });
  const [{ checkDelivery }, { reviewProgress }] = await Promise.all([
    import("../src/lib/debug/delivery.ts"), import("../src/lib/debug/source-review.ts"),
  ]);
  hook.deregister();
  const task = { criteria: [{ quote:"应该是4*4的网格" }, { quote:"保留加分功能" }] };
  const progress = reviewProgress(task, "应该是4*4的网格", [broken]);
  assert.equal(progress.key, reviewProgress(task, "4*4的网格", [broken]).key);
  assert.notEqual(progress.key, reviewProgress(task, "保留加分功能", [broken]).key);
  assert.notEqual(progress.key, reviewProgress(task, "4*4的网格", [{ ...broken, status:"passed" }]).key);
  console.log("PASS 同一要求不同引文识别为重复，其他要求和新实测结果可以继续");
  const review = await checkDelivery({ ...item, files:env.web.webFiles(item.spec.web) }, () => assert.fail("折叠网格必须直接测出"));
  assert.equal(review.outcome, "failed", review.message);
  assert.match(review.message, /网格声明未生效/);
  const good = css + ".relative{position:relative;width:240px;height:240px}.grid,.overlay{position:absolute;inset:0;display:grid;gap:4px;grid-template-columns:repeat(4,1fr);grid-template-rows:repeat(4,1fr)}";
  async function sample(tsx, style = good) {
    const web = { ...item.spec.web, tsx, css:style };
    return { spec:{ ...item.spec, web }, artifact:await env.web.buildWeb(env.web.webFiles(web)) };
  }
  const fixed = await sample(body());
  const after = await check(fixed);
  assert.equal(after.status, "passed", after.actual);
  for (const hidden of [".tile{visibility:hidden}",".tile{opacity:0}",".tile{color:transparent}",".tile:nth-child(2){display:none}"]) {
    const missing = await check(await sample(body(), good+hidden));
    assert.equal(missing.status, "failed");
  }
  assert.throws(()=>plan("4x4 numbers=17"));
  assert.throws(()=>plan("4x4","@page",[{id:"bad",title:"数字方块",assert:"contains",expected:"2",
    target:"@page",role:"goal",required:true,after:1}]), /整页出现数字/);
  console.log("PASS 首版拦截无效布局，数字只能由不同格内可见文本证明，标题和隐藏数字无效");
  const multi = await sample(body('<div className="second">{cells}</div>'), good+".second{display:grid;width:240px;height:240px;grid-template-columns:repeat(4,1fr)}");
  assert.equal((await check(multi)).status, "needs_review");
  const view = await env.qa.inspectPreview(multi);
  const board = view.elements.find(e => e.children===16 && e.display==="grid");
  assert.ok(board);
  const scoped = plan("4x4", "@ref:"+board.ref);
  const retarget = plan("4x4 numbers=2", "@ref:"+board.ref);
  const gaps = env.planner.layoutGaps(verify, [await check(multi)]);
  assert.ok(env.planner.retargetsLayout(verify, retarget, gaps));
  assert.ok(!env.planner.retargetsLayout(verify, scoped, gaps), "换定位不能删除数字条件");
  assert.equal((await check(multi, retarget)).status, "passed");
  assert.equal((await check(multi,scoped)).status, "passed");
  assert.equal((await check(multi,plan("4x4","@ref:e00000000"))).status, "needs_review");
  console.log("PASS 多个候选需指定结构引用，引用失效保持未验证");
});
