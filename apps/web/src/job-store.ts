import { Buffer } from "node:buffer";
import { BoardError } from "@eddi/board";

export const JOB_TTL_SECONDS = 600;
type Artifact = {payload:string; encoding:string; expires_at:number};
export interface JobSql {
  exec(query:string,...bindings:(string|number|ArrayBuffer|null)[]):Iterable<Record<string,unknown>>;
}
export function expired(): BoardError {
  return new BoardError("session_expired", "取得結果の有効期限が切れました。最初から読み込み直してください。",409);
}
function storageFailure(error:unknown):BoardError {
  console.error(JSON.stringify({event:"job_storage_failed",name:error instanceof Error?error.name:"unknown"}));
  return new BoardError("storage_unavailable","取得結果を保存・取得できませんでした。少し待ってから最初からやり直してください。",503);
}

// One store per extraction object. Only the completed manifest is published as a snapshot.
// SQLite writes are covered by Durable Objects' output gates before returning the response.
export class JobStore {
  private initialized=false;
  constructor(private sql:JobSql,private snapshot?:string) {}
  private initialize(create:boolean):boolean {
    if(this.initialized)return true;
    if(create)this.execute("CREATE TABLE IF NOT EXISTS job_artifacts (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, encoding TEXT NOT NULL, payload TEXT NOT NULL)");
    else if(![...this.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='job_artifacts'")].length)return false;
    this.initialized=true;
    return true;
  }
  private execute(query:string,...bindings:(string|number)[]) {
    try {
      return this.sql.exec(query,...bindings);
    } catch(error) {throw storageFailure(error);}
  }
  stage(data:string|Uint32Array,expiresAt:number,id=crypto.randomUUID() as string):string {
    if(expiresAt<=Date.now())throw expired();
    const encoding=typeof data==="string"?"text":"base64";
    const payload=typeof data==="string"?data:Buffer.from(data.buffer,data.byteOffset,data.byteLength).toString("base64");
    if(Buffer.byteLength(payload)>1500000)throw new BoardError("size_limit","取得結果の保存サイズが上限を超えました。",413);
    this.initialize(true);
    this.execute("INSERT INTO job_artifacts (token, expires_at, encoding, payload) VALUES (?, ?, ?, ?)",id,expiresAt,encoding,payload);
    return id;
  }
  stageJson(data:object,expiresAt:number) {return this.stage(JSON.stringify(data),expiresAt);}
  async commit(data:object,expiresAt:number):Promise<string> {
    return this.stage(JSON.stringify(data),expiresAt,this.snapshot);
  }
  private artifact(id:string):Artifact {
    const row=this.initialize(false)?[...this.execute("SELECT payload, encoding, expires_at FROM job_artifacts WHERE token = ?",id)][0] as Artifact|undefined:undefined;
    if(!row)throw new BoardError("session_missing","取得結果が見つかりません。最初から読み込み直してください。",409);
    if(row.expires_at<=Date.now())throw expired();
    return row;
  }
  async bytes(id:string):Promise<Uint8Array> {
    const row=this.artifact(id);
    return Uint8Array.from(Buffer.from(row.payload,row.encoding==="base64"?"base64":"utf8"));
  }
  async text(id:string):Promise<string> {
    const row=this.artifact(id);
    return row.encoding==="text"?row.payload:Buffer.from(row.payload,"base64").toString("utf8");
  }
  async read<T>(id:string):Promise<T> {return JSON.parse(await this.text(id)) as T;}
}

// Drain artifacts written by the previous deployment; new jobs use object-local SQLite.
export async function pruneExpiredJobs(db:D1Database,now=Date.now()):Promise<number> {
  const result=await db.prepare("DELETE FROM job_artifacts WHERE token IN (SELECT token FROM job_artifacts WHERE expires_at <= ? ORDER BY expires_at LIMIT 10000)").bind(now).run();
  return result.meta.changes;
}
