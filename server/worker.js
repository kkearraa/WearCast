// WearCast API – a tiny Cloudflare Worker that holds YOUR API keys,
// so app users never have to create or paste a key.
//
//   POST /outfit   body: { weather, occasion, items, previousItemIds }  ->  { text, provider }
//   GET  /weather?lat=..&lon=..                                        ->  { current, forecast }
//   GET  /health                                                       ->  { ok: true }
//
// Keys are stored as Cloudflare secrets (never in this file):
//   GEMINI_API_KEY   (required for outfits)
//   OPENAI_API_KEY   (optional – used automatically if Gemini fails)
//   WEATHER_API_KEY  (OpenWeatherMap, required for weather)
//   APP_TOKEN        (optional – must match WEARCAST_APP_TOKEN in the app's src/config.js)
//
// The prompt is built HERE from structured data, so nobody can use your key
// as a free general-purpose chatbot: the server only ever asks for outfits.

import { buildPrompt } from '../src/services/outfitPrompt.js';

const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest'];
const OPENAI_MODELS = ['gpt-6-luna', 'gpt-4o-mini'];

const PER_CALL_MS = 8000; // one AI call may take at most 8 s
const TOTAL_MS = 16000; // the whole /outfit request at most 16 s (the app waits 20 s)

const MAX_ITEMS = 300;
const CATEGORIES = ['Tops', 'Bottoms', 'Shoes', 'Outerwear'];
const OCCASIONS = ['Casual', 'Formal', 'Gym'];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    if (url.pathname === '/health') return json({ ok: true });

    if (env.APP_TOKEN && request.headers.get('x-wearcast-token') !== env.APP_TOKEN) {
      return json({ error: 'FORBIDDEN' }, 403);
    }

    // Per-device limit (the app sends a random id it created on first launch).
    const device = (request.headers.get('x-wearcast-device') || 'unknown').slice(0, 64);
    try {
      if (url.pathname === '/outfit' && env.OUTFIT_LIMITER) {
        const { success } = await env.OUTFIT_LIMITER.limit({ key: device });
        if (!success) return json({ error: 'RATE_LIMIT' }, 429);
      }
      if (url.pathname === '/weather' && env.WEATHER_LIMITER) {
        const { success } = await env.WEATHER_LIMITER.limit({ key: device });
        if (!success) return json({ error: 'RATE_LIMIT' }, 429);
      }
    } catch (e) {
      // If the limiter is unavailable, carry on rather than break the app.
    }

    try {
      if (url.pathname === '/outfit' && request.method === 'POST') return await outfit(request, env);
      if (url.pathname === '/weather' && request.method === 'GET') return await weather(url, env, ctx);
      return json({ error: 'NOT_FOUND' }, 404);
    } catch (e) {
      console.error('Unhandled error', e?.stack || e);
      return json({ error: 'SERVER' }, 500);
    }
  },
};

// ---------- /outfit ----------

async function outfit(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'BAD_REQUEST' }, 400);
  }

  const input = cleanInput(body);
  if (!input) return json({ error: 'BAD_REQUEST' }, 400);

  const prompt = buildPrompt(input);
  const deadline = Date.now() + TOTAL_MS;
  let lastCode = 'SERVER';

  if (env.GEMINI_API_KEY) {
    for (const model of GEMINI_MODELS) {
      if (deadline - Date.now() < 2000) break;
      const r = await gemini(model, prompt, env.GEMINI_API_KEY, deadline);
      if (r.text) return json({ text: r.text, provider: 'Gemini' });
      lastCode = r.code;
      console.warn(`Gemini ${model} failed: ${r.code} ${r.detail || ''}`);
    }
  }
  if (env.OPENAI_API_KEY) {
    for (const model of OPENAI_MODELS) {
      if (deadline - Date.now() < 2000) break;
      const r = await openai(model, prompt, env.OPENAI_API_KEY, deadline);
      if (r.text) return json({ text: r.text, provider: 'OpenAI' });
      lastCode = r.code;
      console.warn(`OpenAI ${model} failed: ${r.code} ${r.detail || ''}`);
    }
  }
  // The app turns any of these into a quick pick from the closet, so users still get an outfit.
  return json({ error: lastCode }, lastCode === 'TIMEOUT' ? 504 : 502);
}

// Accept only what an outfit needs, with size limits.
function cleanInput(body) {
  if (!body || typeof body !== 'object') return null;
  const w = body.weather?.current;
  if (!w || typeof w.temp !== 'number') return null;

  const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  const cleanItems = items
    .map((it) => ({
      id: str(it?.id, 64),
      name: str(it?.name, 60),
      category: CATEGORIES.includes(it?.category) ? it.category : null,
      formality: str(it?.formality, 20) || 'Casual',
      seasons: Array.isArray(it?.seasons) ? it.seasons.slice(0, 4).map((s) => str(s, 12)) : [],
    }))
    .filter((it) => it.id && it.name && it.category);
  if (cleanItems.length === 0) return null;

  return {
    weather: {
      current: {
        temp: num(w.temp),
        feelsLike: num(w.feelsLike, num(w.temp)),
        low: num(w.low, num(w.temp)),
        high: num(w.high, num(w.temp)),
        precipChance: num(w.precipChance),
        windKmh: num(w.windKmh),
        humidity: num(w.humidity),
        description: str(w.description, 40),
      },
    },
    occasion: OCCASIONS.includes(body.occasion) ? body.occasion : 'Casual',
    items: cleanItems,
    previousItemIds: Array.isArray(body.previousItemIds)
      ? body.previousItemIds.slice(0, 10).map((id) => str(id, 64))
      : [],
  };
}

async function gemini(model, prompt, key, deadline) {
  const thinking = /^gemini-2\.5/.test(model)
    ? { thinkingBudget: 0 }
    : { thinkingLevel: 'minimal' };
  const makeBody = (withThinking) => ({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.8,
      maxOutputTokens: 2048,
      ...(withThinking ? { thinkingConfig: thinking } : {}),
    },
  });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const headers = { 'x-goog-api-key': key };

  let r = await post(url, headers, makeBody(true), deadline);
  if (r.status === 400) r = await post(url, headers, makeBody(false), deadline); // thinking setting rejected
  if (r.code) return r;
  if (!r.ok) return { code: r.status === 429 ? 'RATE_LIMIT' : 'SERVER', detail: `HTTP ${r.status}` };

  const parts = r.data?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  return text ? { text } : { code: 'BAD_RESPONSE' };
}

async function openai(model, prompt, key, deadline) {
  const makeBody = (fast) => ({
    model,
    messages: [{ role: 'user', content: prompt }],
    response_format: { type: 'json_object' },
    ...(fast ? (/^gpt-4/.test(model) ? { temperature: 0.8 } : { reasoning_effort: 'none' }) : {}),
  });
  const url = 'https://api.openai.com/v1/chat/completions';
  const headers = { Authorization: `Bearer ${key}` };

  let r = await post(url, headers, makeBody(true), deadline);
  if (r.status === 400 && r.data?.error?.param && r.data.error.param !== 'model') {
    r = await post(url, headers, makeBody(false), deadline);
  }
  if (r.code) return r;
  if (!r.ok) return { code: r.status === 429 ? 'RATE_LIMIT' : 'SERVER', detail: `HTTP ${r.status}` };

  const text = r.data?.choices?.[0]?.message?.content;
  return text ? { text } : { code: 'BAD_RESPONSE' };
}

// POST with a time limit: the smaller of PER_CALL_MS and the time left before the deadline.
async function post(url, headers, body, deadline) {
  const ms = Math.min(PER_CALL_MS, deadline - Date.now());
  if (ms < 1000) return { code: 'TIMEOUT' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {}
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { code: e?.name === 'AbortError' ? 'TIMEOUT' : 'SERVER', detail: String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- /weather ----------

async function weather(url, env, ctx) {
  if (!env.WEATHER_API_KEY) return json({ error: 'SERVER' }, 500);
  const lat = Number(url.searchParams.get('lat'));
  const lon = Number(url.searchParams.get('lon'));
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return json({ error: 'BAD_REQUEST' }, 400);
  }

  // Round to ~1 km so nearby users share a cached answer (also hides exact positions in logs).
  const rlat = lat.toFixed(2);
  const rlon = lon.toFixed(2);

  // Note: Cloudflare only keeps this cache on a custom domain; on *.workers.dev it is skipped.
  const cache = caches.default;
  const cacheKey = new Request(`https://wearcast-cache/weather?lat=${rlat}&lon=${rlon}`);
  const hit = await cache.match(cacheKey);
  if (hit) return withCors(hit);

  const q = `lat=${rlat}&lon=${rlon}&units=metric&appid=${encodeURIComponent(env.WEATHER_API_KEY)}`;
  const base = 'https://api.openweathermap.org/data/2.5';
  const get = async (path) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${base}/${path}`, { signal: controller.signal });
      return { status: res.status, data: res.ok ? await res.json() : null };
    } catch {
      return { status: 0, data: null };
    } finally {
      clearTimeout(timer);
    }
  };

  const [current, forecast] = await Promise.all([get(`weather?${q}`), get(`forecast?${q}&cnt=9`)]);
  if (!current.data || !forecast.data) {
    const status = current.status === 429 || forecast.status === 429 ? 429 : 502;
    return json({ error: status === 429 ? 'RATE_LIMIT' : 'SERVER' }, status);
  }

  const response = json({ current: current.data, forecast: forecast.data }, 200, {
    'Cache-Control': 'public, max-age=600', // 10 minutes
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

// ---------- helpers ----------

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-wearcast-token, x-wearcast-device',
  };
}

function withCors(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(cors())) r.headers.set(k, v);
  return r;
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors(), ...extra },
  });
}
