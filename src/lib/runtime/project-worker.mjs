// 每个进程只加载一个已编译的版本。平台模板在服务进程中渲染，应用 JS 只交给浏览器沙箱。
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[mc]?[jt]s$/.test(name)) name += ".ts";
  return next(name, ctx);
} });
const [{ renderPreviewHtml }, { webResponse }] = await Promise.all([
  import("../builder.ts"), import("../web/render.ts"),
]);
hooks.deregister();
let instance;
let idle;
function renew() {
  clearTimeout(idle);
  idle = setTimeout(() => process.exit(0), 300000);
}
renew();
process.once("disconnect", () => process.exit(0));
process.on("message", async msg => {
  try {
    if (!process.send || !msg?.seq) throw Error();
    if (msg.action === "start") {
      if (instance || !msg.pid || !msg.version || !msg.artifact?.js ||
          createHash("sha256").update(JSON.stringify(msg.artifact)).digest("hex") !== msg.artifactHash) throw Error();
      instance = { pid: msg.pid, version: msg.version, artifact: msg.artifact, title: msg.title, accent: msg.accent };
      process.send({ seq: msg.seq, version: instance.version, ready: true });
    } else if (instance && msg.action === "page" && msg.version === instance.version && msg.pid === instance.pid) {
      const { artifact, title, accent } = instance;
      const page = { artifact, title, accent, picker:true, diagnostics: !!msg.diagnostics };
      if (artifact.web) {
        const response = webResponse(page, true);
        process.send({ seq:msg.seq, version:instance.version, html:await response.text(), headers:Object.fromEntries(response.headers) });
      } else {
        if (!/^[0-9a-f]{64}$/.test(msg.token)) throw Error();
        const html = renderPreviewHtml({ ...page, projectId:instance.pid, token:msg.token });
        process.send({ seq:msg.seq, version:instance.version, html });
      }
    } else throw Error();
    renew();
  } catch { process.exit(1); }
});
