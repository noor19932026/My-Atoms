import { randomBytes } from "node:crypto";

// Write only the requested value to stdout, for direct use in a private environment file.
const count = Number(process.argv[2] ?? 1);
if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
  console.error("请输入 1 到 100 之间的整数。");
  process.exitCode = 1;
} else {
  console.log(Array.from({ length: count }, () => randomBytes(24).toString("base64url")).join(","));
}
