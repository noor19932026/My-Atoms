import { notFound } from "next/navigation";
import { features } from "@/lib/features";
import { projectUsage } from "@/lib/usage";
import { pendingMessage } from "@/lib/chat/journal";
import { conversation } from "@/lib/dialogue";
import Workspace from "@/components/Workspace";
import * as store from "@/lib/store";
import { accessProject, editorAccess } from "@/lib/session";
import { llmEnabled, visionStatus } from "@/lib/llm";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const entry = store.getProjectBySlug(slug);
  const project = entry && await accessProject(entry.id);
  if (!project) notFound();

  const usage = projectUsage(project.id);
  const [files, versions, rawRuns] = await Promise.all([
    store.getFiles(project),
    store.listVersions(project.id),
    store.listRuns(project.id),
  ]);
  const runs = rawRuns.map(usage.run);

  const latest = versions[0] ?? null;
  const lastRun = runs.length ? runs[runs.length - 1] : null;

  const access = await editorAccess();
  const capabilities = features();
  const readOnlyAgent = process.env.ATOMS_AGENT_READONLY === "1";
  const history = conversation(project, runs, versions, usage.byRef, access !== "viewer");
  const events = lastRun ? store.getEvents(lastRun.id) : [];

  return (
    <Workspace
      key={project.id}
      access={access}
      project={project}
      initialFiles={files}
      initialVersions={versions.map((v) => ({
        id: v.id,
        runId: v.runId,
        label: v.label,
        createdAt: v.createdAt,
        fileCount: v.fileCount,
      }))}
      initialRuns={runs}
      initialRun={lastRun}
      initialHistory={history}
      pendingMessage={access !== "viewer" ? pendingMessage(project.id) : undefined}
      initialProposal={usage.proposal(store.pendingReview(project.id))}
      capabilities={capabilities}
      initialDiagnostics={capabilities.diagnostics ? store.diagnostics(project.id) : []}
      modelEnabled={llmEnabled()}
      visionEnabled={visionStatus().enabled}
      readOnlyAgent={access !== "viewer" && readOnlyAgent}
      allowReproduction={readOnlyAgent && process.env.ATOMS_DISABLE_DEBUG !== "1" && llmEnabled("TASK")}
      initialEvents={events}
      initialPreviewUrl={latest ? `/api/preview/${project.id}?v=${latest.id}` : null}
    />
  );
}
