import { llmEnabled, llmModel } from "@/lib/llm";
import DesignDesk from "@/components/design/DesignDesk";

export const dynamic = "force-dynamic";
export const metadata = { title: "需求讨论 · Atoms Mini" };

export default function DesignPage() {
  return <DesignDesk modelName={llmEnabled() ? llmModel() : null}/>;
}
