// Where the app finds the WearCast API (the small server in the /server folder that holds
// your Gemini and OpenWeatherMap keys). With it set, users never need their own keys.
//
// After "npx wrangler deploy" prints your address, paste it below, e.g.
//   'https://wearcast-api.alex.workers.dev'
// Leave it empty to keep the old behaviour: every user pastes their own keys in Settings.
export const WEARCAST_API_URL = '';

// Optional: must match the APP_TOKEN secret on the server. It only stops casual misuse
// (anything inside an app can be read), so the server's rate limits are the real protection.
export const WEARCAST_APP_TOKEN = '';

export const hasBuiltInService = () => /^https:\/\//.test(WEARCAST_API_URL);

// Time limits. The user never waits longer than OUTFIT_DEADLINE_MS for the AI:
// after that the app shows a quick pick from the closet instead.
export const OUTFIT_DEADLINE_MS = 20000;
export const AI_CALL_TIMEOUT_MS = 10000; // one direct call to Gemini/OpenAI (own key)
