import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveRuntimePath } from "@/lib/storage";

// Private persistent directory, outside the release and public document root.
export const pilotDir = resolveRuntimePath(process.env.EXPRESSONE_PILOT_DIR || "storage/expressone-pilot-v1");
export function pilotKey() {
  return process.env.EXPRESSONE_TEST_API_KEY || fs.readFileSync(path.join(pilotDir,"test.key"),"utf8").trim();
}
