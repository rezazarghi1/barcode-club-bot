const TelegramBot = require("node-telegram-bot-api");

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("Missing BOT_TOKEN environment variable.");
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });

bot.onText(/^\/start(?:@\w+)?$/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    await bot.sendMessage(
      chatId,
      `سلام! ربات بارکد کلاب فعاله.
شناسه شما: ${chatId}`
    );
  } catch (error) {
    console.error("Failed to send /start reply:", error.message);
  }
});

bot.on("polling_error", (error) => {
  console.error("Telegram polling error:", error.message);
});

const shutdown = () => {
  console.log("Stopping Telegram bot...");
  bot.stopPolling().finally(() => process.exit(0));
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("Barcode Club Bot is running.");
