import { describe, it, expect } from "vitest";
import { extractUrls, matchesPost, normalizeThreadUrl, parseDat, readBounded } from "../thread";
const ref = normalizeThreadUrl("https://bbs.eddibb.cc/liveedge/1793600000");
const row = (body: string, title = "") => `名前<>sage<>2026/11/03 ID:test<>${body}<>${title}`;

describe("thread URLs", () => {
  it.each(["https://bbs.eddibb.cc/liveedge/1793600000", "http://bbs.eddibb.cc/test/read.cgi/liveedge/1793600000/l50", "https://www.kyodemo.net/sdemo/r/e_e_liveedge/1793600000/n1-50", "https://bbs.eddibb.cc/liveedge/dat/1793600000.dat"])("normalizes %s", url => expect(normalizeThreadUrl(url)).toEqual(ref));
  it.each(["http://localhost/1793600000", "https://bbs.eddibb.cc.evil.com/liveedge/1793600000", "file:///liveedge/1793600000", "https://user@bbs.eddibb.cc/liveedge/1793600000", "https://bbs.eddibb.cc:8443/liveedge/1793600000", "https://bbs.eddibb.cc/other/1793600000", "https://www.kyodemo.net/sdemo/b/e_e_liveedge/?k=test"])("rejects %s", url => expect(() => normalizeThreadUrl(url)).toThrow());
});
describe("DAT parsing and selection", () => {
  it("preserves balanced URL parentheses while removing surrounding punctuation", () => {
    const url="https://en.wikipedia.org/wiki/Function_(mathematics)";
    expect(extractUrls(`(${url})。`)).toEqual([url]);
    expect(extractUrls("https://example.org/a_(b_(c))!")).toEqual(["https://example.org/a_(b_(c))"]);
    const post=parseDat(row(`<a href="${url}">article</a> <a href="https://example.org/a)!">exact href</a> <a href="javascript:alert(1)">unsafe</a>`),ref,200).posts[0];
    expect(post.otherUrls).toEqual([url,"https://example.org/a)!"]);
  });
  it("decodes characters, preserves physical numbers, and counts distinct source posts", () => {
    const data = parseDat([row("こんにちは<br>&#x1f600; &lt;script&gt;", "テスト&amp;画像"), "broken", row("&gt;&gt;1 &gt;&gt;1 &gt;&gt;1-3"), row("&gt;&gt;1")].join("\n"),ref,100);
    expect(data.title).toBe("テスト&画像"); expect(data.posts[0].body).toBe("こんにちは\n😀 <script>");
    expect(data.posts[1].unavailable).toBe(true); expect(data.posts[2].number).toBe(3);
    expect(data.posts[0].reactionCount).toBe(2); expect(data.posts[0].replyNumbers).toEqual([3,4]);
    expect(data.posts[2].references).toEqual([1,2]); expect(data.warnings).toHaveLength(1);
  });
  it("classifies links without fetching them and finds threads before filtering", () => {
    const data = parseDat([row('ttp://example.com/a.JPG?x=1 https://pbs.twimg.com/media/a?format=png <a href="https://example.org/article">article</a> https://bbs.eddibb.cc/test/read.cgi/liveedge/1793600001/'),row("&gt;&gt;1"),row("plain")].join("\n"),ref,100);
    expect(data.posts[0].imageUrls).toHaveLength(2); expect(data.posts[0].otherUrls).toHaveLength(2); expect(data.relatedUrls).toEqual(["https://bbs.eddibb.cc/liveedge/1793600001"]);
    expect(data.posts.filter(p => matchesPost(p,["popular","images"],3)).map(p=>p.number)).toEqual([1]);
    expect(data.posts.filter(p => matchesPost(p,[],3))).toHaveLength(3);
  });
  it("bounds malformed or excessive data", async () => {
    expect(()=>parseDat("<html>oops</html>",ref,15)).toThrow();
    expect(()=>parseDat(row("x".repeat(32769)),ref,40000)).toThrow();
    await expect(readBounded(new Response("123456"),5)).rejects.toThrow();
  });
});
