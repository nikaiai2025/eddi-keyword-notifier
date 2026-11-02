import { BoardError } from "@eddi/board";

export function publicError(error: unknown): BoardError {
  if (error instanceof BoardError) return error;
  if (error instanceof Error && /abort|timeout/i.test(error.name + error.message)) return new BoardError("timeout", "取得が時間内に終わりませんでした。", 504);
  console.error(JSON.stringify({event:"upstream_failure",message:error instanceof Error ? error.message : "unknown error"}));
  return new BoardError("upstream_error", "データを取得できませんでした。最初からやり直してください。", 502);
}
