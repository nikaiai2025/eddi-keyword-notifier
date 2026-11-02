import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
vi.mock("../extraction-session",()=>({ExtractionSession:class {}}));
const forwarded=vi.fn(async()=>new Response("completed"));
const getByName=vi.fn(()=>({handle:forwarded}));
const ctx = {waitUntil:vi.fn()} as unknown as ExecutionContext;
const env = {EXTRACTIONS:{getByName},ARCHIVE:{},JOBS:{},START_LIMITER:{limit:vi.fn(async()=>({success:true}))},REQUEST_LIMITER:{limit:vi.fn(async()=>({success:true}))},ASSETS:{fetch:vi.fn(async()=>new Response("asset"))},MAX_THREADS:3,MAX_BYTES:524288,CACHE_SECONDS:60} as unknown as WebBindings;
afterEach(()=>vi.unstubAllGlobals());
function request(path:string,body:unknown,headers:Record<string,string>={}) {return new Request(`https://eddi.test${path}`,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)});}
describe("public API boundaries",()=>{
  it("rejects cross-origin browser requests before any upstream work",async()=>{
    const r=await worker.fetch(request("/api/extract",{url:"https://bbs.eddibb.cc/liveedge/1793600000"},{Origin:"https://other.test"}),env,ctx);expect(r.status).toBe(403);
  });
  it("bounds request bodies and rejects invalid JSON before object routing",async()=>{
    expect((await worker.fetch(request("/api/extract",{url:"x".repeat(17000)}),env,ctx)).status).toBe(413);
    expect((await worker.fetch(new Request("https://eddi.test/api/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:"{"}),env,ctx)).status).toBe(400);
  });
  it("returns retry guidance when rate limited",async()=>{
    const e={...env,REQUEST_LIMITER:{limit:async()=>({success:false})}} as WebBindings;
    const r=await worker.fetch(request("/api/search",{keyword:"test"}),e,ctx);expect(r.status).toBe(429);expect(r.headers.get("Retry-After")).toBe("60");
  });
  it("routes REST and MCP snapshots to the same object and streams the response",async()=>{
    const snapshot=crypto.randomUUID();
    const r=await worker.fetch(request("/api/extract",{url:"https://bbs.eddibb.cc/liveedge/1793600000",snapshot}),env,ctx);
    expect(r.status).toBe(200);expect(await r.text()).toBe("completed");expect(getByName).toHaveBeenLastCalledWith(snapshot);
    await worker.fetch(request("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_post",arguments:{url:"https://bbs.eddibb.cc/liveedge/1793600000",number:1,snapshot}}}),env,ctx);
    expect(getByName).toHaveBeenLastCalledWith(snapshot);
  });
});
