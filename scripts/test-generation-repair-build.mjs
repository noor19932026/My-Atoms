// Node 24。只构建内存文件，不执行生成代码，不使用模型或数据库。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [{ webFiles, buildWeb, describeBuildFailure, legacyPreview }, { BuildError }] = await Promise.all([
  import("../src/lib/web/build.ts"), import("../src/lib/builder.ts"),
]);
hook.deregister();

const base = webFiles({ tsx: "export default () => <main/>;", css: "main { color: green }" });
const app = "src/App.tsx";
const css = "src/styles.css";
const privateMarker = "PrivateStringToOmit";

async function check(changes, code, file, line, column) {
  await assert.rejects(buildWeb({ ...base, ...changes }), error => {
    assert.ok(error instanceof BuildError);
    const result = describeBuildFailure(error);
    assert.equal(result.code, code, result.message);
    assert.ok(result.message.includes(file + " 第 " + line + " 行，第 "));
    if (column) assert.ok(result.message.includes("第 " + column + " 列"), result.message);
    assert.ok(!JSON.stringify([error.issues, result]).includes(privateMarker));
    assert.match(result.message, /[\u4e00-\u9fff]/);
    return true;
  });
}

const invalid = '  const caption = "中文' + privateMarker + '"; const index = ;';
await check({ [app]: "export default function App() {\n" + invalid + "\nreturn <p/>;\n}" },
  "syntax", app, 2, invalid.lastIndexOf(";") + 1);
await check({ [app]: "export default function App(){\n  return <strong>; }" }, "syntax", app, 2);
await check({ [app]: "const unused = () => null" }, "syntax", app, 1);
await check({ [css]: "p { color: red" }, "syntax", css, 1);
await check({ [app]: 'import "' + privateMarker + '";\n' + base[app] }, "dependency", app, 1, 1);
await check({ [app]: 'import {useMissingHook as useData} from "react";\n' + base[app] }, "dependency", app, 1);
await check({ [app]: 'export default () => <img src="/' + privateMarker + '"/>;' }, "resource", app, 1);
await check({ [css]: 'main {\n  background: url("/' + privateMarker + '")\n}' }, "resource", css, 2);
await check({ [app]: base[app] + '\n  fetch("/' + privateMarker + '");' }, "policy", app, 2, 3);
await check({ [css]: "p".repeat(96 * 1024 + 1) }, "size", css, 1);
await check({ [app]: "export default function App(){\n  return <" + privateMarker + "/>;\n}" }, "types", app, 2, 11);
await check({ [app]: "export default () => <button onClick={handleMissing}/>;" }, "types", app, 1);
await check({ [app]: "export default () => <p>{useUnknown(1)}</p>;" }, "types", app, 1);
await check({ [app]: "export default MissingApp;" }, "types", app, 1);
for (const [message, code] of [["编译超时", "timeout"], ["Cannot find name", "types"], ["unknown", "compiler"]]) {
  const output = describeBuildFailure(new BuildError([{
    file: "other/" + privateMarker + ".tsx", line: -1, column: Infinity,
    message: message + " " + privateMarker, text: privateMarker,
  }]));
  assert.equal(output.code, code);
  assert.doesNotMatch(output.message, /PrivateStringToOmit|Infinity|-1/);
}
assert.equal(describeBuildFailure(new BuildError([])).code, "compiler");
console.log("PASS 构建失败分类、中文列号、源码与外部路径脱敏");

const valid = {
  ...base,
  [app]: [
    'import {useState as useCounter, Suspense, type ReactNode} from "react";',
    "const useLocal = () => useCounter(0);",
    "function App() {",
    "  const [count, setCount] = useLocal();",
    "  const marker = useRef(null);",
    "  const View = ({handleClick, children}) => <button ref={marker} onClick={handleClick}>{children}</button>;",
    "  const handleAdd = () => setCount(n => n + 1);",
    "  return <Suspense fallback={null}><View handleClick={handleAdd}>{count}</View><Label/></Suspense>;",
    "}",
    "function Label() { return <React.Fragment>{Math.PI}</React.Fragment>; }",
    "export default App;",
  ].join("\n"),
};
assert.equal((await buildWeb(valid)).web, true);
const artifact = await buildWeb(base);
assert.equal(await legacyPreview(base, artifact), artifact);
console.log("PASS 合法的作用域、别名、局部组件、React 自动绑定与现有入口兼容");
