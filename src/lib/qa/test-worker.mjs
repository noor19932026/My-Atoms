// 此入口只从标准输入接收一次任务。测试脚本在没有宿主桥接函数的独立 QuickJS/Wasm 实例中运行。
import { getQuickJS } from "quickjs-emscripten";
let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 180000) process.exit(2);
}
const { program, facts } = JSON.parse(input);
const module = await getQuickJS();
const runtime = module.newRuntime();
runtime.setMemoryLimit(16 * 1024 * 1024);
runtime.setMaxStackSize(512 * 1024);
const cutoff = Date.now() + 350;
runtime.setInterruptHandler(() => Date.now() > cutoff);
const context = runtime.newContext();
try {
  const result = context.evalCode('((facts)=>{"use strict";\n' + program + '\n})(' + JSON.stringify(facts) + ')');
  if (result.error) result.error.dispose();
  else {
    const value = result.value;
    if (context.typeof(value) === "boolean") process.stdout.write(context.dump(value) ? "pass" : "fail");
    value.dispose();
  }
} finally {
  context.dispose();
  runtime.dispose();
}
