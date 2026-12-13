import { debugRoute } from "@/lib/debug/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export const GET = (req: Request, ctx: Context) => debugRoute(req, ctx, "list");
export const POST = (req: Request, ctx: Context) => debugRoute(req, ctx, "start");
