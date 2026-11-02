import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach } from "vitest";
import { JobStore, type JobSql } from "../job-store";
import { BoardService } from "../service";
import type { ExtractInput, PostInput } from "../schemas";

export function memoryCache() {
  const entries = new Map<string, Response>();
  return { entries, cache: {
    match: async (request:Request) => entries.get(request.url)?.clone(),
    put: async (request:Request,response:Response) => { entries.set(request.url,response.clone()); },
  } as unknown as Cache };
}
export async function finish(service:BoardService,input:ExtractInput) {
  return service.extract(input);
}
export async function finishPost(service:BoardService,input:PostInput) {
  return service.getPost(input);
}

const openDatabases:DatabaseSync[]=[];
afterEach(()=>{for(const db of openDatabases.splice(0))db.close();});
export function jobDatabase() {
  const sqlite=new DatabaseSync(":memory:");openDatabases.push(sqlite);
  sqlite.exec(readFileSync(new URL("../../migrations-jobs/0001_jobs.sql",import.meta.url),"utf8"));
  function statement(sql:string,params:SQLInputValue[]=[]) {
    return {
      bind:(...values:SQLInputValue[])=>statement(sql,values),
      execute:()=>{const result=sqlite.prepare(sql).run(...params);return {success:true,meta:{changes:Number(result.changes)}};},
      run:async()=>statement(sql,params).execute(),
      first:async()=>sqlite.prepare(sql).get(...params)??null,
      all:async()=>({success:true,results:sqlite.prepare(sql).all(...params)}),
    };
  }
  const sql:JobSql={exec:(query,...bindings)=>sqlite.prepare(query).all(...bindings.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v))};
  return {sqlite,sql,store:new JobStore(sql),jobs:{prepare:statement,batch:async(statements:ReturnType<typeof statement>[])=>{
    sqlite.exec("BEGIN");
    try {const result=[];for(const statement of statements)result.push(statement.execute());sqlite.exec("COMMIT");return result;}
    catch(error){sqlite.exec("ROLLBACK");throw error;}
  }} as unknown as D1Database};
}
