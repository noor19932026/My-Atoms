import { llmEnabled, llmModel } from "@/lib/llm";
import { editorAccess } from "@/lib/session";
import DesignDesk from "@/components/design/DesignDesk";

export const dynamic = "force-dynamic";
export const metadata = { title: "需求讨论 · Atoms Mini" };

export default async function DesignPage() {
  const access = await editorAccess();
  return <DesignDesk access={access} modelName={access !== "viewer" && llmEnabled() ? llmModel() : null}/>;
}
