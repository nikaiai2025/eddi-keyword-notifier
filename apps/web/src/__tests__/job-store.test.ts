import { describe, expect, it, vi } from "vitest";
import { JobStore, pruneExpiredJobs } from "../job-store";
import { jobDatabase } from "./helpers";

describe("object-local SQLite artifacts",()=>{
  it("preserves Japanese text, JSON and an aligned binary rank index across store instances",async()=>{
    const {sql}=jobDatabase(), writer=new JobStore(sql), reader=new JobStore(sql), expiry=Date.now()+600000;
    const text=writer.stage("日本語の本文 😀",expiry);
    await writer.commit({text},expiry);
    expect(await reader.text(text)).toBe("日本語の本文 😀");
    const json=await writer.commit({replies:[1,101,1000]},expiry);
    expect(await reader.read(json)).toEqual({replies:[1,101,1000]});
    const original=new Uint32Array([123,327680001,74990,0xffffffff]);
    const binary=writer.stage(original.subarray(1),expiry);
    await writer.commit({binary},expiry);
    expect([...new Uint32Array((await reader.bytes(binary)).buffer)]).toEqual([...original.subarray(1)]);
  });
  it("rejects expired artifacts and cleanup deletes only expired rows",async()=>{
    const {jobs,sqlite,sql}=jobDatabase(), store=new JobStore(sql), now=Date.now();
    const expired=await store.commit({old:true},now+1000);
    const active=await store.commit({active:true},now+600000);
    const clock=vi.spyOn(Date,"now").mockReturnValue(now+1000);
    try {
      await expect(store.read(expired)).rejects.toMatchObject({code:"session_expired"});
      expect(await pruneExpiredJobs(jobs)).toBe(1);
      expect(await store.read(active)).toEqual({active:true});
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM job_artifacts").get()?.n).toBe(1);
      expect(await pruneExpiredJobs(jobs)).toBe(0);
    } finally {clock.mockRestore();}
  });
  it("does not replace a published manifest when a later write fails",async()=>{
    const {sql}=jobDatabase(),store=new JobStore(sql),expiry=Date.now()+600000;
    const existing=await store.commit({old:true},expiry);
    const artifact=store.stage("body",expiry);
    const uuid=vi.spyOn(crypto,"randomUUID").mockReturnValue(existing as ReturnType<typeof crypto.randomUUID>);
    try {await expect(store.commit({artifact},expiry)).rejects.toMatchObject({code:"storage_unavailable"});}
    finally {uuid.mockRestore();}
    expect(await new JobStore(sql).read(existing)).toEqual({old:true});
  });
  it("distinguishes missing state and database failures from expiry",async()=>{
    const {sql}=jobDatabase();
    await expect(new JobStore(sql).read(crypto.randomUUID())).rejects.toMatchObject({code:"session_missing"});
    vi.spyOn(sql,"exec").mockImplementation(()=>{throw new Error("storage temporarily unavailable");});
    await expect(new JobStore(sql).read(crypto.randomUUID())).rejects.toMatchObject({code:"storage_unavailable",status:503});
  });
});
