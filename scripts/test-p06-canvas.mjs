// Real change from a measured selection. Measure both the pending preview and committed artifact.
import assert from "node:assert/strict";
import { local } from "./p06-local.mjs";
if (!process.argv.includes("--live")) throw Error("需要 --live 以使用隔离测试模型");
await local(async ({ env, author, meter, sleep }) => {
  const { api, fixture } = author();
  const site = await fixture("site", ["画板", "保留计数按钮",
    'export default function App(){const [n,setN]=useState(0);return <main><canvas width="400" height="400"/><button onClick={()=>setN(n+1)}>计数</button><output>{n}</output></main>}',
    { css: "main{display:grid;justify-items:center;gap:8px}canvas{background:#385;width:216px;height:216px}" }]);
  const { pid } = site.scope;
  const path = "projects/" + pid;
  const versionId = site.saved.draftVersionId;
  const page = await api(path + "/visual?versionId=" + versionId + "&viewport=desktop");
  const target = page.elements.find(e => e.tag === "canvas");
  assert.deepEqual([target.width, target.height], [216, 216]);
  const prompt = "这块宽和高都翻一番，整页不要出现滚动条，保留计数按钮的功能。";
  const { visualContext } = await api(path + "/visual", { captureId: page.captureId, viewport: "desktop",
    versionId, ref: target.ref, prompt });
  const input = { prompt, visualContext, requestId: "enlarge", view: { kind: "draft", ref: versionId } };
  const response = await api(path + "/runs", input);
  let proposal = response.proposal;
  if (response.debugJob) {
    for (let i = 0; i < 500; i++) {
      const job = env.jobs.getJob(site.scope);
      if (job?.finishedAt) break;
      await sleep(1000);
    }
    proposal = env.store.pendingReview(pid);
  }
  assert.ok(proposal, "未取得修改候选");
  const candidate = env.store.proposalEntry(pid, proposal.id).candidate;
  assert.equal(env.store.listVersions(pid).length, 1);
  const verify = async (spec, artifact) => {
    const plan = env.planner.validatePlan({ goal: "画布宽高翻倍，计数保留", viewport: "desktop",
      steps: [{action:"click",target:"计数"}],checks:[
        {id:"size",title:"画布尺寸",assert:"layout",target:"@canvas",expected:"size=432x432",required:true,role:"goal",after:1},
        {id:"fit",title:"首屏",assert:"layout",target:"@page",expected:"fitX fitY",required:true,role:"goal",after:1},
        {id:"count",title:"计数可用",assert:"contains",target:"@page",expected:"1",required:true,role:"regression",after:1},
      ]});
    const rows = await env.qa.runChecks({spec,artifact,plan});
    assert.ok(rows.length >= 3 && rows.every(r => r.status === "passed"), JSON.stringify(rows.map(r => [r.id,r.status,r.actual])));
  };
  await verify(candidate.spec, await env.web.buildWeb(env.web.webFiles(candidate.spec.web)));
  const submissions = meter.length;
  const confirm = () => api(path + "/proposals/" + proposal.id, {action:"confirm"});
  const response1 = await confirm();
  assert.equal((await confirm()).run.id, response1.run.id);
  for(let i=0;i<120&&!env.store.getRun(response1.run.id).finishedAt;i++)await sleep(500);
  const versions = env.store.listVersions(pid);
  assert.equal(versions.length, 2);
  const v = env.store.getVersion(pid, versions[0].id);
  await verify(v.spec,env.store.getArtifact(pid,v.artifactHash));
  assert.equal(meter.length,submissions);
  assert.equal(env.store.getDeployment(env.store.ownedProject(site.scope.owner,pid))?.id, undefined);
  console.log("PASS 216×216 → 432×432，候选与确认后均双轴无溢出、点击计数保持，同键确认只生成一个版本",proposal.evidence?.state);
});
