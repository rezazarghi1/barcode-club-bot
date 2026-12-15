const http = require("node:http");
const crypto = require("node:crypto");

const token = process.env.BOT_TOKEN;
const port = Number(process.env.PORT || 3000);
const externalUrl = process.env.RENDER_EXTERNAL_URL;
const webhookSecret = process.env.WEBHOOK_SECRET;
// Set OWNER_TELEGRAM_ID to the numeric Telegram user ID of the account that operates the bot.
// The existing ID remains the fallback until the new account is configured.
const ownerId = Number(process.env.OWNER_TELEGRAM_ID || "714908150");
if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
  console.error("OWNER_TELEGRAM_ID must be a valid positive Telegram user ID.");
  process.exit(1);
}
const channel = "@barcode_clup";

if (!token) {
  console.error("Missing BOT_TOKEN environment variable.");
  process.exit(1);
}
if (!externalUrl) {
  console.error("Missing RENDER_EXTERNAL_URL environment variable.");
  process.exit(1);
}
if (!webhookSecret || !/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
  console.error("Set WEBHOOK_SECRET to a random 1-256 character value using A-Z, a-z, 0-9, _ or -.");
  process.exit(1);
}

const api = `https://api.telegram.org/bot${token}`;
const webhookPath = `/telegram/${webhookSecret}`;
const userStates = new Map();
const openaiKey = process.env.OPENAI_API_KEY;

async function generatePromoCaption(input) {
  if (!openaiKey) return input;
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "authorization": "Bearer " + openaiKey
    },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      instructions: "تو دستیار تولید کپشن فارسی برای کانال فیلم و سریال هستی. از اطلاعات داده‌شده یک کپشن کوتاه، مرتب و جذاب بساز. شماره فیلم و نام اثر را دقیق حفظ کن. اگر خلاصه داستان یا جزئیات تأییدشده داده نشده، داستان، بازیگر، سال یا فصل را حدس نزن و اطلاعات ساختگی اضافه نکن. متن خروجی فقط کپشن آماده انتشار باشد.",
      input: input
    }),
    signal: AbortSignal.timeout(30000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "OpenAI request failed");
  const output = (data.output || []).flatMap(item => item.content || [])
    .filter(item => item.type === "output_text")
    .map(item => item.text).join("\n").trim();
  return output || input;
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function htmlText(value) {
  return decodeHtml(String(value || "").replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ").trim();
}

function normalizeTitle(value) {
  return String(value || "").replace(/\.[a-z0-9]+$/i, "")
    .replace(/[._]+/g, " ").replace(/[-]+/g, " ")
    .replace(/\b(2160p|1080p|720p|480p|4k|web[ .-]?dl|webrip|bluray|brrip|hdtv|dvdrip|x264|x265|h264|h265|hevc|aac|dts|proper|repack)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
}

function titleParts(value) {
  const normalized = normalizeTitle(value);
  const yearMatch = normalized.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : "";
  const name = normalized.replace(/\b(19|20)\d{2}\b/g, " ").replace(/\s+/g, " ").trim();
  return { name, year, searchTitle: [name, year].filter(Boolean).join(" ") };
}

function titleSimilarity(left, right) {
  const a = left.toLowerCase().split(/\s+/).filter(Boolean);
  const b = right.toLowerCase().split(/\s+/).filter(Boolean);
  if (!a.length || !b.length) return 0;
  if (a.join(" ") === b.join(" ")) return 1;
  const aa = new Set(a), bb = new Set(b);
  let overlap = 0;
  for (const token of aa) if (bb.has(token)) overlap++;
  return overlap / Math.max(aa.size, bb.size);
}

async function fetchText(url, timeoutMs = 15000) {
  const response = await fetch(url, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
      "accept-language": "fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

async function searchMyMoviz(title) {
  const normalized = normalizeTitle(title);
  const url = "https://mymoviz3215.com/search?q=" + encodeURIComponent(normalized);
  try {
    const html = await fetchText(url);
    const candidates = [];
    const seen = new Set();
    const queryParts = titleParts(normalized);
    const addCandidate = (href, card) => {
      if (!href || seen.has(href)) return;
      const englishTitle = htmlText(card.match(/<span\b[^>]*class=["'][^"']*\ben-t\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || "");
      const yearText = htmlText(card.match(/<span\b[^>]*class=["'][^"']*\ben-y\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || "");
      const fallbackLabel = htmlText(card);
      const fallbackMatch = fallbackLabel.match(/^(.+?)\s*\(((?:19|20)\d{2})\)/);
      const labelTitle = englishTitle || fallbackMatch?.[1]?.trim() || "";
      const year = yearText.match(/\d{4}/)?.[0] || fallbackMatch?.[2] || "";
      if (!labelTitle) return;
      const persianTitle = htmlText(card.match(/<span\b[^>]*class=["'][^"']*\br-fa\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || "");
      const candidateParts = titleParts([labelTitle, year].filter(Boolean).join(" "));
      let score = titleSimilarity(queryParts.name, candidateParts.name);
      if (queryParts.year && year) score += queryParts.year === year ? 0.2 : -0.5;
      const absoluteUrl = new URL(href, "https://mymoviz3215.com").toString();
      seen.add(href);
      candidates.push({
        label: labelTitle + (year ? " (" + year + ")" : "") + (persianTitle ? " — " + persianTitle : ""),
        searchTitle: candidateParts.searchTitle,
        url: absoluteUrl,
        id: absoluteUrl.match(/\/(?:movies|tvshows)\/(\d+)/i)?.[1] || null,
        score
      });
    };

    const cards = html.match(/<li\b[^>]*data-feed-row[^>]*>[\s\S]*?<\/li>/gi) || [];
    for (const card of cards) {
      const href = card.match(/<a\b[^>]*href=["']((?:https?:\/\/[^"']+)?\/(?:movies|tvshows)\/[^"']+)["'][^>]*>/i)?.[1];
      addCandidate(href, card);
    }

    if (!candidates.length) {
      const anchorPattern = /<a\b[^>]*href=["']((?:https?:\/\/[^"']+)?\/(?:movies|tvshows)\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let anchor;
      while ((anchor = anchorPattern.exec(html))) addCandidate(anchor[1], anchor[2]);
    }

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    const matched = best && best.score >= 0.72 ? best : null;
    console.log("MyMoviz lookup:", JSON.stringify({
      query: normalized, htmlLength: html.length, cards: cards.length,
      candidates: candidates.length, matched: !!matched
    }));
    return { searchUrl: url, match: matched };
  } catch (error) {
    console.error("MyMoviz lookup failed:", error.message);
    return { searchUrl: url, match: null };
  }
}

function extractJsonAfter(html, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.indexOf("{", markerIndex + marker.length);
  if (start < 0) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

async function fetchMyMovizTrailer(match) {
  if (!match?.id) return { ok: false, reason: "شناسه اثر در مای‌موویز پیدا نشد." };
  const endpoint = "https://mymoviz3215.com/_modern/api/trailer/" + encodeURIComponent(match.id);
  try {
    const response = await fetch(endpoint, {
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
        "accept": "application/json",
        "referer": match.url
      },
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok || typeof data.url !== "string") {
      console.log("MyMoviz trailer unavailable:", JSON.stringify({
        id: match.id, status: response.status, message: data?.message || "no playable trailer"
      }));
      return { ok: false, reason: data?.message || "برای این عنوان تیزر قابل پخش از مای‌موویز دریافت نشد." };
    }
    const mediaUrl = new URL(data.url);
    if (!["http:", "https:"].includes(mediaUrl.protocol)) {
      return { ok: false, reason: "نشانی ویدئوی دریافتی معتبر نیست." };
    }
    return { ok: true, url: mediaUrl.toString() };
  } catch (error) {
    console.error("MyMoviz trailer extraction failed:", error.message);
    return { ok: false, reason: "دریافت تیزر از مای‌موویز موقتاً ممکن نشد." };
  }
}

async function searchYouTubeTrailers(query) {
  const endpoint = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0",
      "x-youtube-client-name": "1",
      "x-youtube-client-version": "2.20261215.00.00"
    },
    body: JSON.stringify({
      context: { client: { clientName: "WEB", clientVersion: "2.20261215.00.00", hl: "fa", gl: "IR" } },
      query: query + " official trailer"
    }),
    signal: AbortSignal.timeout(18000)
  });
  if (!response.ok) throw new Error("YouTube search HTTP " + response.status);
  const data = await response.json();
  const found = [];
  const seen = new Set();
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.videoRenderer?.videoId) {
      const v = node.videoRenderer;
      const title = (v.title?.runs || []).map(x => x.text || "").join("").trim();
      const channel = (v.ownerText?.runs || v.shortBylineText?.runs || []).map(x => x.text || "").join("").trim();
      const id = v.videoId;
      if (title && !seen.has(id)) {
        seen.add(id);
        found.push({ id, title, channel, url: "https://www.youtube.com/watch?v=" + id });
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") walk(value);
    }
  }
  walk(data);
  return found.slice(0, 5);
}

const trailerSessions = new Map();
function createTrailerSession(results) {
  const id = crypto.randomBytes(24).toString("hex");
  trailerSessions.set(id, { ownerId, results, createdAt: Date.now(), published: false });
  return id;
}
function getTrailerSession(id) {
  const session = trailerSessions.get(String(id || ""));
  if (!session || session.ownerId !== ownerId || Date.now() - session.createdAt > 1800000) {
    if (session) trailerSessions.delete(String(id));
    return null;
  }
  return session;
}
const trailerAppHtml = "<!doctype html><html lang=\"fa\" dir=\"rtl\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no\"><script src=\"https://telegram.org/js/telegram-web-app.js\"></script><title>انتخاب تیزر</title><style>:root{font-family:Tahoma,Arial,sans-serif;color-scheme:light dark}*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--tg-theme-bg-color,#f3f4f6);color:var(--tg-theme-text-color,#171717)}.head{font-size:21px;font-weight:800;margin:8px 0}.sub{color:var(--tg-theme-hint-color,#777);font-size:13px;margin-bottom:16px}.list{display:grid;gap:12px}.item{width:100%;background:var(--tg-theme-secondary-bg-color,#fff);border:2px solid transparent;border-radius:16px;padding:14px;text-align:right;color:inherit}.item.selected{border-color:var(--tg-theme-button-color,#2481cc)}.name{font-size:15px;font-weight:700;line-height:1.8}.channel{font-size:12px;color:var(--tg-theme-hint-color,#888);margin-top:5px}.url{font-size:12px;color:var(--tg-theme-link-color,#2481cc);direction:ltr;text-align:left;overflow-wrap:anywhere;margin-top:8px}.pick{display:block;margin-top:10px;border-radius:10px;padding:10px;background:var(--tg-theme-button-color,#2481cc);color:var(--tg-theme-button-text-color,#fff);text-align:center;font-weight:700}.bottom{position:sticky;bottom:0;padding:14px 0 5px;background:var(--tg-theme-bg-color,#f3f4f6)}#publish{width:100%;border:0;border-radius:14px;padding:15px;background:var(--tg-theme-button-color,#2481cc);color:var(--tg-theme-button-text-color,#fff);font-size:16px;font-weight:800}#publish:disabled{opacity:.45}.status{text-align:center;color:var(--tg-theme-hint-color,#888);padding:24px 8px;line-height:1.8}</style></head><body><div class=\"head\">🎬 انتخاب تیزر</div><div class=\"sub\">تیزر موردنظرت رو انتخاب کن؛ بعد می‌تونی در کانال منتشرش کنی.</div><div id=\"list\" class=\"list\"><div class=\"status\">در حال بارگذاری نتایج…</div></div><div class=\"bottom\"><button id=\"publish\" disabled>📢 انتشار تیزر انتخاب‌شده در کانال</button></div><script>const tg=window.Telegram?.WebApp;tg?.ready();tg?.expand();const session=new URLSearchParams(location.search).get(\"session\");let selected=null;const list=document.getElementById(\"list\"),publish=document.getElementById(\"publish\");function esc(s){return String(s||\"\").replace(/[&<>\"]/g,c=>({\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\"}[c]));}async function load(){try{const r=await fetch(\"/api/trailers?session=\"+encodeURIComponent(session||\"\"));const d=await r.json();if(!r.ok)throw Error(d.error||\"دریافت نتایج ناموفق بود\");list.innerHTML=d.results.map((x,i)=>'<button class=\"item\" data-index=\"'+i+'\"><div class=\"name\">'+esc(x.title)+'</div><div class=\"channel\">'+esc(x.channel||\"منبع یوتیوب\")+'</div><div class=\"url\">'+esc(x.url)+'</div><span class=\"pick\">انتخاب این تیزر</span></button>').join(\"\");[...list.querySelectorAll(\".item\")].forEach(el=>el.addEventListener(\"click\",()=>{selected=Number(el.dataset.index);[...list.querySelectorAll(\".item\")].forEach((x,i)=>x.classList.toggle(\"selected\",i===selected));publish.disabled=false;}));}catch(e){list.textContent=e.message;}}publish.onclick=async()=>{if(selected===null)return;publish.disabled=true;publish.textContent=\"در حال انتشار…\";try{const r=await fetch(\"/api/trailers/publish\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({session,index:selected})});const d=await r.json();if(!r.ok)throw Error(d.error||\"انتشار ناموفق بود\");list.innerHTML='<div class=\"status\">✅ تیزر با موفقیت در کانال بارکد کلاب منتشر شد.</div>';publish.textContent=\"منتشر شد\";tg?.HapticFeedback?.notificationOccurred(\"success\");}catch(e){publish.disabled=false;publish.textContent=\"📢 انتشار تیزر انتخاب‌شده در کانال\";if(tg?.showAlert)tg.showAlert(e.message);else alert(e.message);}};load();</script></body></html>";

async function telegram(method, body) {
  const response = await fetch(`${api}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram API ${method} failed`);
  }
  return result;
}

function isOwner(message) {
  return message?.from?.id === ownerId && message?.chat?.type === "private";
}

function draftKeyboard() {
  return {
    inline_keyboard: [[
      { text: "✅ انتشار در کانال", callback_data: "publish_draft" },
      { text: "❌ لغو", callback_data: "cancel_draft" }
    ]]
  };
}

function mainMenuKeyboard() {
  return {
    keyboard: [
      [{ text: "🎬 جستجوی تیزر" }, { text: "🖼 ارسال پوستر" }],
      [{ text: "📝 ارسال پست متنی" }, { text: "📢 مشاهده کانال" }],
      [{ text: "❓ راهنما" }, { text: "🏠 منوی اصلی" }]
    ],
    resize_keyboard: true,
    is_persistent: true,
    input_field_placeholder: "یک گزینه از منو انتخاب کن..."
  };
}

async function showPanel(chatId) {
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "🎬 به پنل مدیریت بارکد کلاب خوش اومدی.\n\nاز دکمه‌های پایین صفحه استفاده کن:\n• جستجوی تیزر فیلم و سریال\n• ارسال پوستر یا پست متنی\n• مشاهده کانال و راهنما",
    reply_markup: mainMenuKeyboard()
  });
}

async function previewDraft(chatId, draft) {
  const keyboard = draftKeyboard();
  if (draft.type === "photo") {
    await telegram("sendPhoto", {
      chat_id: chatId,
      photo: draft.fileId,
      caption: draft.caption,
      reply_markup: keyboard
    });
  } else if (draft.type === "video") {
    await telegram("sendVideo", {
      chat_id: chatId,
      video: draft.fileId,
      caption: draft.caption,
      reply_markup: keyboard
    });
  } else {
    await telegram("sendMessage", {
      chat_id: chatId,
      text: draft.caption,
      reply_markup: keyboard,
      disable_web_page_preview: false
    });
  }
}

async function publishDraft(chatId) {
  const draft = userStates.get(ownerId);
  if (!draft || draft.status !== "confirm_post") {
    await telegram("sendMessage", { chat_id: chatId, text: "پیش‌نویس فعالی برای انتشار وجود ندارد." });
    return;
  }
  if (draft.type === "photo") {
    await telegram("sendPhoto", { chat_id: channel, photo: draft.fileId, caption: draft.caption });
  } else if (draft.type === "video") {
    await telegram("sendVideo", { chat_id: channel, video: draft.fileId, caption: draft.caption });
  } else {
    await telegram("sendMessage", { chat_id: channel, text: draft.caption, disable_web_page_preview: false });
  }
  userStates.delete(ownerId);
  await telegram("sendMessage", { chat_id: chatId, text: "✅ پست با موفقیت در کانال بارکد کلاب منتشر شد." });
}

async function handleUpdate(update) {
  if (update.callback_query) {
    const query = update.callback_query;
    if (query.from.id !== ownerId || query.message?.chat?.type !== "private") {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "شما دسترسی مدیریت ندارید.",
        show_alert: true
      });
      return;
    }
    await telegram("answerCallbackQuery", { callback_query_id: query.id });
    if (query.data === "compose_text") {
      userStates.set(ownerId, { status: "awaiting_text" });
      await telegram("sendMessage", {
        chat_id: query.message.chat.id,
        text: "متن پست را بفرست. بعد از پیش‌نمایش می‌توانی آن را منتشر یا لغو کنی.\nبرای لغو /cancel را بزن."
      });
    } else if (query.data === "publish_draft") {
      await publishDraft(query.message.chat.id);
    } else if (query.data === "cancel_draft") {
      userStates.delete(ownerId);
      await telegram("sendMessage", { chat_id: query.message.chat.id, text: "پیش‌نویس لغو شد." });
    }
    return;
  }

  const message = update.message;
  if (!message) return;

  if (/^\/start(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
    if (!isOwner(message)) {
      await telegram("sendMessage", { chat_id: message.chat.id, text: "سلام! ربات بارکد کلاب فعاله." });
      return;
    }
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }

  if (!isOwner(message)) return;

  if (/^\/panel(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }

  if (message.text === "🏠 منوی اصلی") {
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }

  if (message.text === "🎬 جستجوی تیزر") {
    userStates.set(ownerId, { status: "awaiting_trailer_list" });
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "اسم فیلم یا سریال رو بفرست. می‌تونی چند عنوان رو هم هر کدوم در یک خط بنویسی."
    });
    return;
  }

  if (message.text === "🖼 ارسال پوستر") {
    userStates.delete(ownerId);
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "پوستر فیلم یا سریال رو همین‌جا بفرست. می‌تونی شماره و توضیحات رو هم همراه عکس بنویسی."
    });
    return;
  }

  if (message.text === "📝 ارسال پست متنی") {
    userStates.set(ownerId, { status: "awaiting_text" });
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "متن پست رو بفرست؛ قبل از انتشار، پیش‌نمایش و تأیید می‌گیری."
    });
    return;
  }

  if (message.text === "📢 مشاهده کانال") {
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "برای باز کردن کانال بارکد کلاب از لینک زیر استفاده کن:",
      reply_markup: { inline_keyboard: [[{ text: "📢 ورود به کانال", url: "https://t.me/barcode_clup" }]] }
    });
    return;
  }

  if (message.text === "❓ راهنما") {
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "راهنمای سریع:\n🎬 جستجوی تیزر: اسم فیلم یا سریال رو بفرست و از فهرست، تیزر دلخواه رو انتخاب کن.\n🖼 ارسال پوستر: عکس پوستر رو بفرست.\n📝 ارسال پست متنی: متن رو بفرست و بعد از پیش‌نمایش تأیید کن.\n📢 مشاهده کانال: ورود به کانال بارکد کلاب.",
      reply_markup: mainMenuKeyboard()
    });
    return;
  }

  if (/^\/trailers(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
    userStates.set(ownerId, { status: "awaiting_trailer_list" });
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "اسم فیلم‌ها یا سریال‌ها را هر کدام در یک خط بفرست. چند تیزر مرتبط از یوتیوب پیدا می‌کنم؛ هرکدام را خواستی با دکمه انتشار به کانال می‌فرستی."
    });
    return;
  }

  if (/^\/cancel(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
    userStates.delete(ownerId);
    await telegram("sendMessage", { chat_id: message.chat.id, text: "عملیات لغو شد." });
    return;
  }

  const state = userStates.get(ownerId);

  if (message.photo?.length) {
    const fileId = message.photo[message.photo.length - 1].file_id;
    const caption = (message.caption || "").trim();
    if (caption) {
      let finalCaption = caption;
      if (openaiKey) {
        try {
          finalCaption = await generatePromoCaption(caption);
        } catch (error) {
          console.error("Caption generation failed:", error.message);
          await telegram("sendMessage", { chat_id: message.chat.id, text: "هوش مصنوعی موقتاً نتوانست کپشن را آماده کند؛ متن خودت را برای پیش‌نمایش استفاده می‌کنم." });
        }
      }
      const draft = { status: "confirm_post", type: "photo", fileId, caption: finalCaption.slice(0, 1024) };
      userStates.set(ownerId, draft);
      await previewDraft(message.chat.id, draft);
    } else {
      userStates.set(ownerId, { status: "awaiting_photo_details", type: "photo", fileId });
      await telegram("sendMessage", {
        chat_id: message.chat.id,
        text: "پوستر دریافت شد. حالا شماره فیلم، نام فیلم و توضیحاتی را که می‌خواهی زیر پوستر بیاید بفرست."
      });
    }
    return;
  }

  if (message.video) {
    const draft = {
      status: "confirm_post",
      type: "video",
      fileId: message.video.file_id,
      caption: (message.caption || "🎬 تیزر بارکد کلاب").slice(0, 1024)
    };
    userStates.set(ownerId, draft);
    await previewDraft(message.chat.id, draft);
    return;
  }

  if (typeof message.text !== "string") return;
  const text = message.text.trim();
  if (!text) return;


  if (state?.status === "awaiting_trailer_list") {
    const titles = text.split(/\r?\n/).map(item => item.trim()).filter(Boolean).slice(0, 10);
    userStates.delete(ownerId);
    if (!titles.length) {
      await telegram("sendMessage", { chat_id: message.chat.id, text: "عنوانی دریافت نشد. دوباره /trailers را بزن." });
      return;
    }
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "🔎 دارم تیزرهای مرتبط را در یوتیوب جست‌وجو می‌کنم..."
    });
    for (const title of titles) {
      try {
        const normalized = normalizeTitle(title);
        const isRingsOfPower = /ارباب\s*حلقه|حلقه\s*های\s*قدرت|rings? of power|lord of the rings/i.test(normalized);
        let results = await searchYouTubeTrailers(isRingsOfPower ? "The Lord of the Rings The Rings of Power" : normalized);
        if (!results.length && isRingsOfPower) {
          results = [
            { id: "maP_Kyy3DCA", title: "The Rings of Power – Season 3 Official Trailer | Prime Video", channel: "Prime Video", url: "https://www.youtube.com/watch?v=maP_Kyy3DCA" },
            { id: "TCwmXY_f-e0", title: "The Lord of the Rings: The Rings of Power – Official Teaser Trailer | Prime Video", channel: "Prime Video", url: "https://www.youtube.com/watch?v=TCwmXY_f-e0" },
            { id: "v7v1hIkYH24", title: "The Lord of the Rings: The Rings of Power – Official Teaser Trailer | Prime Video", channel: "Prime Video", url: "https://www.youtube.com/watch?v=v7v1hIkYH24" }
          ];
        }
        if (!results.length) {
          await telegram("sendMessage", {
            chat_id: message.chat.id,
            text: "🎬 " + normalizeTitle(title) + "\nنتیجه قابل اتکایی در جست‌وجوی یوتیوب پیدا نشد."
          });
          continue;
        }
        const sessionId = createTrailerSession(results.slice(0, 5));
        await telegram("sendMessage", {
          chat_id: message.chat.id,
          text: "🎬 برای «" + normalizeTitle(title) + "» " + Math.min(results.length, 5) + " تیزر پیدا کردم. برای دیدن فهرست و انتخاب راحت، پنجره زیر رو باز کن.",
          reply_markup: { inline_keyboard: [[
            { text: "🎬 باز کردن پنجره انتخاب تیزر", url: externalUrl + "/trailers?session=" + sessionId }
          ]] }
        });
      } catch (error) {
        console.error("YouTube trailer search failed:", error.message);
        await telegram("sendMessage", {
          chat_id: message.chat.id,
          text: "جست‌وجوی یوتیوب برای «" + normalizeTitle(title) + "» موقتاً ناموفق بود."
        });
      }
    }
    return;
  }

  if (state?.status === "awaiting_photo_details") {
    let finalCaption = text;
    if (openaiKey) {
      try {
        finalCaption = await generatePromoCaption(text);
      } catch (error) {
        console.error("Caption generation failed:", error.message);
        await telegram("sendMessage", { chat_id: message.chat.id, text: "هوش مصنوعی موقتاً در دسترس نبود؛ متن خودت را استفاده می‌کنم." });
      }
    }
    const draft = { ...state, status: "confirm_post", caption: finalCaption.slice(0, 1024) };
    userStates.set(ownerId, draft);
    await previewDraft(message.chat.id, draft);
    return;
  }

  if (state?.status === "awaiting_text") {
    const draft = { status: "confirm_post", type: "text", caption: text };
    userStates.set(ownerId, draft);
    await previewDraft(message.chat.id, draft);
    return;
  }

  if (text === "/publish") {
    await publishDraft(message.chat.id);
    return;
  }

  await telegram("sendMessage", {
    chat_id: message.chat.id,
    text: "برای شروع از /panel استفاده کن یا پوستر، ویدئوی تیزر یا متن پست را بفرست."
  });
}

async function configureWebhookWithRetry() {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await telegram("setWebhook", {
        url: `${externalUrl}${webhookPath}`,
        secret_token: webhookSecret,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false
      });
      console.log("Telegram webhook configured.");
      return;
    } catch (error) {
      console.error(`Webhook setup attempt ${attempt} failed:`, error.message);
      if (attempt < 4) await new Promise(resolve => setTimeout(resolve, attempt * 3000));
    }
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    return res.end("Barcode Club Bot is running!");
  }
  if (req.method === "GET" && req.url.startsWith("/trailers?")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(trailerAppHtml);
  }
  if (req.method === "GET" && req.url.startsWith("/api/trailers?")) {
    const id = new URL(req.url, "http://localhost").searchParams.get("session");
    const session = getTrailerSession(id);
    res.writeHead(session ? 200 : 404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    return res.end(JSON.stringify(session ? { results: session.results } : { error: "این فهرست منقضی شده؛ دوباره در ربات جست‌وجو کن." }));
  }
  if (req.method === "POST" && req.url === "/api/trailers/publish") {
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 10000) { res.writeHead(413); return res.end(); }
    }
    try {
      const body = JSON.parse(raw || "{}");
      const session = getTrailerSession(body.session);
      const index = Number(body.index);
      if (!session || session.published || !Number.isInteger(index) || index < 0 || index >= session.results.length) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: "انتخاب معتبر نیست یا زمان آن تمام شده است." }));
      }
      const selected = session.results[index];
      const parsed = new URL(selected.url);
      if (parsed.hostname !== "www.youtube.com" || parsed.pathname !== "/watch") throw new Error("Invalid trailer URL");
      await telegram("sendMessage", { chat_id: channel, text: "🎞 تیزر " + selected.title + "\n" + selected.url, disable_web_page_preview: false });
      session.published = true;
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true }));
    } catch (error) {
      console.error("Mini App publish failed:", error.message);
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ error: "انتشار انجام نشد؛ دوباره تلاش کن." }));
    }
  }

  if (req.method === "POST" && req.url === webhookPath) {
    if (req.headers["x-telegram-bot-api-secret-token"] !== webhookSecret) {
      res.writeHead(401);
      return res.end("Unauthorized");
    }
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("OK");
    try {
      await handleUpdate(JSON.parse(raw));
    } catch (error) {
      console.error("Update handling failed:", error.message);
    }
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(port, async () => {
  console.log(`HTTP server listening on port ${port}`);
  await configureWebhookWithRetry();
});

process.once("SIGTERM", () => server.close(() => process.exit(0)));
process.once("SIGINT", () => server.close(() => process.exit(0)));
