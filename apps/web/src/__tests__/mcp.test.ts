import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcp } from "../mcp";
import { BoardService } from "../service";
import { jobDatabase, memoryCache, finish } from "./helpers";
import { extractSchema } from "../schemas";
import { MAX_RESPONSE_BYTES } from "../response-budget";
describe("MCP official SDK client",()=>{
  it("initializes, lists tools, extracts with defaults and returns errors as tool errors",async()=>{
    const store=jobDatabase().store;
    const service=()=>new BoardService({fetcher:async()=>new Response("name<><>date ID:test<>hello<>title"),archive:{} as D1Database,store,cache:memoryCache().cache,waitUntil:()=>{},origin:"https://eddi.test",maxThreads:3,maxBytes:524288,cacheSeconds:60});
    const client=new Client({name:"test",version:"1"});
    const transport=new StreamableHTTPClientTransport(new URL("https://eddi.test/mcp"),{fetch:(async(input,init)=>handleMcp(new Request(input as string,init as RequestInit),service())) as typeof fetch});
    try {
      await client.connect(transport); const listed=await client.listTools(); expect(listed.tools.map(t=>t.name)).toEqual(["extract_thread","get_post","search_threads"]);
      let result=await client.callTool({name:"extract_thread",arguments:{url:"https://bbs.eddibb.cc/liveedge/1793600000",filters:[]}});
      expect(result.isError).not.toBe(true); expect(result.structuredContent).toMatchObject({status:"complete",totalMatches:1,partial:false});
      const post=await client.callTool({name:"get_post",arguments:{url:"https://bbs.eddibb.cc/liveedge/1793600000",number:1,snapshot:(result.structuredContent as Record<string,unknown>)?.snapshot}});
      expect(post.structuredContent).toMatchObject({status:"complete",number:1,body:"hello"});
      expect(listed.tools[0].inputSchema.properties).not.toHaveProperty("cursor");
      let standalone=await client.callTool({name:"get_post",arguments:{url:"https://bbs.eddibb.cc/liveedge/1793600000",number:1}});
      expect(standalone.structuredContent).toMatchObject({status:"complete",number:1,body:"hello"});
      const invalid=await client.callTool({name:"get_post",arguments:{url:"http://localhost/",number:1}}); expect(invalid.isError).toBe(true);
    } finally {await client.close();}
  });
  it("bounds the actual JSON-RPC response including an echoed long id",async()=>{
    const dat=Array.from({length:30},()=>`name<><>date<>${"&quot;".repeat(2500)}<>title`).join("\n");
    const service=new BoardService({fetcher:async()=>new Response(dat),archive:{} as D1Database,store:jobDatabase().store,cache:memoryCache().cache,waitUntil:()=>{},origin:"https://eddi.test",maxThreads:3,maxBytes:524288,cacheSeconds:60});
    const first=await finish(service,extractSchema.parse({url:"https://bbs.eddibb.cc/liveedge/1793600000",filters:[],limit:50}));
    const request=new Request("https://eddi.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:"i".repeat(15000),method:"tools/call",params:{name:"extract_thread",arguments:{url:"https://bbs.eddibb.cc/liveedge/1793600000",filters:[],limit:50,snapshot:first.snapshot}}})});
    const response=await handleMcp(request,service); expect(response.status).toBe(200);
    const bytes=await response.arrayBuffer(); expect(bytes.byteLength).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
    const result=JSON.parse(new TextDecoder().decode(bytes)).result;
    expect(result.isError).not.toBe(true); expect(result.structuredContent.posts.length).toBeGreaterThan(0); expect(result.structuredContent.posts.length).toBeLessThan(30);
    expect(result.structuredContent.nextOffset).toBe(result.structuredContent.posts.length);
  });
});
