import { BoardError } from "@eddi/board";

export const MAX_RESPONSE_BYTES = 300 * 1024;
// The MCP request is capped at 16 KiB, including the echoed JSON-RPC id.
const ENVELOPE_RESERVE = 16 * 1024 + 256;
const encoder = new TextEncoder();

export function toolResult(data: object) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> };
}

export function responseBytes(data: object): number {
  return encoder.encode(JSON.stringify(toolResult(data))).byteLength + ENVELOPE_RESERVE;
}

export function postResponseBytes(post: object): number {
  const json = JSON.stringify(post);
  // One copy is structured JSON; the other is escaped inside MCP text.
  return encoder.encode(json).byteLength + encoder.encode(JSON.stringify(json)).byteLength;
}

export function boundedResult<T extends object>(data: T): T {
  if (responseBytes(data) > MAX_RESPONSE_BYTES) {
    throw new BoardError("response_size_limit", "応答が大きすぎるため表示できません。条件を絞って再度お試しください。", 413);
  }
  return data;
}
