import { createHash } from "node:crypto";
import * as esbuild from "esbuild";
import ts from "typescript";
import { BuildError, type BuildArtifact, type BuildIssue } from "../builder";
import { previewMap } from "../preview-monitor";
import type { WebContent } from "./types";

const MAIN = "src/main.tsx";
const APP = "src/App.tsx";
const CSS = "src/styles.css";
const namespace = "atoms-web";
// 只补齐未绑定的 React 全局写法，显式 import 和组件局部变量仍优先。
const reactBindings = "atoms-react-bindings";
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

export function webFiles(web: WebContent): Record<string, string> {
  return { [MAIN]: entry, [APP]: web.tsx, [CSS]: web.css };
}

function fail(file: string, message: string, line = 1, column = 0, text = ""): never {
  throw new BuildError([{ file, line, column, message, text: text.slice(0, 240) }]);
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

function validateApp(source: string) {
  const tree = ts.createSourceFile(APP, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  let exported = false;
  function problem(node: ts.Node, message: string): never {
    const pos = node.getStart(tree);
    const { line, character } = tree.getLineAndCharacterOfPosition(pos);
    fail(APP, message, line + 1, character, source.slice(pos - character).split(/\r?\n/, 1)[0]);
  }
  function inspect(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== "react") {
        problem(node, 'App 仅允许从 "react" 导入。样式由入口自动加载，请移除其他 import。');
      }
    }
    if (ts.isImportEqualsDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)
      || ts.isMetaProperty(node) || node.kind === ts.SyntaxKind.ImportKeyword) {
      problem(node, "不能动态导入、重导出外部文件或访问模块环境。");
    }
    if ((ts.isExportAssignment(node) && !node.isExportEquals)
      || ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
        && node.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword))
      || (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)
        && node.exportClause.elements.some(e => e.name.text === "default"))) exported = true;

    if (ts.isIdentifier(node) && denied.has(node.text)) {
      problem(node, "独立 Web 应用不支持 " + node.text + "，请改用组件状态、本地计算或内联图形。");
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
    }
    if (ts.isJsxAttribute(node)) {
      const attr = node.name.getText(tree).toLowerCase();
      if (["src", "srcset", "href", "xlinkhref", "action", "formaction", "srcdoc", "poster", "ping"].includes(attr)) {
        const value = node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (!value || !ts.isStringLiteralLike(value) || !/^(?:#|data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,])/i.test(value.text)) {
          problem(node, "不能加载外部资源或跳转页面，请使用页内锚点、内联 SVG 或 CSS 图形。");
        }
      }
    }
    if (ts.isCallExpression(node)) {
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
}

function virtualFiles(app: string, css: string): esbuild.Plugin {
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" && (args.path === MAIN || args.path === reactBindings))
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
        if (args.path === MAIN) return { contents: entry, loader: "tsx" };
        if (args.path === APP) return { contents: app, loader: "tsx" };
        if (args.path === CSS) return { contents: css, loader: "css" };
        return { errors: [{ text: "缺少固定入口文件。" }] };
      });
    },
  };
}

function issue(message: esbuild.Message): BuildIssue {
  const at = message.location;
  return {
    file: at?.file.endsWith(CSS) ? CSS : APP, line: at?.line ?? 1, column: at?.column ?? 0,
    message: message.text.slice(0, 320), text: at?.lineText.slice(0, 240) ?? "",
  };
}

export async function buildWeb(files: Record<string, string>): Promise<BuildArtifact> {
  const start = performance.now();
  if (Object.keys(files).length !== 3 || ![MAIN, APP, CSS].every(f => Object.hasOwn(files, f) && typeof files[f] === "string")
      || files[MAIN] !== entry) fail(MAIN, "入口固定，只能修改 src/App.tsx 和 src/styles.css。");
  if (Buffer.byteLength(files[APP]) > 128 * 1024) fail(APP, "App.tsx 超过 128 KiB，请简化组件。");
  if (Buffer.byteLength(files[CSS]) > 96 * 1024) fail(CSS, "样式超过 96 KiB，请精简。");
  const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  let ctx: esbuild.BuildContext | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  try {
    const app = files[APP];
    validateApp(app);
    ctx = await esbuild.context({
      entryPoints: [MAIN], inject: [reactBindings], outdir: "out", bundle: true, write: false, platform: "browser",
      format: "iife", target: "es2020", jsx: "automatic", tsconfigRaw: {},
      define: { "process.env.NODE_ENV": '"production"' }, sourcemap: "external", sourcesContent: false,
      minify: true, legalComments: "none", logLevel: "silent", plugins: [virtualFiles(app, files[CSS])],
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
