import { managedAccess, managedRedemption } from "./operations/access";
import { inviteRequired } from "./store";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type InviteAccess = "open" | "viewer" | "editor";
export const inviteCookie = "atoms_edit";
export const inviteSeconds = 7 * 86400;

// An enabled deployment with no valid codes stays read-only. Never use the shared author as proof.
function keys() {
  return (process.env.ATOMS_INVITE_CODES ?? "").split(",").map(s => s.trim())
    .filter(s => /^[A-Za-z0-9_-]{16,128}$/.test(s));
}

const digest = (text: string) => createHash("sha256").update(text).digest();
const signature = (key: string, body: string) =>
  createHmac("sha256", key).update("atoms:edit:v1:" + body).digest();

export function redeem(code: unknown) {
  if (!inviteRequired() || typeof code !== "string" || code.length > 160) return;
  const input = digest(code.trim());
  const key = keys().find(item => timingSafeEqual(input, digest(item)));
  if (!key) return managedRedemption(code.trim(),inviteSeconds);
  const body = (Date.now() + inviteSeconds * 1000) + "." + randomBytes(16).toString("hex");
  return body + "." + signature(key, body).toString("hex");
}

export function inviteAccess(value?: string): InviteAccess {
  if (!inviteRequired()) return "open";
  if (value?.startsWith("managed.")) return managedAccess(value) ? "editor" : "viewer";
  const parts = value && /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value);
  if (!parts || Number(parts[1]) <= Date.now()) return "viewer";
  const mac = Buffer.from(parts[3], "hex");
  return keys().some(key => timingSafeEqual(signature(key, parts[1] + "." + parts[2]), mac)) ? "editor" : "viewer";
}

export function canEdit(req: Request) {
  const cookie = req.headers.get("cookie")?.split(";").map(s => s.trim())
    .find(s => s.startsWith(inviteCookie + "="));
  return inviteAccess(cookie?.slice(inviteCookie.length + 1)) !== "viewer";
}
