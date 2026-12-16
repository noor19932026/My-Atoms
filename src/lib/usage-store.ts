import { debugTransaction, readTransaction } from "./store";
import type { TurnUsage } from "./usage-types";

// Only server-generated references and stage names cross this storage boundary.
function identifiers(...keys: string[]) {
  if (!keys.every(k => typeof k === "string" && /^[a-zA-Z0-9:_-]{1,180}$/.test(k)))
    throw new TypeError("模型用量标识无效");
}

export function recordAttempt(turn: string, call: string, stage: string): void {
  identifiers(turn, call);
  if (typeof stage !== "string" || !/^[A-Z_]{1,64}$/.test(stage)) throw new TypeError("模型调用阶段无效");
  debugTransaction(sql => {
    sql.prepare(`INSERT INTO turn_usage_calls(turn,call,stage) VALUES(?,?,?)
      ON CONFLICT(turn,call) DO NOTHING`).run(turn, call, stage);
  });
}

const count = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;

export function recordTokens(turn: string, call: string, input: number | null, output: number | null): void {
  identifiers(turn, call);
  const received = count(input), sent = count(output);
  if (received === null && sent === null) return;
  // An aborted request remains counted. Late reports may fill missing sides, never change a known value.
  debugTransaction(sql => {
    sql.prepare(`UPDATE turn_usage_calls SET input_tokens=COALESCE(input_tokens,?),
      output_tokens=COALESCE(output_tokens,?) WHERE turn=? AND call=?`).run(received, sent, turn, call);
  });
}

export function linkUsage(turn: string, scope: string, ref: string): void {
  identifiers(turn, scope, ref);
  // Transport replay or a later confirmation cannot take ownership of an existing reference.
  debugTransaction(sql => {
    sql.prepare(`INSERT INTO turn_usage_links(scope,ref,turn) VALUES(?,?,?)
      ON CONFLICT(scope,ref) DO NOTHING`).run(scope, ref, turn);
  });
}

function empty(): TurnUsage {
  return { requests: 0, inputTokens: 0, outputTokens: 0, missingInput: 0, missingOutput: 0, stages: [] };
}

const totals = `SELECT turn,stage,COUNT(*) AS n,SUM(input_tokens) AS input,SUM(output_tokens) AS output,
  COUNT(*)-COUNT(input_tokens) AS missing_input,COUNT(*)-COUNT(output_tokens) AS missing_output
  FROM turn_usage_calls WHERE `;
const grouped = " GROUP BY turn,stage ORDER BY MIN(rowid)";

function aggregate(rows: Record<string, unknown>[]) {
  const usage = new Map<string, TurnUsage>();
  for (const row of rows) {
    const key = String(row.turn);
    const entry = usage.get(key) ?? empty();
    entry.requests += Number(row.n);
    entry.stages.push({ stage: String(row.stage), requests: Number(row.n) });
    entry.missingInput += Number(row.missing_input);
    entry.missingOutput += Number(row.missing_output);
    entry.inputTokens = (entry.inputTokens ?? 0) + Number(row.input ?? 0);
    entry.outputTokens = (entry.outputTokens ?? 0) + Number(row.output ?? 0);
    usage.set(key, entry);
  }
  for (const item of usage.values()) {
    if (item.missingInput === item.requests) item.inputTokens = null;
    if (item.missingOutput === item.requests) item.outputTokens = null;
  }
  return usage;
}

export function usageIndex(scope: string): Map<string, TurnUsage> {
  identifiers(scope);
  return readTransaction(sql => {
    const links = sql.prepare("SELECT ref,turn FROM turn_usage_links WHERE scope=?").all(scope);
    const result = new Map<string, TurnUsage>();
    if (!links.length) return result;
    // One grouped query per scope. A turn linked to several objects contributes only once.
    const byTurn = aggregate(sql.prepare(totals +
      "turn IN (SELECT turn FROM turn_usage_links WHERE scope=?)" + grouped).all(scope));
    for (const link of links) result.set(String(link.ref), byTurn.get(String(link.turn)) ?? empty());
    return result;
  });
}

export function turnUsage(turn: string): TurnUsage | undefined {
  identifiers(turn);
  return readTransaction(sql => {
    const recorded = aggregate(sql.prepare(totals + "turn=?" + grouped).all(turn)).get(turn);
    if (recorded) return recorded;
    return sql.prepare("SELECT 1 FROM turn_usage_links WHERE turn=? LIMIT 1").get(turn) ? empty() : undefined;
  });
}
