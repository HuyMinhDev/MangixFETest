import { finishTiktokLink } from "@/lib/server/tiktok";

export async function GET(request: Request) {
  return finishTiktokLink(request);
}
