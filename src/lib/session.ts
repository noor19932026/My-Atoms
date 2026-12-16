import { canEdit, inviteAccess, inviteCookie } from "./invite";
import { basePath } from "./app-path";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { digest, getRun, projectScope, sharedDemo } from "./store";

async function session(name: string, create: boolean) {
  const jar = await cookies();
  let raw = jar.get(name)?.value;
  if (!raw || !/^[a-f0-9]{64}$/.test(raw)) {
    if (!create) return "";
    raw = randomBytes(32).toString("hex");
    jar.set(name, raw, {
      path: basePath || "/", httpOnly: true, sameSite: "lax", maxAge: 30 * 86400,
      secure: (await headers()).get("x-forwarded-proto") === "https",
    });
  }
  return digest(name + ":" + raw);
}

export const visitor = () => session("atoms_visitor", true);
export { sharedDemo };
const demoOwner = digest("atoms_workspace:shared_demo:v1");

export const author = async (create = false) => sharedDemo() ? demoOwner : session("atoms_author", create);

export async function editorAccess() {
  return inviteAccess((await cookies()).get(inviteCookie)?.value);
}

export function allowedWrite(request: Request) {
  return allowedOrigin(request) && canEdit(request);
}

export function allowedOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const proto = request.headers.get("x-forwarded-proto") || new URL(request.url).protocol.slice(0, -1);
    return url.host === request.headers.get("host") && url.protocol === proto + ":";
  } catch {
    return false;
  }
}

export async function accessProjectScope(id: string, request?: Request) {
  if (request && !allowedWrite(request)) return null;
  return projectScope(id, sharedDemo() ? null : await author());
}

export async function accessProject(id: string, request?: Request) {
  return (await accessProjectScope(id, request))?.project ?? null;
}

export async function accessRun(id: string, request?: Request) {
  const run = getRun(id);
  if (!run || !await accessProject(run.projectId, request)) return null;
  return run;
}

export const missing = () => Response.json({ error: "资源不存在" }, { status: 404 });
