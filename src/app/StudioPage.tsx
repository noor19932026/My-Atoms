import { author, editorAccess, sharedDemo } from "@/lib/session";
import { listProjects } from "@/lib/store";
import { llmEnabled, llmModel } from "@/lib/llm";
import Studio from "@/components/Studio";
import type { StudioView } from "@/components/Studio";

export default async function StudioPage({ view }: { view: StudioView }) {
  const owner = await author();
  return <Studio access={await editorAccess()} view={view} projects={listProjects(owner, sharedDemo())} modelName={llmEnabled() ? llmModel() : null}
    sharedWorkspace={sharedDemo()}/>;
}
