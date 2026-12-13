import { author } from "@/lib/session";
import { getBalance, listProjects } from "@/lib/store";
import { llmEnabled, llmModel } from "@/lib/llm";
import Studio from "@/components/Studio";
import type { StudioView } from "@/components/Studio";

export default async function StudioPage({ view }: { view: StudioView }) {
  const owner = await author();
  return <Studio view={view} projects={listProjects(owner)} balance={getBalance(owner)}
    engine={llmEnabled() ? llmModel() + " 已配置" : "本地引擎"} />;
}
