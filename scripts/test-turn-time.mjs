import assert from "node:assert/strict";
import { completionTime, formatDuration, runDuration } from "../src/lib/turn-time.ts";

assert.equal(formatDuration(0), "不足 1 秒");
assert.equal(formatDuration(999), "不足 1 秒");
assert.equal(formatDuration(59_999), "59 秒");
assert.equal(formatDuration(60_000), "1 分 0 秒");
assert.equal(formatDuration(3_661_020), "1 小时 1 分 1 秒");
assert.equal(completionTime(Date.UTC(2026, 11, 13, 16, 3, 2)), "12/14 00:03:02");
assert.equal(completionTime(Number.NaN), undefined);

const start = Date.UTC(2026, 11, 13, 12, 45);
const running = { startedAt: start, preparationMs: 51_000 };
assert.equal(runDuration(running), undefined);
assert.equal(runDuration(running, start + 4_000), 55_000);
assert.equal(runDuration({ ...running, finishedAt: start + 5_000 }, start + 60_000), 56_000);
assert.equal(runDuration({ startedAt: start, finishedAt: start + 15 }), 15);
assert.equal(runDuration({ startedAt: start, finishedAt: start - 1 }), undefined);
console.log("PASS 会话耗时合并方案和执行阶段，完成后不再增长，跨日按北京时间显示");
