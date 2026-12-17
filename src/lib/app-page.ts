import { renderPreviewHtml } from "./builder";
import { webResponse } from "./web/render";
import { features } from "./features";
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
  const diagnostics = preview && features().diagnostics;
  if (artifact.web) {
    const page = { title: version.spec.appName, accent: version.spec.accent, diagnostics, picker:preview };
    if (diagnostics && !artifact.previewMap) {
      return import("./web/build").then(({ legacyPreview }) => legacyPreview(version.files, artifact))
        .catch(() => artifact).then(result => webResponse({ ...page, artifact: result }, true));
    }
    return webResponse({ ...page, artifact }, preview);
  }
  if (version.spec.web) return new Response("Web 产物不匹配", { status: 503 });

  const html = renderPreviewHtml({
    artifact, projectId: project.id, title: version.spec.appName, accent: version.spec.accent, diagnostics, picker:preview,
    token: issueGrant(project.id, subject, env, binding),
  });
  return serveApp(html, preview);
}

export function resourcePage(id: string, subject: string) {
  const snapshot = communityPreview(id, subject);
  if (snapshot.artifact.web) return webResponse(snapshot, true);
  return serveApp(renderPreviewHtml(snapshot), true);
}

export function historyPage(project: Project, subject: string, versionId: string) {
  const version = getVersion(project.id, versionId);
  if (!version) return new Response("版本不存在", { status: 404 });
  const artifact = getArtifact(project.id, version.artifactHash);
  if (!artifact) return new Response("版本产物不可用", { status: 503 });
  if (artifact.web) return webResponse({ artifact, title: version.spec.appName, accent: version.spec.accent }, true);
  if (version.spec.web) return new Response("Web 产物不匹配", { status: 503 });
  return serveApp(renderPreviewHtml({
    artifact, projectId: project.id, title: version.spec.appName, accent: version.spec.accent, readOnly: true,
    token: issueGrant(project.id, subject, "history", version.id),
  }), true);
}

export function serveApp(html: string, embeddable: boolean) {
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
