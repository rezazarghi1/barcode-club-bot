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
    text: "پنل مدیریت بارکد کلاب\n\n• پوستر فیلم یا سریال را بفرست؛ شماره و توضیحات را در کپشن بنویس.\n• اگر کپشن نداشته باشد، بعداً از تو می‌پرسم.\n• ویدئوی تیزر یا متن و لینک تیزر را هم می‌توانی بفرستی.\n• قبل از انتشار، پیش‌نمایش و دکمه تأیید نمایش داده می‌شود.",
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

  if (/^\/start(?:@\\w+)?(?:\\s|$)/.test(message.text || "")) {
    if (!isOwner(message)) {
      await telegram("sendMessage", { chat_id: message.chat.id, text: "سلام! ربات بارکد کلاب فعاله." });
      return;
    }
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }

  if (!isOwner(message)) return;

  if (/^\/panel(?:@\\w+)?(?:\\s|$)/.test(message.text || "")) {
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }
  if (/^\/cancel(?:@\\w+)?(?:\\s|$)/.test(message.text || "")) {
    userStates.delete(ownerId);
    await telegram("sendMessage", { chat_id: message.chat.id, text: "عملیات لغو شد." });
    return;
  }

  const state = userStates.get(ownerId);

  if (message.photo?.length) {
    const fileId = message.photo[message.photo.length - 1].file_id;
    const caption = (message.caption || "").trim();
    if (caption) {
      const draft = { status: "confirm_post", type: "photo", fileId, caption };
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

  if (state?.status === "awaiting_photo_details") {
    const draft = { ...state, status: "confirm_post", caption: text.slice(0, 1024) };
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
