import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BuildArtifact } from "../builder";
import type { Field, Spec } from "../types";
import { browserEnvironment } from "../qa/python";
import type { DebugEvidence, Observation } from "./types";

type Target = { collection: string; name: string };
type Reply = { status: number; json?: { reason?: string; error?: string; data?: unknown } };
const limit = 120_000;

function sample(field: Field) {
  switch (field.type) {
    case "number": return 17;
    case "boolean": return true;
    case "date": return "2030-02-03";
    case "select": return field.options?.[0] ?? "隔离验证";
    default: return "隔离验证";
  }
}

async function isolatedRecords(spec: Spec, artifact: BuildArtifact, collection: string, inputs: object,
  signal: AbortSignal): Promise<[Reply, Reply] | null> {
  signal.throwIfAborted();
  const folder = await mkdtemp(path.join(tmpdir(), "atoms-debug-"));
  try {
    return await new Promise(resolve => {
      const child = spawn(process.execPath, [path.resolve("src/lib/qa/debug-data.ts")], {
        env: { ...browserEnvironment(), ATOMS_DATA_DIR: folder, ATOMS_LLM_DISABLED: "1" },
        stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      });
      let output = "", failed = false;
      const abort = () => { failed = true; child.kill(); };
      const timer = setTimeout(abort, 8000);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        if (output.length + chunk.length > limit) abort();
        else output += chunk;
      });
      child.stdin.on("error", abort);
      child.on("error", () => { failed = true; });
      child.once("close", code => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (failed || code !== 0) return resolve(null);
        try {
          const rows = output.trim().split("\n").map(row => JSON.parse(row));
          resolve(rows.length === 3 && typeof rows[0]?.pid === "string" ? [rows[1], rows[2]] : null);
        } catch { resolve(null); }
      });
      child.stdin.end([{ spec, artifact }, { collection, method: "POST", body: JSON.stringify(inputs) },
        { collection, method: "GET" }].map(row => JSON.stringify(row)).join("\n") + "\n");
    });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 2 });
  }
}

export async function replayRecordConstraint(spec: Spec, artifact: BuildArtifact, target: Target,
  signal: AbortSignal): Promise<{ checks: Observation[]; evidence: DebugEvidence[] } | null> {
  if (spec.web || artifact.web) return null;
  const collection = spec.collections.find(row => row.name === target.collection);
  const field = collection?.fields.find(row => row.name === target.name);
  if (!collection || !field) return null;
  const body = Object.fromEntries(collection.fields.filter(f => f.required && f.name !== field.name)
    .map(f => [f.name, sample(f)]));
  const replies = await isolatedRecords(spec, artifact, collection.name, body, signal);
  signal.throwIfAborted();
  if (!replies) return null;
  const [created, listed] = replies;
  const rows = listed.json?.data;
  if (listed.status !== 200 || !Array.isArray(rows)) return null;
  const rejected = created.status === 400 && created.json?.reason === "required" &&
    created.json.error === `「${field.label}」为必填项` && rows.length === 0;
  const accepted = created.status === 200 && rows.length === 1 && !!rows[0]?.data &&
    !Object.hasOwn(rows[0].data, field.name) && Object.entries(body).every(([key, value]) => rows[0].data[key] === value);
  if (!accepted && !rejected) return null;
  const actual = rejected ? "实际记录接口拒绝该字段留空，独立读回无记录。" : "实际记录接口接受该字段留空，已从临时记录库读回。";
  return {
    checks: [{ id: "offline_field_required", status: rejected ? "failed" : "passed", expected: "允许所指字段留空并能读回记录",
      actual, detail: "仅验证临时数据接口及写入读回，用户页面操作需独立复测。" }],
    evidence: [{ id: rejected ? "record_before" : "record_candidate", source: "verification",
      code: rejected ? "record.required" : "record.readback", summary: actual }],
  };
}
