import { spawn } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Observation } from "../debug/types";
import type { PreviewInspection } from "./debug";

export type Program = { id:string; title:string; program:string };
const execution = Symbol.for("atoms.test.processes");
const shared = globalThis as typeof globalThis & { [execution]?: number };

// Docker 只接收标准输入，不能挂载源码、工作目录、密钥或宿主套接字。默认由 Wasm 子进程执行。
const runner = [
  "let b=''; process.stdin.setEncoding('utf8');process.stdin.on('data',s=>b+=s);",
  "process.stdin.on('end',()=>{const {program,facts}=JSON.parse(b);",
  "const f=Function('facts','\"use strict\";\\n'+program);const v=f(facts);",
  "if(typeof v==='boolean')process.stdout.write(v?'pass':'fail');});",
].join("");

export function containerArgs(id:string, image:string) {
  if (!/^([a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*(?::[\w.-]+|@sha256:[a-f0-9]{64})$/.test(image) ||
      !/^atoms-check-[a-f0-9-]{36}$/.test(id)) throw new Error("缺少固定的测试镜像。");
  return ["run","--rm","--pull=never","--name",id,"--network=none","--read-only","--cap-drop=ALL",
    "--security-opt=no-new-privileges","--user=65534:65534","--memory=96m","--memory-swap=96m",
    "--cpus=0.5","--pids-limit=16","--log-driver=none","--entrypoint=node","-i",image,
    "--max-old-space-size=32","--permission","-e",runner];
}

function run(input:string, signal?:AbortSignal) {
  return new Promise<string>(resolve => {
    const mode = process.env.ATOMS_TEST_RUNNER || "wasm";
    if (!["docker","wasm"].includes(mode) || signal?.aborted || (shared[execution] ?? 0) >= 2) return resolve("");
    const docker = mode === "docker";
    const name = "atoms-check-" + randomUUID();
    const env = { NODE_ENV:process.env.NODE_ENV, SYSTEMROOT:process.env.SYSTEMROOT, PATH:process.env.PATH, TEMP:process.env.TEMP,
      TMP:process.env.TMP, ...(docker && { USERPROFILE:process.env.USERPROFILE, HOME:process.env.HOME }) };
    const args = docker ? containerArgs(name, process.env.ATOMS_TEST_IMAGE || "") :
      ["--max-old-space-size=48",path.resolve("src/lib/qa/test-worker.mjs")];
    const child = spawn(docker ? "docker" : process.execPath, args, { env, windowsHide:true, stdio:["pipe","pipe","ignore"] });
    shared[execution] = (shared[execution] ?? 0) + 1;
    let output = "", stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      child.kill();
      if (docker) {
        const remove = spawn("docker",["rm","-f",name],{env,windowsHide:true,stdio:"ignore",timeout:5000});
        remove.on("error",()=>{});
      }
    };
    const timer = setTimeout(stop, docker ? 9000 : 4000);
    signal?.addEventListener("abort",stop,{once:true});
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (output.length + chunk.length > 10) stop();
      else output += chunk;
    });
    child.on("error",()=>{ stopped = true; });
    child.on("close",code=>{
      shared[execution] = Math.max(0,(shared[execution] ?? 1) - 1);
      clearTimeout(timer);
      signal?.removeEventListener("abort",stop);
      resolve(!stopped && code === 0 ? output : "");
    });
    child.stdin.on("error",()=>{});
    child.stdin.end(input);
  });
}

export async function testProgram(program:Program, page:PreviewInspection, signal?:AbortSignal):Promise<Observation> {
  const facts = { elements:page.elements };
  const input = JSON.stringify({program:program.program,facts});
  const result = page.ready && input.length <= 160000 && program.program.length <= 5000 &&
    program.program.includes("facts.elements") ? await run(input,signal).catch(()=>"") : "";
  return { id:program.id, expected:program.title,
    status:result === "pass" ? "passed" : result === "fail" ? "failed" : "needs_review",
    actual:result === "pass" ? "实测符合临时检查" : result === "fail" ? "实测未满足临时检查" : "临时检查无法执行或未返回布尔值",
    detail:"仅核对隔离预览的结构和数值。程序结果不能单独作为修复完成的依据。" };
}
