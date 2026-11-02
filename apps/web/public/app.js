const $ = id => document.getElementById(id);
let active = null;
let busy = false;
const initialCopy = { title: $("initial").querySelector("h3").textContent, description: $("initial").querySelector("p").textContent };
const date = value => new Date(value).toLocaleString("ja-JP", {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
function el(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function link(text, href, className) { const a = el("a", text, className); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; }
function switchTab(name) {
  for (const tab of ["url", "search"]) { const selected = tab === name; $(`${tab}-tab`).setAttribute("aria-selected", String(selected)); $(`${tab}-tab`).tabIndex = selected ? 0 : -1; $(`${tab}-panel`).hidden = !selected; }
  if (!active && !busy) {
    $("result-label").textContent = name === "url" ? "抽出結果" : "検索結果";
    $("initial").querySelector("h3").textContent = name === "url" ? initialCopy.title : "気になる話題から。";
    $("initial").querySelector("p").textContent = name === "url" ? initialCopy.description : "キーワードを入力すると、ここにスレッドを表示します。タイトルを選ぶと、レスを読めます。";
  }
}
for (const tab of ["url", "search"]) {
  $(`${tab}-tab`).addEventListener("click", () => switchTab(tab));
  $(`${tab}-tab`).addEventListener("keydown", event => { if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) { event.preventDefault(); const next = event.key === "Home" ? "url" : event.key === "End" ? "search" : tab === "url" ? "search" : "url"; switchTab(next); $(`${next}-tab`).focus(); } });
}
async function api(path, data) {
  const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 65000);
  try {
    const response = await fetch(`/api/${path}`, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),signal:controller.signal});
    let result;
    try { result = await response.json(); } catch { throw new Error("サーバーから応答を受け取れませんでした。時間をおいて再度お試しください。"); }
    if (!response.ok) { const error = new Error(result.error?.message ?? "取得できませんでした。"); error.code = result.error?.code; throw error; }
    return result;
  } catch (error) { if (error.name === "AbortError") throw new Error("取得に時間がかかっています。再度お試しください。"); throw error; }
  finally { clearTimeout(timeout); }
}
function loading(value, text = "") {
  busy = value; document.querySelector(".reading").setAttribute("aria-busy",String(value));
  $("status").textContent = text;
  for (const id of ["extract-submit","search-submit","more","related"]) $(id).disabled = value;
}
function reset() { active = null; $("error").hidden = true; $("results").replaceChildren(); $("initial").hidden = true; $("result-summary").replaceChildren(); $("result-summary").hidden = true; $("more").hidden = true; $("result-count").textContent = ""; }
function showError(error, retry) {
  $("error").replaceChildren(el("span",error.message)); $("error").hidden = false;
  if (retry) { const button = el("button","もう一度試す","quiet"); button.type = "button"; button.addEventListener("click",() => { if (!busy) retry(); }); $("error").append(button); }
}
function focusResults() {
  if (window.innerWidth > 850) return;
  const reading = document.querySelector(".reading");
  reading.focus({preventScroll:true});
  reading.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",block:"start"});
}
function safeThumbnail(url) {
  try { const u = new URL(url); return u.protocol === "https:" && !u.hostname.includes(":") && !/^\d+(\.\d+){3}$/.test(u.hostname) && u.hostname.includes(".") && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(u.hostname); } catch { return false; }
}
function renderPost(post, multiple = false, snapshot) {
  const article = el("article",undefined,"post");
  const header = el("div",undefined,"post-header");
  header.append(link(`>>${post.number}`, post.url,"post-number"),el("span",post.name,"post-name"),el("span",`${post.reactionCount} 件の反応`,"reaction")); article.append(header);
  if (multiple) article.append(el("p",post.threadTitle,"post-thread"));
  article.append(el("p",post.body,"post-body"));
  if (post.imageUrls.length) {
    const images = el("div",undefined,"thumbnails");
    for (const [index,url] of post.imageUrls.entries()) {
      if (index >= 12 || !safeThumbnail(url)) continue;
      const a = link(undefined,url,"thumbnail"); const img = document.createElement("img");
      img.alt = `レス ${post.number} の画像 ${index + 1}`; img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
      img.addEventListener("error",() => { a.classList.add("broken"); a.textContent = "画像を読み込めませんでした ↗"; }); img.src = url; a.append(img); images.append(a);
    }
    article.append(images);
  }
  const urls = [...post.imageUrls,...post.otherUrls];
  if (urls.length) { const links = el("div",undefined,"post-links"); for (const [index,url] of urls.entries()) { const u = new URL(url); links.append(link(`${post.imageUrls.includes(url) ? "画像" : "リンク"} ${index+1} · ${u.hostname} ↗`,url)); } article.append(links); }
  const footer = el("div",undefined,"post-footer"); footer.append(el("span",post.date),el("span",post.id ? `ID:${post.id}` : ""),link("元のレス ↗",post.url)); article.append(footer);
  if (post.references.length || post.replyNumbers.length) {
    const details = el("details",undefined,"post-footer"); const summary = el("summary",`参照先 ${post.references.length} 件・返信元 ${post.replyNumbers.length} 件`); details.append(summary);
    const preview = el("div");
    for (const [label,numbers] of [["参照先",post.references],["返信元",post.replyNumbers]]) {
      if (!numbers.length) continue;
      const row = el("div",undefined,"post-footer"); row.append(el("span",label));
      for (const number of numbers) {
        const button = el("button",`>>${number}`,"quiet"); button.type = "button";
        button.addEventListener("click",async () => { button.disabled = true; preview.className = "reference-content"; preview.textContent = "読み込み中…";
          try { const data = await api("post",{url:post.threadUrl,number,snapshot}); preview.replaceChildren(el("p",`>>${data.number} ${data.name} · ${data.reactionCount}件の反応`),el("p",data.body),link("元のレス ↗",data.url)); } catch(error) { preview.textContent = error.message; } finally { button.disabled = false; }
        }); row.append(button);
      } details.append(row);
    } details.append(preview); article.append(details);
  }
  return article;
}
function threadSummary(data) {
  const summary = $("result-summary"); summary.hidden = false;
  const title = el("h3"); title.append(link(data.threads[0]?.title ?? "取得結果",data.threads[0]?.url ?? "#")); summary.append(title);
  const total = data.threads.reduce((count,thread) => count + thread.postCount,0);
  summary.append(el("div",`${data.threads.length}スレッド・${total.toLocaleString()}レスから抽出 ／ ${data.threads[0] ? date(data.threads[0].fetchedAt) : ""} 取得`,"meta"));
  if (data.threads.length > 1) { const sources = el("details",undefined,"meta"); sources.append(el("summary",`関連 ${data.threads.length - 1}スレッド`)); data.threads.slice(1).forEach(thread => { sources.append(link(thread.title,thread.url),document.createTextNode("　")); }); summary.append(sources); }
  if (data.partial) {
    const notice = el("div",undefined,"notice"); notice.append(el("p","一部のデータを取得できませんでした。表示は取得できた範囲の結果です。"));
    const reasons = { limit:"取得上限",size_limit:"サイズ上限",request_limit:"取得回数の上限",timeout:"時間切れ",thread_unavailable:"取得先にアクセスできません",unsafe_redirect:"対応外の転送先",invalid_dat:"本文の解析失敗" };
    if (data.skipped.length) { const d = el("details"); d.append(el("summary",`未取得 ${data.skipped.length}スレッド`)); const list = el("ul"); for (const item of data.skipped) { const li = el("li"); li.append(link(item.url,item.url),el("span",`：${reasons[item.reason] ?? "取得失敗"}`)); list.append(li); } d.append(list); notice.append(d); }
    for (const thread of data.threads) for (const warning of thread.warnings) notice.append(el("p",warning));
    if (data.discoveredTruncated) notice.append(el("p","関連リンクが多いため、一部の候補を省略しました。")); summary.append(notice);
  }
}
async function extract(input, append = false, moveFocus = true) {
  if (busy) return;
  const keepRelatedFocus = !moveFocus && document.activeElement === $("related");
  if (!append) reset(); else $("error").hidden = true;
  $("result-label").textContent = "抽出結果"; loading(true, input.related ? "スレッドと関連リンクを読み込んでいます…" : "スレッドを読み込んでいます…");
  if (!append && moveFocus) focusResults();
  try {
    const data = await api("extract",input);
    if (!append) threadSummary(data);
    if (!append && !data.posts.length) $("results").append(el("p","条件に合うレスがありません。条件や反応数の下限を変えてお試しください。","no-results"));
    for (const post of data.posts) $("results").append(renderPost(post,data.threads.length > 1,data.snapshot));
    const count = $("results").querySelectorAll(".post").length;
    $("result-count").textContent = `${count.toLocaleString()} / ${data.totalMatches.toLocaleString()} 件を表示`;
    active = {kind:"extract",input:{...input,snapshot:data.snapshot},next:data.nextOffset}; $("more").hidden = data.nextOffset === null; $("more").textContent = "続きを表示 ↓";
    loading(false,`${count}件を表示しました。`);
    if (!append && moveFocus) focusResults();
  } catch (error) {
    loading(false);
    active = null; $("more").hidden = true;
    showError(error,() => extract({...input,offset:0,snapshot:undefined}));
    if (!append && moveFocus) focusResults();
  } finally {
    if (keepRelatedFocus && document.activeElement === document.body) $("related").focus({preventScroll:true});
  }
}
async function search(input, append = false) {
  if (busy) return;
  if (!append) reset(); else $("error").hidden = true;
  $("result-label").textContent = "検索結果"; loading(true,"タイトルを探しています…");
  try {
    const data = await api("search",input);
    if (!append) {
      $("result-summary").hidden = false; $("result-summary").append(el("h3",`「${input.keyword}」を含むスレッド`));
      let text = input.scope === "current" ? "現在の一覧を検索・新しいスレッド順" : data.archive?.collection_started_at ? `${date(data.archive.collection_started_at*1000)}から収集 ／ 最終収集 ${date(data.archive.last_collected_at*1000)} ／ 直近${data.retentionDays}日まで` : "タイトルの収集はまだ始まっていません。";
      $("result-summary").append(el("p",text,"meta"));
      if (data.capacityReached) $("result-summary").append(el("p","タイトルの保存上限に達しているため、新しいスレッドを収録できていない場合があります。","notice"));
      if (data.scannedWindow) $("result-summary").append(el("p","短いキーワードは500件ずつ調べます。「続きを検索」で、さらに前のタイトルを確認できます。","notice"));
    }
    for (const item of data.items) {
      const article = el("article",undefined,"search-item"); const button = el("button",item.title,"search-title"); button.type = "button";
      button.addEventListener("click",() => { if (busy) return; $("thread-url").value = item.url; switchTab("url"); $("extract-form").requestSubmit(); });
      const meta = el("div",undefined,"search-meta"); meta.append(el("span",item.resCount !== undefined ? `${item.resCount} レス` : date(item.createdAt)),link("エッヂで読む ↗",item.url)); article.append(button,meta); $("results").append(article);
    }
    if (!append && !data.items.length && data.nextCursor === null) $("results").append(el("p","該当するタイトルが見つかりませんでした。","no-results"));
    const count = $("results").querySelectorAll(".search-item").length; $("result-count").textContent = `${count} 件を表示`;
    active = {kind:"search",input,next:data.nextCursor}; $("more").hidden = data.nextCursor === null; $("more").textContent = "続きを検索 ↓";
    loading(false,data.items.length ? `${data.items.length}件見つかりました。` : data.nextCursor ? "この範囲に該当するタイトルはありません。続きを検索できます。" : "検索が完了しました。");
    if (!append) focusResults();
  } catch(error) { loading(false); showError(error,() => search(input,append)); if (!append) focusResults(); }
}
function extractFormInput() {
  return {url:$("thread-url").value.trim(),filters:[...document.querySelectorAll('input[name="filter"]:checked')].map(input => input.value),minReactions:Number($("min-reactions").value),related:$("related").checked,sort:$("sort").value,limit:20,offset:0};
}
$("extract-form").addEventListener("submit",event => { event.preventDefault(); extract(extractFormInput()); });
$("related").addEventListener("change",() => {
  // A displayed thread can be refreshed in one tap. A new URL still needs explicit submission.
  if (busy || active?.kind !== "extract" || $("thread-url").value.trim() !== active.input.url) return;
  if ($("extract-form").reportValidity()) extract(extractFormInput(),false,false);
});
$("search-form").addEventListener("submit",event => { event.preventDefault(); search({keyword:$("keyword").value.trim(),scope:document.querySelector('input[name="scope"]:checked').value}); });
$("more").addEventListener("click",() => { if (!active || active.next === null) return; if (active.kind === "extract") extract({...active.input,offset:active.next},true); else search({...active.input,before:active.next},true); });
$("mcp-open").addEventListener("click",() => { $("mcp-url").value = `${location.origin}/mcp`; $("copy-status").textContent = ""; $("mcp-dialog").showModal(); });
$("mcp-close").addEventListener("click",() => $("mcp-dialog").close());
$("mcp-copy").addEventListener("click",async () => { try { await navigator.clipboard.writeText($("mcp-url").value); $("copy-status").textContent = "コピーしました。"; } catch { $("mcp-url").select(); $("copy-status").textContent = "URLを選択しました。コピーして利用してください。"; } });
function updateFilterSummary() {
  const filters = [...document.querySelectorAll('input[name="filter"]:checked')].map(input => input.value);
  const parts = filters.includes("popular") ? [`反応${$("min-reactions").value}件以上`] : [];
  if ($("sort").value === "number") parts.push("レス番号順");
  $("filter-summary").textContent = parts.join("・");
}
$("extract-form").addEventListener("input",updateFilterSummary);
$("min-reactions").addEventListener("invalid",() => { $("advanced").open = true; });
for (const radio of document.querySelectorAll('input[name="scope"]')) radio.addEventListener("change",() => {
  $("search-note").textContent = radio.value === "archive" ? "定期巡回で保存したタイトルを検索します。すべての過去ログを含む検索ではありません。" : "現在のスレッド一覧から検索します。";
});
