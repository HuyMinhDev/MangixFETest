import { startTiktokLink } from "@/lib/server/tiktok";

export async function GET(request: Request) {
  return startTiktokLink(request);
}
