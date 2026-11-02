import { describe, expect, it, vi } from "vitest";
import { BoardService, type ServiceOptions } from "../service";
import { extractSchema } from "../schemas";
import { jobDatabase, memoryCache, finish, finishPost } from "./helpers";
const root="https://bbs.eddibb.cc/liveedge/1793600000";
const row=(body:string)=>`name<>sage<>date ID:abc<>${body}<>title`;
function setup(dat:Record<string,string>,extra:Partial<ServiceOptions>={}) {
  const memory=memoryCache();const storage=jobDatabase();
  const fetcher=vi.fn(async(url:RequestInfo|URL)=>new Response(dat[String(url).match(/(\d+)\.dat/)?.[1]??""],{status:dat[String(url).match(/(\d+)\.dat/)?.[1]??""]?200:404}));
  const options:ServiceOptions={fetcher,archive:{} as D1Database,store:storage.store,cache:memory.cache,waitUntil:()=>{},origin:"https://eddi.test",maxThreads:30,maxBytes:524288,cacheSeconds:60,...extra};
  return {...memory,...storage,fetcher,options,service:new BoardService(options)};
}
describe("single-call extraction",()=>{
  it("fetches 30 distinct threads, traverses before filtering and ranks the last thread first",async()=>{
    const dat:Record<string,string>={};
    for(let i=0;i<31;i++) dat[String(1793600000+i)]=[row(`${root} https://bbs.eddibb.cc/liveedge/${1793600001+i}`),...(i===29?[row("&gt;&gt;1"),row("&gt;&gt;1")]:[])].join("\n");
    const s=setup(dat);const result=await finish(s.service,extractSchema.parse({url:root,related:true,filters:["popular"],minReactions:2}));
    expect(result.threads).toHaveLength(30);expect(s.fetcher).toHaveBeenCalledTimes(30);
    expect(result.posts.map(p=>[p.threadId,p.number,p.reactionCount])).toEqual([["1793600029",1,2]]);
    expect(result.skipped).toEqual([{url:"https://bbs.eddibb.cc/liveedge/1793600030",reason:"limit"}]);
    expect(result.limits.maxBytes).toBe(30*524288);
  });
  it("indexes the full 75,000-post capacity without losing the last page",async()=>{
    const dat:Record<string,string>={};
    for(let i=0;i<30;i++) dat[String(1793600000+i)]=[row(i<29?`https://bbs.eddibb.cc/liveedge/${1793600001+i}`:"last"),...Array.from({length:2499},()=>row("x"))].join("\n");
    const s=setup(dat),input=extractSchema.parse({url:root,related:true,filters:[]});
    const result=await finish(s.service,input);
    expect(result.totalMatches).toBe(75000);expect(result.partial).toBe(false);
    const last=await finish(s.service,{...input,snapshot:result.snapshot,offset:74990});
    expect(last.posts.map(p=>[p.threadId,p.number])).toEqual(Array.from({length:10},(_,i)=>["1793600029",2491+i]));
    expect(last.nextOffset).toBeNull();
  },20000);
  it("returns one complete result and counts references beyond 100 posts",async()=>{
    const s=setup({"1793600000":Array.from({length:1000},(_,i)=>row(i?"&gt;&gt;1":"first")).join("\n")});
    const input=extractSchema.parse({url:root,filters:[],limit:30});
    const result=await s.service.extract(input);
    expect(result.status).toBe("complete");expect(result).not.toHaveProperty("cursor");
    expect(result.posts[0].reactionCount).toBe(999);expect(result.posts).toHaveLength(30);
    expect(result.totalMatches).toBe(1000);
    const otherEdge=new BoardService({...s.options,cache:memoryCache().cache,origin:"https://another-edge.test"});
    const next=await otherEdge.extract({...input,snapshot:result.snapshot,offset:30});
    expect(next.posts[0].number).toBe(31);expect(s.fetcher).toHaveBeenCalledTimes(1);
    const detail=await otherEdge.getPost({url:root,number:1,snapshot:result.snapshot});
    expect(detail.replyNumbers).toHaveLength(999);
  });
  it("returns all small matching results in one response by default",async()=>{
    const s=setup({"1793600000":Array.from({length:120},()=>row("hello")).join("\n")});
    const result=await s.service.extract(extractSchema.parse({url:root,filters:[]}));
    expect(result.posts).toHaveLength(120);expect(result.nextOffset).toBeNull();
    const detail=await s.service.getPost({url:root,number:120});
    expect(detail).toMatchObject({status:"complete",number:120,body:"hello"});
  });
  it("keeps concurrent extractions and their snapshots independent",async()=>{
    const s=setup({"1793600000":row("hello")}),input=extractSchema.parse({url:root,filters:[]});
    const [a,b]=await Promise.all([s.service.extract(input),s.service.extract(input)]);
    expect(a.snapshot).not.toBe(b.snapshot);expect(a.posts).toEqual(b.posts);
    const page=await s.service.extract({...input,snapshot:a.snapshot});expect(page.posts).toEqual(a.posts);
  });
  it("fails clearly on missing data or expiry and permits a fresh restart",async()=>{
    const s=setup({"1793600000":row("hello")}),input=extractSchema.parse({url:root,filters:[]});
    const first=await s.service.extract(input);
    s.sqlite.exec("DELETE FROM job_artifacts");
    await expect(s.service.extract({...input,snapshot:first.snapshot})).rejects.toMatchObject({code:"session_missing"});
    const fresh=await s.service.extract(input);expect(fresh.posts[0].body).toBe("hello");
    const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+601000);
    try {await expect(s.service.extract({...input,snapshot:fresh.snapshot})).rejects.toMatchObject({code:"session_expired"});}finally{clock.mockRestore();}
  });
  it("charges the start limiter once and rejects changed snapshot conditions",async()=>{
    const allowStart=vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const s=setup({"1793600000":row("hello")},{allowStart}),input=extractSchema.parse({url:root,filters:[]});
    const result=await s.service.extract(input);
    await expect(s.service.extract({...input,snapshot:result.snapshot,related:true})).rejects.toMatchObject({code:"snapshot_changed"});
    expect((await s.service.extract({...input,snapshot:result.snapshot})).status).toBe("complete");
    expect(allowStart).toHaveBeenCalledTimes(1);
    await expect(s.service.extract(input)).rejects.toMatchObject({code:"rate_limit"});
  });
  it("bounds pathological rows and propagates storage failures",async()=>{
    const s=setup({"1793600000":row("x".repeat(17000))});
    await expect(s.service.extract(extractSchema.parse({url:root}))).rejects.toMatchObject({code:"size_limit"});
    const broken=setup({"1793600000":row("hello")});
    vi.spyOn(broken.sql,"exec").mockImplementation(()=>{throw new Error("offline");});
    await expect(broken.service.extract(extractSchema.parse({url:root}))).rejects.toMatchObject({code:"storage_unavailable"});
  });
  it("reports the external request budget without exceeding it",async()=>{
    const s=setup({"1793600000":row("https://bbs.eddibb.cc/liveedge/1793600001")},{maxRequests:1});
    const result=await s.service.extract(extractSchema.parse({url:root,related:true,filters:[]}));
    expect(result.partial).toBe(true);expect(result.skipped[0].reason).toBe("request_limit");
    expect(s.fetcher).toHaveBeenCalledTimes(1);
  });
});
