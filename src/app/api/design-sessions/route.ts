import { readSessions, writeSession } from "@/lib/design/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return readSessions();
}

export async function POST(request: Request) {
  return writeSession(request, "create");
}
