import { DurableObject } from "cloudflare:workers";
import { BoardError } from "@eddi/board";
import { ZodError } from "zod";
import { JobStore, JOB_TTL_SECONDS } from "./job-store";
import { BoardService, publicError } from "./service";
import { handleMcp } from "./mcp";
import { extractSchema, postSchema, searchSchema } from "./schemas";

// One object per extraction keeps results stable for pagination and post details.
export class ExtractionSession extends DurableObject<WebBindings> {
  async handle(request:Request,jobId:string):Promise<Response> {
    const url=new URL(request.url);
    const store=new JobStore(this.ctx.storage.sql,jobId);
    const service=new BoardService({
      fetcher:(input,init)=>fetch(input,init),archive:this.env.ARCHIVE,store,
      waitUntil:p=>this.ctx.waitUntil(p),origin:url.origin,
      maxThreads:Math.max(1,Math.min(30,this.env.MAX_THREADS)),maxBytes:Math.max(65536,Math.min(524288,this.env.MAX_BYTES)),
      cacheSeconds:this.env.CACHE_SECONDS,maxRequests:45,
      allowStart:async()=>{
        const allowed=(await this.env.START_LIMITER.limit({key:request.headers.get("CF-Connecting-IP")??"local"})).success;
        if(allowed)await this.ctx.storage.setAlarm(Date.now()+JOB_TTL_SECONDS*1000);
        return allowed;
      },
    });
    try {
      if(url.pathname==="/mcp")return await handleMcp(request,service);
      const input:unknown=await request.json();
      if(url.pathname==="/api/extract")return Response.json(await service.extract(extractSchema.parse(input)));
      if(url.pathname==="/api/post")return Response.json(await service.getPost(postSchema.parse(input)));
      if(url.pathname==="/api/search")return Response.json(await service.search(searchSchema.parse(input)));
      throw new BoardError("not_found","ページが見つかりません。",404);
    } catch(error) {
      const failure=error instanceof ZodError?new BoardError("invalid_input","入力値を確認してください。古いcursorは使わず、URLから再取得してください。"):publicError(error);
      return Response.json({error:{code:failure.code,message:failure.message}},{status:failure.status});
    }
  }
  async alarm():Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
