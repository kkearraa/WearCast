import * as SecureStore from 'expo-secure-store';
import { WEARCAST_API_URL, WEARCAST_APP_TOKEN } from '../config';

// Talks to the WearCast server (see /server). Errors carry the same codes as aiClients.js,
// so the screens show the same messages whichever path is used.

const DEVICE_KEY = 'wearcast_device_id';
let deviceId = null;

// A random id made on first launch. The server uses it to rate-limit one phone, not everyone.
async function getDeviceId() {
  if (deviceId) return deviceId;
  try {
    deviceId = await SecureStore.getItemAsync(DEVICE_KEY);
  } catch {}
  if (!deviceId) {
    deviceId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      await SecureStore.setItemAsync(DEVICE_KEY, deviceId);
    } catch {}
  }
  return deviceId;
}

export class ApiError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
  }
}

async function request(path, { method = 'GET', body, timeoutMs }) {
  const controller = new AbortController();
  let timedOut = false;
  const started = Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response;
  try {
    response = await fetch(`${WEARCAST_API_URL.replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-wearcast-device': await getDeviceId(),
        ...(WEARCAST_APP_TOKEN ? { 'x-wearcast-token': WEARCAST_APP_TOKEN } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.warn(
      timedOut
        ? `WearCast API ${path} timed out after ${seconds} s`
        : `WearCast API ${path} failed after ${seconds} s: ${e?.message}`
    );
    throw new ApiError(timedOut ? 'TIMEOUT' : 'OFFLINE');
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {}
  if (response.ok) return data;

  const code = data?.error || 'SERVER';
  console.warn(`WearCast API ${path} answered HTTP ${response.status} (${code})`);
  throw new ApiError(['RATE_LIMIT', 'TIMEOUT'].includes(code) ? code : 'SERVER', `HTTP ${response.status}`);
}

// Returns the AI's raw text; the app checks it with parseOutfit() exactly as before.
export async function requestOutfit({ weather, occasion, items, previousItemIds }, timeoutMs) {
  const data = await request('/outfit', {
    method: 'POST',
    timeoutMs,
    body: {
      weather: { current: weather.current },
      occasion,
      previousItemIds,
      items: items.map((i) => ({
        id: i.id,
        name: i.name,
        category: i.category,
        formality: i.formality,
        seasons: i.seasons,
      })),
    },
  });
  if (!data?.text) throw new ApiError('BAD_RESPONSE');
  return { text: data.text, provider: data.provider || 'AI' };
}

// Returns the two raw OpenWeatherMap answers; weather.js turns them into the app's format.
export async function requestWeather(lat, lon) {
  const data = await request(`/weather?lat=${lat}&lon=${lon}`, { timeoutMs: 12000 });
  if (!data?.current || !data?.forecast) throw new ApiError('SERVER');
  return data;
}
