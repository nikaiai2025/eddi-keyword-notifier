import { z } from "zod";

export const extractSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  filters: z.array(z.enum(["popular", "images", "links"])).max(3).default(["popular"]),
  minReactions: z.number().int().min(1).max(2500).default(3),
  related: z.boolean().default(false),
  sort: z.enum(["reactions", "number"]).default("reactions"),
  offset: z.number().int().min(0).max(75000).default(0),
  snapshot: z.string().uuid().optional().describe("完了後のページ送りでは返されたsnapshotを渡す。取得開始から10分で失効する"),
  limit: z.number().int().min(1).max(75000).default(75000).describe("希望件数。指定しなければ応答サイズ上限までまとめて返す。残りがある場合だけnextOffsetで続く"),
}).strict();
export const postSchema = z.object({
  url: z.string().trim().min(1).max(2048), number: z.number().int().min(1).max(2500),
  snapshot: z.string().uuid().optional().describe("extract_threadで取得済みのsnapshotがあれば、その時点のレスを読む"),
}).strict();
export const searchSchema = z.object({
  keyword: z.string().trim().min(1).max(60),
  scope: z.enum(["current", "archive"]).default("current"),
  before: z.number().int().positive().max(999999999999).optional(),
}).strict();
export type ExtractInput = z.infer<typeof extractSchema>;
export type PostInput = z.infer<typeof postSchema>;
export type SearchInput = z.infer<typeof searchSchema>;
