import { BoardError, readBounded } from "@eddi/board";
import { pruneExpiredJobs } from "./job-store";
import { ZodError } from "zod";
import { publicError } from "./errors";
export { ExtractionSession } from "./extraction-session";

function secure(response: Response): Response {
  const result = new Response(response.body, response);
  result.headers.set("X-Content-Type-Options", "nosniff");
  result.headers.set("Referrer-Policy", "no-referrer");
  result.headers.set("Cache-Control", "no-store");
  return result;
}
async function body(request: Request) {
  if (!request.headers.get("Content-Type")?.includes("application/json")) throw new BoardError("content_type", "JSON形式で送信してください。",415);
  const bytes = await readBounded(new Response(request.body),16384);
  try { return {bytes,input:JSON.parse(new TextDecoder().decode(bytes)) as unknown}; } catch { throw new BoardError("invalid_json", "JSON形式を確認してください。"); }
}
function record(value:unknown):Record<string,unknown> {return value && typeof value==="object" && !Array.isArray(value)?value as Record<string,unknown>:{};}
export function sessionId(input:unknown,mcp:boolean):string {
  const fields=mcp?record(record(record(input).params).arguments):record(input);
  const snapshot=fields.snapshot;
  return typeof snapshot==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(snapshot)?snapshot:crypto.randomUUID();
}
export default {
  async scheduled(_controller:ScheduledController,env:WebBindings):Promise<void> {
    const deleted = await pruneExpiredJobs(env.JOBS);
    console.log(JSON.stringify({event:"job_cleanup",deleted}));
  },
  async fetch(request: Request, env: WebBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/mcp")) return env.ASSETS.fetch(request);
    try {
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) throw new BoardError("origin_not_allowed", "この送信元からは利用できません。",403);
      if (request.method === "OPTIONS") return secure(new Response(null,{status:204,headers:{"Allow":"GET, POST, OPTIONS"}}));
      const {success} = await env.REQUEST_LIMITER.limit({key:request.headers.get("CF-Connecting-IP") ?? "local"});
      if (!success) return secure(Response.json({error:{code:"rate_limit",message:"アクセスが集中しています。1分ほど待ってからお試しください。"}},{status:429,headers:{"Retry-After":"60"}}));
      if (request.method !== "POST") return secure(Response.json({error:{code:"method_not_allowed",message:"POSTを使用してください。"}},{status:405,headers:{Allow:"POST"}}));
      if(!["/mcp","/api/extract","/api/post","/api/search"].includes(url.pathname))throw new BoardError("not_found","ページが見つかりません。",404);
      const {bytes,input}=await body(request);
      const id=sessionId(input,url.pathname==="/mcp");
      return secure(await env.EXTRACTIONS.getByName(id).handle(new Request(request,{body:bytes}),id));
    } catch (error) {
      const failure = error instanceof ZodError ? new BoardError("invalid_input","入力値を確認してください。") : publicError(error);
      if (failure.status >= 500) console.error(JSON.stringify({ event:"request_failed",path:url.pathname,code:failure.code }));
      return secure(Response.json({error:{code:failure.code,message:failure.message}},{status:failure.status,headers:failure.status===429?{"Retry-After":"60"}:undefined}));
    }
  },
} satisfies ExportedHandler<WebBindings>;
