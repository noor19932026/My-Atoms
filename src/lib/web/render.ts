import { createHash } from "node:crypto";
import type { BuildArtifact } from "../builder";
import { pickerScript, previewMonitor } from "../preview-monitor";

type Page = { artifact: BuildArtifact; title: string; accent: string; picker?:boolean; diagnostics?: boolean };

// 不复用数据应用的引导脚本。生成代码无需项目标识、会话或运行时数据授权。
export function webResponse({ artifact, title, accent, diagnostics, picker }: Page, embeddable: boolean) {
  if (!artifact.web || !artifact.js) return new Response("Web 产物不可用", { status: 503 });
  const heading = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const color = /^#[a-f0-9]{6}$/i.test(accent) ? accent : "#4a62ff";
  const css = artifact.css.replace(/<\/style/gi, tag => "<\\/" + tag.slice(2));
  const before = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    "<title>" + heading + "</title>",
    "<style>:root{--accent:" + color + "}body{margin:0}#root{min-height:100vh;min-height:100dvh}</style>",
    "<style>" + css + "</style>",
    '</head><body><div id="root"></div>',
    "<script>",
  ].join("\n");
  const monitor = diagnostics ? previewMonitor(artifact.previewMap, before, "try {\n", picker) : picker ? pickerScript() : "";
  // 浏览器先把 CRLF/CR 解析为 LF。监控代码来自函数源码，也要在计算哈希前统一换行。
  const script = [
    monitor + "try {",
    artifact.js.replace(/<\/script/gi, tag => "<\\/" + tag.slice(2)),
    "} catch (error) {",
    ...(diagnostics ? ['  window.dispatchEvent(new CustomEvent("atoms:uncaught", {detail:error}));'] : []),
    '  document.getElementById("root").textContent = "无法启动应用，请返回工作台检查。";',
    '  if (parent !== window) parent.postMessage({type:"atoms:error"}, "*");',
    "}",
  ].join("\n").replace(/\r\n?/g, "\n");
  const hash = createHash("sha256").update(script).digest("base64");
  const html = before + script + "</script>\n</body></html>";
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-dns-prefetch-control": "off",
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()",
      "content-security-policy": [
        "sandbox allow-scripts", "default-src 'none'", "script-src 'sha256-" + hash + "'",
        "script-src-attr 'none'", "style-src 'unsafe-inline'", "img-src data:", "connect-src 'none'",
        "frame-src 'none'", "worker-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
        embeddable ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      ].join("; "),
    },
  });
}
