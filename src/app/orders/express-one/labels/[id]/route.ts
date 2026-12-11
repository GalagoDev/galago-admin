import { requireAuth } from "@/lib/auth";
import { pilotDir } from "@/lib/expressone-pilot-storage";
import { pilotLabel } from "@/lib/expressone-pilot";

export const dynamic="force-dynamic";
export async function GET(_:Request,ctx:{params:Promise<{id:string}>}) {
  if (!await requireAuth()) return new Response(null,{status:401});
  const {id}=await ctx.params;
  const pdf=pilotLabel(pilotDir,id);
  if(!pdf) return new Response(null,{status:404});
  return new Response(new Uint8Array(pdf),{headers:{"Content-Type":"application/pdf","Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Content-Disposition":`attachment; filename="TEST-Express-One-${id}.pdf"`}});
}
