import type {
  AgentEvent, AgentRequest, DecisionInput, DecisionRecord, Metric, Snapshot,
} from "./contracts";

// Server-only execution boundary. Never serialize this object into a model request.
export type ReadOnlyContext = {
  scope: { owner: string; pid: string };
  baseVersionId: string;
  request: AgentRequest;
  taskId: string;
  revision: number;
  recent?: DecisionInput["recent"];
  priorRefs?: Record<string, string>;
  signal: AbortSignal;
  deadlineAt: number;
  emit: (event: Pick<AgentEvent, "kind" | "summary" | "resultRef" | "code"> & {
    result?: Snapshot["result"];
  }) => void;
  record: (entry: DecisionRecord | Metric) => void;
};
