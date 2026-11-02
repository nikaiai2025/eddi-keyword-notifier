import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSubjectTxt, saveTitles } from "@eddi/board";
import { runCrawl } from "../crawl";
import { postChannelMessage } from "../discord-api";
import type { Env } from "../env";
vi.mock("@eddi/board",async importOriginal=>({...await importOriginal<typeof import("@eddi/board")>(),fetchSubjectTxt:vi.fn(),saveTitles:vi.fn()}));
vi.mock("../discord-api",()=>({postChannelMessage:vi.fn()}));
afterEach(()=>vi.resetAllMocks());
function env(lastSeen: string|null) { const values=new Map<string,string>([["guild:abc",JSON.stringify({keywords:["test"],channelId:"123"})]]);if(lastSeen)values.set("lastSeen",lastSeen);return {STATE:{get:vi.fn(async(k:string)=>values.get(k)??null),put:vi.fn(async(k:string,v:string)=>{values.set(k,v);}),list:vi.fn(async()=>({keys:[{name:"guild:abc"}]}))},ARCHIVE:{},SOURCE_URL:"https://bbs.eddibb.cc/liveedge/subject.txt",DISCORD_BOT_TOKEN:"test-only"} as unknown as Env; }
describe("cron archival isolation",()=>{
  const entries=[{threadNumber:"1793600000",title:"test thread",resCount:5}];
  it("archives on the first crawl without notifying existing threads",async()=>{
    vi.mocked(fetchSubjectTxt).mockResolvedValue(entries);vi.mocked(saveTitles).mockResolvedValue(); const e=env(null);
    await runCrawl(e);expect(saveTitles).toHaveBeenCalledWith(e.ARCHIVE,entries);expect(e.STATE.put).toHaveBeenCalledWith("lastSeen","1793600000");expect(postChannelMessage).not.toHaveBeenCalled();expect(fetchSubjectTxt).toHaveBeenCalledTimes(1);
  });
  it("still notifies if D1 fails and does not send the same thread twice",async()=>{
    vi.mocked(fetchSubjectTxt).mockResolvedValue(entries);vi.mocked(saveTitles).mockRejectedValue(new Error("D1 test failure"));const e=env("1793599999");
    const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    try{await runCrawl(e);await runCrawl(e);expect(postChannelMessage).toHaveBeenCalledTimes(1);expect(saveTitles).toHaveBeenCalledTimes(2);}finally{log.mockRestore();}
  });
  it("archives all titles independently of keyword matches",async()=>{
    vi.mocked(fetchSubjectTxt).mockResolvedValue([...entries,{threadNumber:"1793600001",title:"other",resCount:1}]);vi.mocked(saveTitles).mockResolvedValue();await runCrawl(env("1793599999"));expect(vi.mocked(saveTitles).mock.calls[0][1]).toHaveLength(2);expect(postChannelMessage).toHaveBeenCalledTimes(1);
  });
});
