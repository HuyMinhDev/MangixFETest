import { tiktokProxy } from "@/lib/server/tiktok";

type Context = RouteContext<"/api/tiktok/[...path]">;

async function handle(request: Request, ctx: Context) {
  const { path } = await ctx.params;
  return tiktokProxy(request, path);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
