import { requireAuth } from "@/lib/auth";
import { pilotDir } from "@/lib/expressone-pilot-storage";
import { pilotLabel } from "@/lib/expressone-pilot";
import { getDb } from "@/lib/db";

export const dynamic="force-dynamic";
export async function GET(_:Request,ctx:{params:Promise<{id:string}>}) {
  if (!await requireAuth()) return new Response(null,{status:401});
  const {id}=await ctx.params;
  if (/^[0-9a-f-]{36}$/.test(id)) {
    const row=getDb().prepare("SELECT pdf FROM express_labels WHERE id=? AND created_at>=unixepoch()-30*86400").get(id) as {pdf:Buffer}|undefined;
    if (!row) return new Response(null,{status:404});
    return new Response(new Uint8Array(row.pdf),{headers:{"Content-Type":"application/pdf","Cache-Control":"private, no-store",
      "X-Content-Type-Options":"nosniff","Content-Disposition":`attachment; filename="Express-One-${id}.pdf"`}});
  }
  const pdf=pilotLabel(pilotDir,id);
  if(!pdf) return new Response(null,{status:404});
  return new Response(new Uint8Array(pdf),{headers:{"Content-Type":"application/pdf","Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Content-Disposition":`attachment; filename="TEST-Express-One-${id}.pdf"`}});
}
