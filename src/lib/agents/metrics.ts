import { metric } from "./contracts";
import type { Metric } from "./contracts";
import type { ReadOnlyContext } from "./runtime";

// Single-use stage timer. Raw input, model output and tool payloads never enter metrics.
export function startSpan(ctx: ReadOnlyContext, stage: Metric["stage"], spanId: string) {
  const start = performance.now();
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  return {
    onUsage(input: number | null, output: number | null) {
      inputTokens = input;
      outputTokens = output;
    },
    finish(outcome: Metric["outcome"]) {
      ctx.record(metric.parse({
        requestId: ctx.request.requestId, spanId, stage, outcome,
        durationMs: Math.round(performance.now() - start), inputTokens, outputTokens,
      }));
    },
  };
}
