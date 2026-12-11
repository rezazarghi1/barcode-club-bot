const http = require("node:http");

const token = process.env.BOT_TOKEN;
const port = Number(process.env.PORT || 3000);
const externalUrl = process.env.RENDER_EXTERNAL_URL;
const webhookSecret = process.env.WEBHOOK_SECRET;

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

async function handleUpdate(update) {
  const message = update.message;
  if (!message || typeof message.text !== "string") return;
  if (/^\/start(?:@\w+)?(?:\s|$)/.test(message.text)) {
    const chatId = message.chat.id;
    await telegram("sendMessage", {
      chat_id: chatId,
      text: `سلام! ربات بارکد کلاب فعاله.\nشناسه شما: ${chatId}`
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
      allowed_updates: ["message"],
      drop_pending_updates: false
    });
    console.log("Telegram webhook configured.");
  } catch (error) {
    console.error("Webhook setup failed:", error.message);
  }
});

process.once("SIGTERM", () => server.close(() => process.exit(0)));
process.once("SIGINT", () => server.close(() => process.exit(0)));
