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
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || `Telegram API ${method} failed`);
  return result;
}

function isOwner(message) {
  return message?.from?.id === ownerId && message?.chat?.type === "private";
}

async function showPanel(chatId) {
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "پنل مدیریت بارکد کلاب\n\nاز دکمه زیر برای مدیریت کانال استفاده کن:",
    reply_markup: {
      inline_keyboard: [
        [{ text: "📝 ارسال پست به کانال", callback_data: "compose_post" }],
        [{ text: "📢 مشاهده کانال", url: "https://t.me/barcode_clup" }]
      ]
    }
  });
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
    if (query.data === "compose_post") {
      userStates.set(ownerId, "awaiting_post");
      await telegram("sendMessage", {
        chat_id: query.message.chat.id,
        text: "متن پست را بفرست. قبل از انتشار، آن را برایت پیش‌نمایش می‌کنم.\nبرای لغو /cancel را بزن."
      });
    }
    return;
  }

  const message = update.message;
  if (!message || typeof message.text !== "string") return;

  if (/^\/start(?:@\w+)?(?:\s|$)/.test(message.text)) {
    if (!isOwner(message)) {
      await telegram("sendMessage", {
        chat_id: message.chat.id,
        text: "سلام! ربات بارکد کلاب فعاله."
      });
      return;
    }
    await showPanel(message.chat.id);
    return;
  }

  if (!isOwner(message)) return;

  if (/^\/panel(?:@\w+)?(?:\s|$)/.test(message.text)) {
    userStates.delete(ownerId);
    await showPanel(message.chat.id);
    return;
  }

  if (/^\/cancel(?:@\w+)?(?:\s|$)/.test(message.text)) {
    userStates.delete(ownerId);
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "عملیات لغو شد.",
      reply_markup: { remove_keyboard: true }
    });
    return;
  }

  if (userStates.get(ownerId) === "awaiting_post") {
    const text = message.text.trim();
    if (!text) return;
    userStates.set(ownerId, "confirm_post");
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: `پیش‌نمایش پست:\n\n${text}\n\nبرای انتشار، /publish را بزن. برای لغو /cancel.`
    });
    userStates.set(ownerId, { status: "confirm_post", text });
    return;
  }

  if (message.text === "/publish" && userStates.get(ownerId)?.status === "confirm_post") {
    const draft = userStates.get(ownerId);
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "در حال ارسال پست به کانال..."
    });
    await telegram("sendMessage", { chat_id: channel, text: draft.text });
    userStates.delete(ownerId);
    await telegram("sendMessage", {
      chat_id: message.chat.id,
      text: "✅ پست با موفقیت در کانال منتشر شد."
    });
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
  try {
    await telegram("setWebhook", {
      url: `${externalUrl}${webhookPath}`,
      secret_token: webhookSecret,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false
    });
    console.log("Telegram webhook configured.");
  } catch (error) {
    console.error("Webhook setup failed:", error.message);
  }
});

process.once("SIGTERM", () => server.close(() => process.exit(0)));
process.once("SIGINT", () => server.close(() => process.exit(0)));
