# Barcode Club Telegram Bot

A small Telegram bot for Barcode Club. It replies to `/start` with a welcome message and the user's Telegram chat ID.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Set `BOT_TOKEN` as an environment variable.
4. Set `OWNER_TELEGRAM_ID` to the numeric Telegram user ID of the account that should control the bot (for the new setup, account 905). This is not the phone number. If omitted, the existing configured ID is used temporarily.
5. Set `RENDER_EXTERNAL_URL` and `WEBHOOK_SECRET` as described in the deployment environment.
6. Optionally set `OPENAI_API_KEY` to enable AI-assisted Persian captions.
7. Run `npm start`.

## Deploy on Railway

Create a Railway service from this GitHub repository and add `BOT_TOKEN` under the service's Variables. Railway runs `npm start` automatically.

**Security:** Never commit your Telegram bot token, a `.env` file, or any credentials to GitHub.
