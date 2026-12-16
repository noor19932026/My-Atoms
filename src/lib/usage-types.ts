/** Counts for a single user turn. When some responses lack usage, totals cover known values only. */
export type TurnUsage = {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  missingInput: number;
  missingOutput: number;
  stages: { stage: string; requests: number }[];
};
