import { basePath } from "./app-path";
import { assertSafePath } from "./vfs";
import * as esbuild from "esbuild";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { previewMap, pickerScript, previewMonitor, type PreviewMap } from "./preview-monitor";

export interface BuildArtifact {
  web?: true;
  previewMap?: PreviewMap;
  js: string;
  css: string;
  hash: string;
  ms: number;
}

export interface BuildIssue {
  file: string;
  line: number;
  column: number;
  message: string;
  text: string;
}

export class BuildError extends Error {
  issues: BuildIssue[];
  constructor(issues: BuildIssue[]) {
    super(issues[0]?.message || "构建失败");
    this.issues = issues;
  }
}

export async function buildProject(files: Record<string, string>): Promise<BuildArtifact> {
  const started = performance.now();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "atoms-build-"));

  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, assertSafePath(rel));
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
    }

    const result = await esbuild.build({
      absWorkingDir: dir,
      entryPoints: ["src/main.tsx"],
      outdir: "out",
      bundle: true,
      write: false,
      format: "esm",
      target: "es2020",
      jsx: "automatic",
      loader: { ".css": "css" },
      logLevel: "silent",
      sourcemap: "external",
      sourcesContent: false,
      minify: false,
      // 从宿主 node_modules 解析 react / react-dom
      nodePaths: [path.join(process.cwd(), "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
    });

    const jsFile = result.outputFiles.find((f) => f.path.endsWith(".js"));
    const cssFile = result.outputFiles.find((f) => f.path.endsWith(".css"));

    if (!jsFile) {
      throw new BuildError([
        { file: "src/main.tsx", line: 0, column: 0, message: "没有产出 JS 文件", text: "" },
      ]);
    }

    const artifact: BuildArtifact = {
      previewMap: previewMap(result.outputFiles),
      js: jsFile.text,
      css: cssFile?.text ?? "",
      hash: crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex"),
      ms: Math.round(performance.now() - started),
    };
    return artifact;
  } catch (err) {
    if (err instanceof BuildError) throw err;
    const e = err as esbuild.BuildFailure;
    const issues: BuildIssue[] = (e.errors ?? []).map((x) => ({
      file: x.location?.file ?? "unknown",
      line: x.location?.line ?? 0,
      column: x.location?.column ?? 0,
      message: x.text,
      text: x.location?.lineText ?? "",
    }));
    throw new BuildError(
      issues.length
        ? issues
        : [{ file: "unknown", line: 0, column: 0, message: String(err), text: "" }],
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 内联 HTML：单请求、无 CORS、版本由 URL 决定，天然可缓存 */
export function renderPreviewHtml(opts: {
  artifact: BuildArtifact;
  projectId: string;
  accent: string;
  title: string;
  token: string;
  readOnly?: boolean;
  diagnostics?: boolean;
  picker?: boolean;
}): string {
  const safeJs = opts.artifact.js.replace(/<\/script/gi, "<\\/script");
  const safeCss = opts.artifact.css.replace(/<\/style/gi, "<\\/style");

  const before = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${opts.title.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</title>
<style>${safeCss}</style>
<!-- 主题色必须放在应用 CSS 之后，否则同优先级下会被覆盖 -->
<style>:root{--accent:${opts.accent};--accent-soft:color-mix(in srgb, ${opts.accent} 12%, #fff);}</style>
${opts.readOnly ? "<style>.btn-primary,.record-table th:last-child,.record-table td:last-child,form.form{display:none!important}</style>" : ""}
</head>
<body>
<div id="root"></div>
<script>
  window.__ATOMS__ = {
    projectId: ${JSON.stringify(opts.projectId)},
    apiBase: ${JSON.stringify(basePath)},
    token: ${JSON.stringify(opts.token ?? null)}
  };
  ${opts.readOnly && !opts.token ? `// 未确认的结构预览使用空列表，不发出任何业务数据请求。
  window.fetch = async function (_, init) {
    return init && init.method === "GET" ? Response.json({data:[]}) : Response.json({error:"候选只能预览"}, {status:403});
  };` : ""}
  window.addEventListener("error", function (e) {
    try { window.parent.postMessage({ type: "atoms:error" }, "*"); } catch (_) {}
  });
  window.addEventListener("unhandledrejection", function (e) {
    try { window.parent.postMessage({ type: "atoms:error" }, "*"); } catch (_) {}
  });
  window.addEventListener("load", function () {
    try { window.parent.postMessage({ type: "atoms:ready" }, "*"); } catch (_) {}
  });
`;
  const after = '</script>\n<script type="module">\n';
  const monitor = opts.diagnostics ? previewMonitor(opts.artifact.previewMap, before, after, opts.picker) : opts.picker ? pickerScript() : "";
  return `${before}${monitor}${after}${safeJs}</script>
</body>
</html>`;
}
