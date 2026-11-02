import { describe, expect, it, vi } from "vitest";
import { BoardService, type ServiceOptions } from "../service";
import { extractSchema } from "../schemas";
import { jobDatabase, memoryCache, finish, finishPost } from "./helpers";
import { MAX_RESPONSE_BYTES, toolResult } from "../response-budget";
const root="https://bbs.eddibb.cc/liveedge/1793600000";
const row=(body:string,title="test")=>`name<>sage<>2026/11/03 ID:abc<>${body}<>${title}`;
function service(fetcher: ServiceOptions["fetcher"], extra: Partial<ServiceOptions>={}) { const core = new BoardService({fetcher,archive:{} as D1Database,store:jobDatabase().store,cache:memoryCache().cache,waitUntil:()=>{},origin:"https://eddi.test",maxThreads:30,maxBytes:524288,cacheSeconds:60,...extra}); return { extract:(input:Parameters<BoardService["extract"]>[0])=>finish(core,input), getPost:(url:string,number:number)=>finishPost(core,{url,number}) }; }
function mock(data: Record<string,string|Response>) { return vi.fn(async (url: string|URL|Request) => {const key=String(url).match(/(\d+)\.dat/)?.[1]??"subject"; const value=data[key]; return value instanceof Response?value:new Response(value??"missing",{status:value?200:404});}) as unknown as ReturnType<typeof vi.fn> & typeof fetch; }
describe("bounded extraction",()=>{
  it("traverses all links before OR filtering, deduplicates cycles and ranks per thread",async()=>{
    const fetcher=mock({"1793600000":[row("https://bbs.eddibb.cc/liveedge/1793600001"),row("https://img.example/a.jpg"),row("&gt;&gt;1"),row("&gt;&gt;1 &gt;&gt;1")].join("\n"),"1793600001":[row(root),row("https://img.example/b.png")].join("\n")});
    const data=await service(fetcher).extract(extractSchema.parse({url:root,related:true,filters:["popular","images"],minReactions:2}));
    expect(data.posts.map(p=>[p.threadId,p.number])).toEqual([["1793600000",1],["1793600000",2],["1793600001",2]]); expect(data.threads).toHaveLength(2); expect(fetcher).toHaveBeenCalledTimes(2); expect(data.partial).toBe(false);
  });
  it("returns useful results and skipped URLs at the thread limit",async()=>{
    const fetcher=mock({"1793600000":row("https://bbs.eddibb.cc/liveedge/1793600001"),"1793600001":row("https://bbs.eddibb.cc/liveedge/1793600002")});
    const data=await service(fetcher,{maxThreads:2}).extract(extractSchema.parse({url:root,related:true,filters:[]}));
    expect(data.threads).toHaveLength(2); expect(data.partial).toBe(true); expect(data.skipped).toEqual([{url:"https://bbs.eddibb.cc/liveedge/1793600002",reason:"limit"}]);
  });
  it("marks a failed related thread partial and fails an unavailable root",async()=>{
    const fetcher=mock({"1793600000":row("https://bbs.eddibb.cc/liveedge/1793600001")});
    const data=await service(fetcher).extract(extractSchema.parse({url:root,related:true})); expect(data.skipped[0].reason).toBe("thread_unavailable"); expect(data.partial).toBe(true);
    await expect(service(mock({})).extract(extractSchema.parse({url:root}))).rejects.toMatchObject({status:404});
  });
  it("only follows same-thread DAT and kako redirects",async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:302,headers:{Location:"/liveedge/kako/1793/17936/1793600000.dat"}})).mockResolvedValueOnce(new Response(row("hello")));
    expect((await service(fetcher).extract(extractSchema.parse({url:root,filters:[]}))).posts[0].body).toBe("hello");
    for(const location of ["http://127.0.0.1/admin","https://bbs.eddibb.cc/liveedge/dat/1793600001.dat","https://evil.example/a"]){
      const bad=vi.fn().mockResolvedValue(new Response(null,{status:302,headers:{Location:location}})); await expect(service(bad).extract(extractSchema.parse({url:root}))).rejects.toMatchObject({code:"unsafe_redirect"}); expect(bad).toHaveBeenCalledTimes(1);
    }
  });
  it("does not return truncated posts when the byte budget is exhausted",async()=>{
    const fetcher=mock({"1793600000":row("https://bbs.eddibb.cc/liveedge/1793600001"),"1793600001":row("x".repeat(300))});
    const data=await service(fetcher,{maxBytes:200}).extract(extractSchema.parse({url:root,related:true,filters:[]})); expect(data.threads).toHaveLength(1); expect(data.skipped[0].reason).toBe("size_limit");
  });
  it("paginates a stable ranking and provides complete post details",async()=>{
    const cache=memoryCache().cache, store=jobDatabase().store;
    const fetcher=()=>mock({"1793600000":[row("first"),row("second"),row("&gt;&gt;1")].join("\n")});
    const first=await service(fetcher(),{cache,store}).extract(extractSchema.parse({url:root,filters:[],limit:1})); expect(first.posts[0].number).toBe(1);expect(first.nextOffset).toBe(1);
    const second=await service(fetcher(),{cache,store}).extract(extractSchema.parse({url:root,filters:[],limit:1,offset:1,snapshot:first.snapshot})); expect(second.posts[0].number).toBe(2);
    expect((await service(fetcher(),{cache,store}).getPost(root,1)).replyNumbers).toEqual([3]);
  });
  it("aborts a slow upstream request",async()=>{
    const fetcher=vi.fn((_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener("abort",()=>reject(new DOMException("aborted","AbortError")))));
    await expect(service(fetcher as typeof fetch,{timeoutMs:10}).extract(extractSchema.parse({url:root}))).rejects.toMatchObject({code:"timeout"});
  });
  it("keeps pagination frozen when the upstream ranking changes",async()=>{
    const before=[row("first"),row("second"),row("&gt;&gt;1")].join("\n");
    const after=[before,row("&gt;&gt;2"),row("&gt;&gt;2")].join("\n");
    const cache=memoryCache().cache, store=jobDatabase().store;
    const first=await service(mock({"1793600000":before}),{cache,store}).extract(extractSchema.parse({url:root,filters:[],limit:1}));
    const updated=service(mock({"1793600000":after}),{cache,store});
    const second=await updated.extract(extractSchema.parse({url:root,filters:[],limit:1,offset:1,snapshot:first.snapshot}));
    expect(second.posts[0].number).toBe(2);
    expect((await service(mock({"1793600000":after})).extract(extractSchema.parse({url:root,filters:[],limit:1}))).posts[0].number).toBe(2);
    await expect(updated.extract(extractSchema.parse({url:root,filters:[],offset:1}))).rejects.toMatchObject({code:"snapshot_required"});
  });
  it("rejects changed extraction conditions on a continuation",async()=>{
    const s=service(mock({"1793600000":[row("first"),row("second"),row("&gt;&gt;2")].join("\n")}));
    const first=await s.extract(extractSchema.parse({url:root,filters:[],limit:1}));
    await expect(s.extract(extractSchema.parse({url:root,filters:[],limit:1,offset:1,snapshot:first.snapshot,sort:"number"}))).rejects.toMatchObject({code:"snapshot_changed"});
  });
  it("caps the full MCP envelope and pages through a large result without losing posts",async()=>{
    const s=service(mock({"1793600000":Array.from({length:30},()=>row("x".repeat(12000))).join("\n")}));
    const numbers:number[]=[]; let offset=0; let snapshot:string|undefined;
    do {
      const data=await s.extract(extractSchema.parse({url:root,filters:[],limit:50,offset,snapshot}));
      const wire=JSON.stringify({jsonrpc:"2.0",id:"i".repeat(16000),result:toolResult(data)});
      expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
      expect(data.posts.length).toBeGreaterThan(0);
      numbers.push(...data.posts.map(p=>p.number));
      snapshot=data.snapshot;
      if(data.nextOffset===null) break;
      expect(data.nextOffset).toBeGreaterThan(offset); offset=data.nextOffset;
    } while(numbers.length<31);
    expect(numbers).toEqual(Array.from({length:30},(_,i)=>i+1));
  });
  it("rejects a single oversized post in both extraction and post details",async()=>{
    const links=Array.from({length:240},(_,i)=>`<a href="https://example.org/${i}/${"x".repeat(1350)}">x</a>`).join("");
    const s=service(mock({"1793600000":row(links)}));
    await expect(s.extract(extractSchema.parse({url:root,filters:[]}))).rejects.toMatchObject({code:"size_limit",status:413});
    await expect(s.getPost(root,1)).rejects.toMatchObject({code:"size_limit",status:413});
  });
});
