import { BAZZAR_RESPONSE_HEADERS, verifyWithdrawalToken } from "@/lib/bazzar-feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Bazzar deactivates omitted offers. An HTTP error would preserve the previous catalog.
const emptyCatalog = '<?xml version="1.0" encoding="utf-8"?>\n<products></products>\n';

export async function GET(request: Request) {
  const headers = BAZZAR_RESPONSE_HEADERS;
  try {
    if (!verifyWithdrawalToken(new URL(request.url).searchParams.get("token"))) {
      return new Response("Unauthorized", { status: 401, headers });
    }
  } catch {
    return new Response("Unavailable", { status: 503, headers });
  }
  return new Response(emptyCatalog, { headers: { ...headers, "content-type": "application/xml; charset=utf-8" } });
}
