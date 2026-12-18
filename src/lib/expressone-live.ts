import "server-only";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveRuntimePath } from "./storage";
import { pilotKey } from "./expressone-pilot-storage";

const liveDir = resolveRuntimePath("storage/expressone-live-v1");
const keyPath = path.join(liveDir,"live.key");
const senderSchema = z.object({
  senderID: z.number().int().positive(), Name: z.string(), CountryCode: z.string(),
  Zipcode: z.string(), City: z.string(), StreetAndNumber: z.string(),
});
const replySchema = z.object({
  status: z.union([z.string(),z.number()]), data: z.unknown(),
  overseasclientid: z.number().int().optional(), shipmentid: z.number().int().positive().optional(),
  labelsbase64: z.string().optional().nullable(), numberOfLabels: z.number().int().optional().nullable(),
  validations: z.array(z.object({code:z.number().optional()})).nullable().optional(),
});
export type CarrierReply = z.infer<typeof replySchema>;
export type ExpressClient = {
  sender: { id:number; name:string; city:string; zip:string; street:string };
  clientId: number;
  call: (endpoint:string, body?:unknown) => Promise<CarrierReply>;
};

export class ExpressValidation extends Error {}

export function hasLiveKey() {
  return Boolean(process.env.EXPRESSONE_LIVE_API_KEY?.trim() || fs.existsSync(keyPath));
}

function checkKey(key:string) {
  if (!/^[a-z0-9_-]{24,128}$/i.test(key) || key.toLowerCase() === pilotKey().trim().toLowerCase()) {
    throw new Error("Invalid production credential");
  }
}

export async function connectExpress(key: string, send:typeof fetch = fetch):Promise<ExpressClient> {
  checkKey(key);
  async function call(endpoint:string, body?:unknown) {
    const url = new URL(endpoint,"https://api.expressone.ba/");
    if (url.origin !== "https://api.expressone.ba") throw new Error("Invalid carrier endpoint");
    url.searchParams.set("apikey",key);
    const response = await send(url,{method:body===undefined?"GET":"POST",redirect:"error",cache:"no-store",
      headers:{Accept:"application/json","Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20_000)});
    const reply=replySchema.parse(await response.json());
    if ((reply.status===2 || reply.status==="ValidationFailed") && response.status<500) {
      throw new ExpressValidation(String(reply.validations?.[0]?.code || 0));
    }
    if (!response.ok || ![0,"OK"].includes(reply.status)) throw new Error("Unconfirmed carrier response");
    return reply;
  }
  const info=await call("apiuserinfo");
  const clientId=info.overseasclientid;
  if (!clientId || clientId<=0 || clientId===3101) throw new Error("Invalid or test account");
  const senders=(await call("senders")).data;
  if (!Array.isArray(senders)) throw new Error("Sender list unavailable");
  const matches=senders.map(item=>senderSchema.safeParse(item)).flatMap(result=>result.success?[result.data]:[])
    .filter(s=>/\bgalago\b/i.test(s.Name) && s.CountryCode==="BA" && /^\d{5}$/.test(s.Zipcode) &&
      s.City.trim() && s.StreetAndNumber.trim() && (!process.env.EXPRESSONE_SENDER_ID || s.senderID===Number(process.env.EXPRESSONE_SENDER_ID)));
  if (matches.length!==1) throw new Error("Unconfirmed Galago sender");
  const s=matches[0];
  return { clientId, sender:{id:s.senderID,name:s.Name,city:s.City,zip:s.Zipcode,street:s.StreetAndNumber}, call };
}

export async function liveClient() {
  const key=process.env.EXPRESSONE_LIVE_API_KEY?.trim() || fs.readFileSync(keyPath,"utf8").trim();
  return connectExpress(key);
}

// One-time installation only. Never return a credential, carrier URL or raw response to the browser.
export async function installLiveKey(key:string) {
  if (hasLiveKey()) throw new Error("Already configured");
  await connectExpress(key);
  fs.mkdirSync(liveDir,{mode:0o700,recursive:true});
  fs.writeFileSync(keyPath,key,{flag:"wx",mode:0o600});
}
