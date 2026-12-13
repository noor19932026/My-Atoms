import { communityJson, communityResponse } from "@/lib/community";
import { listResources } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return communityResponse(async () => communityJson({ resources: listResources() }));
}
