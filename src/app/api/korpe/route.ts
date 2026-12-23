import { validCartEvent } from "@/lib/cart-funnel";
import { writeCartEvent } from "@/lib/cart-metrics";

export const runtime = "nodejs";
const maxBytes = 16 * 1024;
const origins = new Set(["https://www.galago.ba","https://galago.ba","https://wktcnu-i5.myshopify.com","https://checkout.shopify.com","null"]);
function reply(status: number) {
  return new Response(null, { status, headers: {
    "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type"
  }});
}

export function OPTIONS() { return reply(204); }

let minute = 0, requests = 0;
export async function POST(request: Request) {
  // Custom pixels run in a sandbox, so Origin can be the literal string "null".
  // This endpoint never reads private data or writes orders. Treat events as estimates.
  if (!origins.has(request.headers.get("origin") ?? "")) return reply(403);
  if (!/^text\/plain(?:;|$)/i.test(request.headers.get("content-type") || "")) return reply(415);
  const now = Date.now();
  if (now - minute >= 60000) { minute = now; requests = 0; }
  if (++requests > 1000) return reply(429);
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes) return reply(413);
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8",{fatal:true});
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return reply(413);
      }
      text += decoder.decode(part.value,{stream:true});
    }
    const event: unknown = JSON.parse(text + decoder.decode());
    if (!validCartEvent(event,now)) return reply(422);
    if (bytes > 512 && !event.items) return reply(413);
    try {
      return reply(writeCartEvent(event,now) ? 204 : 429);
    } catch {
      return reply(503);
    }
  } catch {
    return reply(400);
  }
}
