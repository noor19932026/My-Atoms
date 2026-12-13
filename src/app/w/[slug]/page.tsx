import { notFound } from "next/navigation";
import { conversation } from "@/lib/dialogue";
import Workspace from "@/components/Workspace";
import * as store from "@/lib/store";
import { author } from "@/lib/session";
import { llmEnabled } from "@/lib/llm";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const owner = await author();
  const entry = store.getProjectBySlug(slug);
  const project = entry && store.ownedProject(owner, entry.id);
  if (!project) notFound();

  const [files, versions, runs, balance] = await Promise.all([
    store.getFiles(project),
    store.listVersions(project.id),
    store.listRuns(project.id),
    store.getBalance(owner),
  ]);

  const latest = versions[0] ?? null;
  const lastRun = runs.length ? runs[runs.length - 1] : null;

  const history = conversation(project, runs, versions);
  const events = lastRun ? store.getEvents(lastRun.id) : [];

  return (
    <Workspace
      key={project.id}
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
      initialProposal={store.pendingReview(project.id)}
      initialDiagnostics={store.diagnostics(project.id)}
      modelEnabled={llmEnabled()}
      initialEvents={events}
      initialBalance={balance}
      initialPreviewUrl={latest ? `/api/preview/${project.id}?v=${latest.id}` : null}
    />
  );
}
