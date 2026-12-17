import { createHash } from "node:crypto";
import * as esbuild from "esbuild";
import ts from "typescript";
import { BuildError, type BuildArtifact, type BuildIssue } from "../builder";
import { previewMap } from "../preview-monitor";
import { invalidGameAudio } from "./game-audio";
import { createGameAudio } from "./game-audio-runtime";
import type { WebContent } from "./types";

const MAIN = "src/main.tsx";
const APP = "src/App.tsx";
const CSS = "src/styles.css";
const namespace = "atoms-web";
// 只补齐未绑定的 React 全局写法，显式 import 和组件局部变量仍优先。
const reactBindings = "atoms-react-bindings";
const audioBindings = "atoms-game-audio";
const reactExports = [
  "default as React", "Fragment", "useState", "useEffect", "useRef", "useCallback", "useMemo",
  "useReducer", "useLayoutEffect", "useContext", "useId", "useTransition", "useDeferredValue",
];
const legacyEntry = [
  'import React from "react";',
  'import { createRoot } from "react-dom/client";',
  'import App from "./App";',
  'import "./styles.css";',
  '',
  'const root = document.getElementById("root");',
  'let failed = false;',
  'function notify(type) {',
  '  if (window.parent !== window) window.parent.postMessage({ type }, "*");',
  '}',
  'function fail() {',
  '  if (failed) return;',
  '  failed = true;',
  '  notify("atoms:error");',
  '  if (!root.hasChildNodes()) root.textContent = "应用运行异常，请返回工作台检查。";',
  '}',
  'window.addEventListener("error", fail);',
  'window.addEventListener("unhandledrejection", fail);',
  'function Preview() {',
  '  React.useEffect(() => { if (!failed) notify("atoms:ready"); }, []);',
  '  return <App />;',
  '}',
  'createRoot(root, { onUncaughtError: fail }).render(<Preview />);',
  '',
].join("\n");
// React 将渲染和 effect 异常交给 onUncaughtError，不经过 window.error。
const entry = legacyEntry.replace("onUncaughtError: fail",
  'onUncaughtError(error) { window.dispatchEvent(new CustomEvent("atoms:uncaught", { detail: error })); fail(); }');
const gameEntry = "// Atoms Mini · game sandbox v1\n" + entry;

export function webFiles(web: WebContent): Record<string, string> {
  return { [MAIN]: web.kind === "game" ? gameEntry : entry, [APP]: web.tsx, [CSS]: web.css };
}

// 仅使用固定文案。编译器的 message、lineText 和路径都可能含模型输出或宿主信息。
const hints = {
  syntax: "检查表达式、字符串、括号和 JSX 标签是否完整闭合。",
  dependency: "只允许从 React 导入组件和钩子。样式由入口自动加载，请移除其他依赖和动态导入。",
  types: "检查组件、钩子和事件函数是否在当前作用域内定义，核对名称与导入。",
  resource: "移除外部资源和页面跳转，改用内联 SVG、CSS 图形或页内锚点。",
  audio: "游戏声音只可直接调用 gameAudio 的播放和游戏状态方法。请移除自建音源、音轨、文件选择器和动态调用。",
  policy: "移除受限的浏览器或系统操作，改用组件状态与本地计算。",
  size: "文件或产物超出大小限制，请精简重复代码和内联数据。",
  timeout: "编译超时，请拆分复杂表达式、精简组件后重试。",
  compiler: "编译器未生成有效产物，请精简组件并重新构建。",
};
type FailureCode = keyof typeof hints;
type WebIssue = BuildIssue & { code: FailureCode };

function classify(message: string, otherwise: FailureCode = "compiler"): FailureCode {
  if (/编译超时|timed? ?out/i.test(message)) return "timeout";
  if (/超过 .*KiB|结果过大|too large/i.test(message)) return "size";
  if (/外部资源|文件或资源|url-token/i.test(message)) return "resource";
  if (/导入|找不到模块|Cannot find module|Could not resolve|No matching export|import-is-undefined/i.test(message)) return "dependency";
  if (/未定义|类型错误|Cannot find name|is not defined|is not assignable|TS(?:2304|2322|2552)/i.test(message)) return "types";
  if (/export default|语法错误|Expected |Unexpected |Unterminated |Invalid (?:end|syntax)|already been declared|not closed|css-syntax-error|does not match opening/i.test(message)) return "syntax";
  if (/不允许|不支持|嵌入|有界循环|计时器只能|入口固定/.test(message)) return "policy";
  return otherwise;
}

export function describeBuildFailure(error: BuildError): { code: string; message: string } {
  const item = error.issues[0] as WebIssue | undefined;
  const code = typeof item?.code === "string" && Object.hasOwn(hints, item.code) ? item.code : classify(item?.message ?? "");
  const tip = code === "syntax" && item?.file === CSS
    ? "检查 CSS 选择器、声明分隔符与花括号是否配对。"
    : code === "syntax" && item?.message.includes("export default")
      ? "请使用 export default 导出一个完整的 React 组件。"
      : hints[code];
  const at = item && [APP, CSS, MAIN].includes(item.file)
    && Number.isSafeInteger(item.line) && item.line > 0 && item.line <= 2_000_000
    && Number.isSafeInteger(item.column) && item.column >= 0 && item.column < 2_000_000
    ? item.file + " 第 " + item.line + " 行，第 " + (item.column + 1) + " 列。" : "";
  return { code, message: at + tip };
}

function fail(file: string, message: string, line = 1, column = 0, code = classify(message)): never {
  const item: WebIssue = { file, line, column, code, message, text: "" };
  throw new BuildError([item]);
}

// 静态检查负责尽早指出常见错误。实际的依赖边界由虚拟文件解析器执行，
// 浏览器运行边界由独立的响应策略执行。不能把语法检查当作任意代码隔离。
const denied = new Set([
  "eval", "Function", "require", "process", "globalThis", "module", "__dirname", "__filename",
  "fetch", "XMLHttpRequest", "WebSocket", "WebTransport", "EventSource", "sendBeacon",
  "Worker", "SharedWorker", "ServiceWorker", "serviceWorker", "importScripts", "WebAssembly",
  "localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore", "BroadcastChannel",
  "RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "postMessage",
  "alert", "confirm", "prompt", "showModalDialog", "opener", "frameElement",
  "dangerouslySetInnerHTML", "innerHTML", "outerHTML", "insertAdjacentHTML",
  "createObjectURL", "attachShadow", "requestFullscreen", "webkitRequestFullscreen",
]);
const deniedElements = new Set([
  "script", "iframe", "frame", "object", "embed", "base", "meta", "link", "portal", "foreignobject",
]);
const globals = new Set(["window", "document", "self"]);
const deniedMembers = new Set(["top", "parent", "frames", "location", "history", "open", "close",
  "write", "writeln", "cookie", "domain", "referrer", "defaultView"]);

const injected = new Set(reactExports.map(name => name === "default as React" ? "React" : name));
// React 19.1 客户端还有这些需要显式导入的 hook。不能依据服务端的 React 条件导出来判断。
const hooks = new Set([...injected, "useActionState", "useDebugValue", "useImperativeHandle",
  "useInsertionEffect", "useOptimistic", "useSyncExternalStore"]);

// 只绑定这一棵 TSX 语法树，不解析项目依赖、类型库或磁盘上的任何声明。
// 只检查可明确定位的组件和回调，避免把浏览器全局对象或类型注解当成缺失依赖。
function checkReferences(tree: ts.SourceFile, references: ts.Identifier[]) {
  if (!references.some(ref => !injected.has(ref.text))) return;
  const host: ts.CompilerHost = {
    getSourceFile: path => path === APP ? tree : undefined,
    fileExists: path => path === APP, readFile: () => undefined, writeFile() {},
    getDefaultLibFileName: () => "", getCurrentDirectory: () => "",
    getCanonicalFileName: path => path, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  };
  const program = ts.createProgram([APP], {
    noLib: true, noResolve: true, noEmit: true, types: [], jsx: ts.JsxEmit.Preserve,
  }, host);
  // 语法残缺时交给打包器报告首个语法错误，避免误报缺少组件。
  if (program.getSyntacticDiagnostics(tree).length) return;
  const checker = program.getTypeChecker();
  for (const ref of references) {
    if (injected.has(ref.text) || checker.resolveName(ref.text, ref, ts.SymbolFlags.Value, true)) continue;
    const { line, character } = tree.getLineAndCharacterOfPosition(ref.getStart(tree));
    fail(APP, hints.types, line + 1, character, "types");
  }
}

function validateApp(source: string, game: boolean) {
  const tree = ts.createSourceFile(APP, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const references: ts.Identifier[] = [];
  let audio = false;
  let exported = false;
  function problem(node: ts.Node, message: string, code: FailureCode = "policy"): never {
    const pos = node.getStart(tree);
    const { line, character } = tree.getLineAndCharacterOfPosition(pos);
    fail(APP, message, line + 1, character, code);
  }
  function inspect(node: ts.Node) {
    if (invalidGameAudio(node, game)) problem(node, hints.audio, "audio");
    if (ts.isIdentifier(node) && node.text === "gameAudio") audio = true;
    if (ts.isImportDeclaration(node)) {
      if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== "react") {
        problem(node, hints.dependency, "dependency");
      }
      const bindings = node.importClause?.namedBindings;
      if (!node.importClause?.isTypeOnly && bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const original = element.propertyName ?? element.name;
          if (!element.isTypeOnly && /^use[A-Z]/.test(original.text) && !hooks.has(original.text)) {
            problem(original, hints.dependency, "dependency");
          }
        }
      }
    }
    if (ts.isImportEqualsDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)
      || ts.isMetaProperty(node) || node.kind === ts.SyntaxKind.ImportKeyword) {
      problem(node, hints.dependency, "dependency");
    }
    if ((ts.isExportAssignment(node) && !node.isExportEquals)
      || ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
        && node.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword))
      || (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)
        && node.exportClause.elements.some(e => e.name.text === "default"))) exported = true;
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) references.push(node.expression);

    if (ts.isIdentifier(node) && denied.has(node.text)) {
      if (node.text === "require") problem(node, hints.dependency, "dependency");
      problem(node, hints.policy);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const obj = node.expression;
      const key = ts.isPropertyAccessExpression(node) ? node.name.text :
        ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if ((key && (denied.has(key) || key === "constructor" || key === "__proto__"))
        || (ts.isIdentifier(obj) && ["location", "parent", "top", "frames"].includes(obj.text))
        || (ts.isIdentifier(obj) && globals.has(obj.text) && (!key || deniedMembers.has(key)))) {
        problem(node, "不允许访问外部窗口、导航、动态执行或平台数据。");
      }
    }
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && node.left.text === "location")
      problem(node, "不允许离开当前应用。");
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (deniedElements.has(node.tagName.getText(tree).toLowerCase())) problem(node, "请移除脚本或外部嵌入元素。");
      let tag = node.tagName;
      while (ts.isPropertyAccessExpression(tag)) tag = tag.expression;
      if (ts.isIdentifier(tag) && /^[A-Z][\w$]*$/.test(tag.text)) references.push(tag);
    }
    if (ts.isJsxAttribute(node)) {
      const attr = node.name.getText(tree).toLowerCase();
      const callback = node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : undefined;
      if (/^on[A-Z]/.test(node.name.getText(tree)) && callback && ts.isIdentifier(callback) &&
          !["setTimeout", "setInterval"].includes(callback.text) &&
          /^(?:on|handle|toggle|set|reset|submit|remove|start|stop|update|add|save)[A-Z]|Handler$/.test(callback.text)) {
        references.push(callback);
      }
      if (["src", "srcset", "href", "xlinkhref", "action", "formaction", "srcdoc", "poster", "ping"].includes(attr)) {
        const value = node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (!value || !ts.isStringLiteralLike(value) || !/^(?:#|data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,])/i.test(value.text)) {
          problem(node, hints.resource, "resource");
        }
      }
    }
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text)) references.push(node.expression);
      const name = ts.isIdentifier(node.expression) ? node.expression.text :
        ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : "";
      const arg = node.arguments[0];
      if (ts.isIdentifier(node.expression) && ["open", "close"].includes(name))
        problem(node, "不允许打开或关闭浏览器窗口。");
      if (["setInterval", "setTimeout"].includes(name) && arg && (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg)))
        problem(node, "计时器只能传入回调函数。");
      if (["createElement", "createElementNS"].includes(name)) {
        const tag = node.arguments[name === "createElementNS" ? 1 : 0];
        if (tag && ts.isStringLiteralLike(tag) && deniedElements.has(tag.text.toLowerCase()))
          problem(node, "不允许创建脚本或嵌入其他页面。");
      }
    }
    if (((ts.isWhileStatement(node) || ts.isDoStatement(node)) && node.expression.kind === ts.SyntaxKind.TrueKeyword)
      || (ts.isForStatement(node) && !node.condition)) problem(node, "请使用有界循环或 requestAnimationFrame。");
    ts.forEachChild(node, inspect);
  }
  inspect(tree);
  if (!exported) fail(APP, "请用 export default 导出完整的 React App 组件。");
  checkReferences(tree, references);
  return audio;
}

function virtualFiles(app: string, css: string, main: string): esbuild.Plugin {
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" && (args.path === MAIN || args.path === reactBindings || args.path === audioBindings))
          return { path: args.path, namespace };
        if (args.namespace !== namespace) return;
        const { path, importer, kind } = args;
        if (importer === MAIN && path === "./App") return { path: APP, namespace };
        if (importer === MAIN && path === "./styles.css") return { path: CSS, namespace };
        if (kind === "import-statement" && (path === "react" || path === "react/jsx-runtime" ||
            (importer === MAIN && path === "react-dom/client"))) {
          // 只有固定字符串可交给宿主解析。生成的模块本身没有磁盘 resolveDir。
          return build.resolve(path, { kind, resolveDir: process.cwd() });
        }
        if (importer === CSS && kind === "url-token" && /^#[\w-]+$/.test(path)) return { path, external: true };
        return { errors: [{ text: "仅支持 React 和内联样式，不可读取外部模块、文件或资源。" }] };
      });
      build.onLoad({ filter: /.*/, namespace }, args => {
        if (args.path === reactBindings)
          return { contents: 'export { ' + reactExports.join(", ") + ' } from "react";', loader: "js" };
        // 音频能力只存在于当前游戏的闭包中。组件无法自行导入宿主模块。
        if (args.path === audioBindings)
          return { contents: "export const gameAudio = (" + createGameAudio.toString() + ")();", loader: "js" };
        if (args.path === MAIN) return { contents: main, loader: "tsx" };
        if (args.path === APP) return { contents: app, loader: "tsx" };
        if (args.path === CSS) return { contents: css, loader: "css" };
        return { errors: [{ text: "缺少固定入口文件。" }] };
      });
    },
  };
}

function issue(message: esbuild.Message): WebIssue {
  const at = message.location;
  const source = [APP, CSS, MAIN].find(path => at?.file === path || at?.file === namespace + ":" + path);
  const code = classify(message.id + " " + message.text, source ? "syntax" : "compiler");
  // esbuild 的列偏移量以 UTF-8 字节为单位，转为与 TS 编辑器一致的 UTF-16 列偏移量。
  const column = at ? Buffer.from(at.lineText).subarray(0, at.column).toString("utf8").length : 0;
  return {
    file: source ?? APP, line: at?.line ?? 1, column, code, message: hints[code], text: "",
  };
}

import { reuse } from "../agents/turn-cache";

export async function buildWeb(files: Record<string, string>): Promise<BuildArtifact> {
  const start = performance.now();
  if (Object.keys(files).length !== 3 || ![MAIN, APP, CSS].every(f => Object.hasOwn(files, f) && typeof files[f] === "string")
      || (files[MAIN] !== entry && files[MAIN] !== gameEntry)) fail(MAIN, "入口固定，只能修改 src/App.tsx 和 src/styles.css。");
  if (Buffer.byteLength(files[APP]) > 128 * 1024) fail(APP, "App.tsx 超过 128 KiB，请简化组件。");
  if (Buffer.byteLength(files[CSS]) > 96 * 1024) fail(CSS, "样式超过 96 KiB，请精简。");
  const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  return reuse("build", hash, () => compile({ ...files }, hash, start), artifact => artifact.hash === hash);
}

async function compile(files: Record<string, string>, hash: string, start: number): Promise<BuildArtifact> {
  let ctx: esbuild.BuildContext | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  try {
    const app = files[APP];
    const audio = validateApp(app, files[MAIN] === gameEntry);
    ctx = await esbuild.context({
      entryPoints: [MAIN], inject: audio ? [reactBindings, audioBindings] : [reactBindings],
      outdir: "out", bundle: true, write: false, platform: "browser",
      format: "iife", target: "es2020", jsx: "automatic", tsconfigRaw: {},
      define: { "process.env.NODE_ENV": '"production"' }, sourcemap: "external", sourcesContent: false,
      minify: true, legalComments: "none", logLevel: "silent", plugins: [virtualFiles(app, files[CSS], files[MAIN])],
    });
    timer = setTimeout(() => { expired = true; void ctx?.cancel(); }, 12_000);
    const result = await ctx.rebuild();
    if (expired) fail(APP, "编译超时，请精简组件后重试。");
    const warnings = result.warnings.filter(m => ["css-syntax-error", "import-is-undefined", "unsupported-require-call"].includes(m.id));
    if (warnings.length) throw new BuildError(warnings.slice(0, 6).map(issue));
    const js = result.outputFiles?.find(f => f.path.endsWith(".js"))?.text;
    const css = result.outputFiles?.find(f => f.path.endsWith(".css"))?.text ?? "";
    if (!js) fail(APP, "没有生成可执行的 Web 入口。");
    if (Buffer.byteLength(js) + Buffer.byteLength(css) > 1_200_000) fail(APP, "编译结果过大，请减少内联数据。");
    return { web: true, js, css, hash, previewMap: previewMap(result.outputFiles), ms: Math.round(performance.now() - start) };
  } catch (error) {
    if (error instanceof BuildError) throw error;
    if (expired) fail(APP, "编译超时，请精简组件后重试。");
    const messages = (error as esbuild.BuildFailure).errors;
    if (messages?.length) throw new BuildError(messages.slice(0, 6).map(issue));
    return fail(APP, "无法解析组件，请检查 TSX 语法和嵌套深度。");
  } finally {
    clearTimeout(timer);
    await ctx?.dispose();
  }
}

// 旧入口会吞掉 React 异常。仅在作者预览时，用原 TSX、CSS 和新固定入口构建内存副本。
// 校验或构建失败仍使用已保存产物。绝不覆盖快照，也不影响历史、访客或社区页面。
const legacyPreviews = new Map<string, Promise<BuildArtifact | null>>();
export async function legacyPreview(files: Record<string, string>, artifact: BuildArtifact) {
  if (files[MAIN] !== legacyEntry || createHash("sha256").update(JSON.stringify(files)).digest("hex") !== artifact.hash)
    return artifact;
  let candidate = legacyPreviews.get(artifact.hash);
  if (!candidate) {
    if (legacyPreviews.size >= 12) legacyPreviews.delete(legacyPreviews.keys().next().value!);
    candidate = buildWeb({ ...files, [MAIN]: entry }).catch(() => null);
    legacyPreviews.set(artifact.hash, candidate);
  }
  return await candidate ?? artifact;
}
