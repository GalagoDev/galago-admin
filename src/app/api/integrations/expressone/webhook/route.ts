import { resolveRuntimePath } from "@/lib/storage";
import { receiveExpressOne } from "@/lib/expressone-inbox";

export const runtime = "nodejs";

// A separate inbox, outside the public tree and Hostinger's rotating release directories.
export function POST(request: Request) {
  return receiveExpressOne(request, resolveRuntimePath("storage/expressone-inbox-v1"));
}
