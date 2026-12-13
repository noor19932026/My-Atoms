import { renderPreviewHtml } from "./builder";
import { communityPreview, getArtifact, getDeployment, getVersion, issueGrant, type Environment } from "./store";
import type { Project } from "./types";

export function applicationPage(project: Project, subject: string, env: Environment) {
  const preview = env === "preview";
  const id = preview ? project.draftVersionId : project.publishedVersionId;
  const binding = preview ? id : getDeployment(project)?.id;
  if (!id || !binding) return new Response("应用不可用", { status: 404 });
  const version = getVersion(project.id, id);
  const artifact = version && getArtifact(project.id, version.artifactHash);
  if (!version || !artifact) return new Response("版本产物不可用", { status: 503 });

  const html = renderPreviewHtml({
    artifact, projectId: project.id, title: version.spec.appName, accent: version.spec.accent,
    token: issueGrant(project.id, subject, env, binding),
  });
  return serveApp(html, preview);
}

export function resourcePage(id: string, subject: string) {
  const html = renderPreviewHtml(communityPreview(id, subject));
  return serveApp(html, true);
}

function serveApp(html: string, embeddable: boolean) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": [
        "sandbox allow-scripts allow-forms allow-modals",
        "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
        "img-src data: blob:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'",
        embeddable ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      ].join("; "),
    },
  });
}
