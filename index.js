const http = require("node:http");

const token = process.env.BOT_TOKEN;
const port = Number(process.env.PORT || 3000);
const externalUrl = process.env.RENDER_EXTERNAL_URL;
const webhookSecret = process.env.WEBHOOK_SECRET;
const ownerId = 714908150;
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

async function searchYouTubeTrailers(title) {
  const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(title + " official trailer");
  try {
    const html = await fetchText(url, 20000);
    const data = extractJsonAfter(html, "ytInitialData");
    if (!data) throw new Error("YouTube search data was not found");
    const renderers = [];
    const walk = value => {
      if (!value || typeof value !== "object") return;
      if (value.videoRenderer?.videoId) renderers.push(value.videoRenderer);
      for (const child of Object.values(value)) walk(child);
    };
    walk(data);
    const seen = new Set();
    return renderers.map(item => ({
      videoId: item.videoId,
      title: item.title?.runs?.map(part => part.text).join("") || item.title?.simpleText || "",
      channel: item.ownerText?.runs?.map(part => part.text).join("") ||
        item.shortBylineText?.runs?.map(part => part.text).join("") || ""
    })).filter(item => {
      if (!item.videoId || !item.title || seen.has(item.videoId)) return false;
      seen.add(item.videoId);
      return true;
    }).slice(0, 3);
  } catch (error) {
    console.error("YouTube trailer search failed:", error.message);
    return [];
  }
}

function trailerResultKeyboard(videos, myMovizSearchUrl, youtubeSearchUrl, myMovizItemUrl) {
  const rows = videos.map(video => [{
    text: "▶️ " + video.title.slice(0, 52),
    url: "https://www.youtube.com/watch?v=" + video.videoId
  }]);
  if (!videos.length) rows.push([{ text: "جست‌وجو در یوتیوب", url: youtubeSearchUrl }]);
  rows.push([{ text: myMovizItemUrl ? "صفحه اثر در مای‌موویز" : "جست‌وجو در مای‌موویز", url: myMovizItemUrl || myMovizSearchUrl }]);
  return { inline_keyboard: rows };
}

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

async function showPanel(chatId) {
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "پنل مدیریت بارکد کلاب\n\n• پوستر را همراه شماره و نام فیلم بفرست؛ توضیحات تبلیغاتی را هوش مصنوعی آماده می‌کند.\n• برای پیدا کردن تیزر چند عنوان، /trailers را بزن و اسم‌ها را فهرست کن.\n• ربات عنوان را در مای‌موویز تطبیق می‌دهد و ویدئوهای مرتبط یوتیوب را با لینک مستقیم می‌فرستد.\n• قبل از انتشار هر پست، پیش‌نمایش و تأیید تو لازم است.",
    reply_markup: {
      inline_keyboard: [
        [{ text: "📝 ارسال پست متنی", callback_data: "compose_text" }],
        [{ text: "📢 مشاهده کانال", url: "https://t.me/barcode_clup" }]
      ]
    }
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

  if (/^\/trailers(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
    userStates.set(ownerId, { status: "awaiting_trailer_list" });
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "اسم فیلم‌ها یا سریال‌ها را هر کدام در یک خط بفرست. عنوان در مای‌موویز بررسی می‌شود و چند ویدئوی مرتبط یوتیوب برای انتخابت می‌فرستم."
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
      text: "🔎 دارم عنوان‌ها را در مای‌موویز تطبیق می‌دهم و ویدئوهای یوتیوب را پیدا می‌کنم..."
    });
    for (const title of titles) {
      const siteResult = await searchMyMoviz(title);
      const queryTitle = siteResult.match?.searchTitle || titleParts(title).searchTitle || normalizeTitle(title);
      const videos = await searchYouTubeTrailers(queryTitle);
      const youtubeSearchUrl = "https://www.youtube.com/results?search_query=" + encodeURIComponent(queryTitle + " official trailer");
      const matchLine = siteResult.match
        ? "تطبیق مای‌موویز: " + siteResult.match.label
        : "عنوان در مای‌موویز پیدا نشد؛ جست‌وجو با عنوان مرتب‌شده ادامه یافت.";
      const videoLinks = videos.map((video, index) =>
        (index + 1) + ". " + video.title + (video.channel ? " — " + video.channel : "") +
        "\\nhttps://www.youtube.com/watch?v=" + video.videoId
      ).join("\\n\\n");
      await telegram("sendMessage", {
        chat_id: message.chat.id,
        text: "🎬 " + normalizeTitle(title) + "\\n" + matchLine + "\\n\\n" +
          (videos.length
            ? "🎞 تیزرهای پیدا شده (لینک مستقیم):\\n" + videoLinks +
              "\\n\\nبرای پخش، روی لینک یا دکمه هر ویدئو بزن. رسمی بودن کانال منتشرکننده را قبل از استفاده بررسی کن."
            : "نتیجه مستقیم ویدئو دریافت نشد؛ جست‌وجوی یوتیوب را باز کن:\\n" + youtubeSearchUrl),
        reply_markup: trailerResultKeyboard(videos, siteResult.searchUrl, youtubeSearchUrl, siteResult.match?.url),
        disable_web_page_preview: false
      });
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
