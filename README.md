# Barcode Club Telegram Bot

A small Telegram bot for Barcode Club. It replies to `/start` with a welcome message and the user's Telegram chat ID.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Set the bot token as an environment variable named `BOT_TOKEN`.
4. Run `npm start`.

## Deploy on Railway

Create a Railway service from this GitHub repository and add `BOT_TOKEN` under the service's Variables. Railway runs `npm start` automatically.

**Security:** Never commit your Telegram bot token, a `.env` file, or any credentials to GitHub.
