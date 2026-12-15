import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";
process.env.ATOMS_LLM_DISABLED="1";
process.env.ATOMS_PROJECT_SERVICES="on-demand";
const env = await isolated();
const hooks = registerHooks({resolve(name,ctx,next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name+=".ts";
  return next(name,ctx);
}});
const {runtimeState,controlRuntime,servedPreview} = await import("../src/lib/runtime/service.ts");
hooks.deregister();
const samples = await Promise.all(["site","data"].map(kind=>seed(env,kind)));
const params = samples.map(app=>[app.scope.owner, app.scope.pid, app.saved.draftVersionId]);
try {
  assert.ok(params.every(([owner,id])=>runtimeState(owner,id).status==="stopped"));
  assert.equal(await servedPreview(...params[0]),null);
  const [a,b] = await Promise.all(params.map(args=>controlRuntime(...args,"start")));
  assert.equal(a.status,"running");
  assert.equal(b.status,"running");
  const [web,data] = await Promise.all(params.map(args=>servedPreview(...args)));
  assert.equal(web.headers.get("x-atoms-runtime"),"project");
  assert.ok(web.headers.get("content-security-policy").includes("sandbox"));
  assert.ok(!(await web.text()).includes("x-app-token"));
  const html=await data.text();
  assert.ok(html.includes(params[1][1]) && !html.includes(params[0][1]));
  assert.match(html,/token: "[a-f0-9]{64}"/);
  assert.equal(runtimeState(...params[0]).requests,1);
  const restarted=await controlRuntime(...params[0],"restart");
  assert.ok(restarted.startedAt>a.startedAt && restarted.requests===0);
  assert.equal(runtimeState(...params[1]).requests,1);
  await assert.rejects(controlRuntime(params[1][0],params[0][1],params[0][2],"stop"));
  await assert.rejects(controlRuntime(params[1][0],params[1][1],"old","restart"));
  await controlRuntime(...params[0],"stop");
  assert.equal(await servedPreview(...params[0]),null);
  assert.equal(runtimeState(...params[1]).status,"running");
  console.log("PASS 独立草稿进程、Web 沙箱、数据授权、重启与停止隔离、过期和跨项目拒绝");
} finally {
  for(const args of params) await controlRuntime(...args,"stop");
}
