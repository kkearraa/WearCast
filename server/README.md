# WearCast API (Cloudflare Worker)

A small server that keeps **your** Gemini and OpenWeatherMap keys secret, so people who
download WearCast never have to create or paste a key. Cloudflare's free plan is enough
for a new app.

## One-time setup (about 15 minutes)

1. Create a free account at https://dash.cloudflare.com/sign-up
2. Open a terminal **in this `server` folder** and sign in:

   ```
   npx wrangler login
   ```

3. Store your keys as secrets. Each command asks you to paste the key; it is never saved in a file.

   ```
   npx wrangler secret put GEMINI_API_KEY      # from aistudio.google.com
   npx wrangler secret put WEATHER_API_KEY     # from openweathermap.org
   npx wrangler secret put OPENAI_API_KEY      # optional: backup if Gemini fails
   npx wrangler secret put APP_TOKEN           # optional: any long random text
   ```

   (The first `secret put` may ask to create the worker. Answer yes.)

4. Publish it:

   ```
   npx wrangler deploy
   ```

   It prints an address like `https://wearcast-api.yourname.workers.dev`.

5. Check it works: open `https://wearcast-api.yourname.workers.dev/health` in a browser.
   You should see `{"ok":true}`.

6. In the app, open `src/config.js` and paste the address into `WEARCAST_API_URL`.
   If you set `APP_TOKEN`, put the same text in `WEARCAST_APP_TOKEN`.
   Restart Expo (`npx expo start -c`). Settings now says "Ready to use".

## Costs and limits

- Each phone may ask for 10 outfits and 20 weather updates per minute (change in `wrangler.toml`).
- Gemini's free tier has daily limits. When the app grows, turn on billing in Google AI Studio
  and set a monthly budget alert there.
- Watch usage in the Cloudflare dashboard > Workers > wearcast-api.

## Updating

Change `worker.js` (or the prompt in `../src/services/outfitPrompt.js`, which the server reuses),
then run `npx wrangler deploy` again. Users get the change instantly, with no app update.

## Logs

`npx wrangler tail` shows live logs, including which AI model failed and why.
