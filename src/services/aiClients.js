export class AiError extends Error {
  constructor(code, detail = '') {
    super(code);
    this.code = code;
    this.detail = detail; 
  }
}

import { OUTFIT_DEADLINE_MS, AI_CALL_TIMEOUT_MS } from '../config';

const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.6-flash', 'gemini-2.5-flash'];
const OPENAI_MODELS = ['gpt-6-luna', 'gpt-4o-mini'];

function poster(deadline) {
  return (url, headers, body) => {
    const ms = Math.min(AI_CALL_TIMEOUT_MS, deadline - Date.now());
    if (ms < 1500) throw new AiError('TIMEOUT', 'no time left');
    return send(url, { method: 'POST', headers, body, timeoutMs: ms });
  };
}
const get = (url, headers) => send(url, { method: 'GET', headers, timeoutMs: 15000 });

async function send(url, { method, headers, body, timeoutMs }) {
  const controller = new AbortController();
  let timedOut = false; 
  const started = Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const where = url.replace(/^https:\/\/[^/]+/, '').replace(/\?.*$/, '');
    console.warn(
      timedOut
        ? `AI request timed out after ${seconds} s (${where})`
        : `AI request failed after ${seconds} s (${where}): ${e?.name} ${e?.message}`
    );
    
    throw new AiError(timedOut ? 'TIMEOUT' : 'OFFLINE', `${e?.name || 'Error'}: ${e?.message || ''}`.trim());
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorMessage(data) {
  return String(data?.error?.message || '');
}

function thinkingFor(model) {
  if (/^gemini-2\.5/.test(model)) return { thinkingConfig: { thinkingBudget: 0 } };

  return { thinkingConfig: { thinkingLevel: 'minimal' } };
}

export async function callGemini(prompt, apiKey, deadline = Date.now() + OUTFIT_DEADLINE_MS) {
  const post = poster(deadline);

  const makeBody = (model, fast) => ({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.8,
      maxOutputTokens: 2048, 
      ...(fast ? thinkingFor(model) : {}),
    },
  });

  const isKeyProblem = (status, message) =>
    status === 401 ||
    /api key not valid|api_key_invalid|api key expired/i.test(message) ||
    (status === 403 && /api key|permission_denied.*key/i.test(message));

  let lastError = new AiError('SERVER');
  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const headers = { 'x-goog-api-key': apiKey };


    let response;
    try {
      response = await post(url, headers, makeBody(model, true));
    } catch (e) {
      if (e?.code !== 'TIMEOUT') throw e;
      lastError = e;
      continue;
    }
    let data = await readJson(response);

    if (response.status === 400 && !isKeyProblem(response.status, errorMessage(data))) {
      console.warn(`Gemini ${model} rejected the thinking setting, retrying without it: ${errorMessage(data).slice(0, 120)}`);
      response = await post(url, headers, makeBody(model, false));
      data = await readJson(response);
    }

    if (response.ok) {
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('');
      if (!text) throw new AiError('BAD_RESPONSE');
      return text;
    }

    const message = errorMessage(data);
    if (isKeyProblem(response.status, message)) throw new AiError('BAD_KEY');
    if (response.status === 429) throw new AiError('RATE_LIMIT');
    if (response.status === 404 || response.status === 403 || response.status >= 500) {
      console.warn(`Gemini ${model} not usable (HTTP ${response.status}), trying the next model`);
      lastError = new AiError('SERVER', `HTTP ${response.status} on ${model}`); // try the next model
      continue;
    }
    throw new AiError('SERVER', `HTTP ${response.status}: ${message.slice(0, 120)}`);
  }
  throw lastError;
}

export async function callOpenAI(prompt, apiKey, deadline = Date.now() + OUTFIT_DEADLINE_MS) {
  const post = poster(deadline);
  const url = 'https://api.openai.com/v1/chat/completions';
  const headers = { Authorization: `Bearer ${apiKey}` };
  
  const makeBody = (model, fast) => ({
    model,
    messages: [{ role: 'user', content: prompt }],
    response_format: { type: 'json_object' },
    ...(fast ? (/^gpt-4/.test(model) ? { temperature: 0.8 } : { reasoning_effort: 'none' }) : {}),
  });

  let lastError = new AiError('SERVER');
  for (const model of OPENAI_MODELS) {
    let response;
    try {
      response = await post(url, headers, makeBody(model, true));
    } catch (e) {
      if (e?.code !== 'TIMEOUT') throw e;
      lastError = e;
      continue;
    }
    let data = await readJson(response);
    if (response.status === 400 && data?.error?.param && data.error.param !== 'model') {
      response = await post(url, headers, makeBody(model, false));
      data = await readJson(response);
    }

    if (response.ok) {
      const text = data?.choices?.[0]?.message?.content;
      if (!text) throw new AiError('BAD_RESPONSE');
      return text;
    }

    const code = String(data?.error?.code || '');
    const message = errorMessage(data);
    if (response.status === 401) throw new AiError('BAD_KEY', message.slice(0, 120));
    if (code === 'insufficient_quota' || /exceeded your current quota|billing/i.test(message)) {
      throw new AiError('NO_CREDIT', message.slice(0, 120));
    }
    if (response.status === 429) throw new AiError('RATE_LIMIT');
    if (code === 'unsupported_country_region_territory') throw new AiError('REGION', message.slice(0, 120));
  
    if (response.status === 404 || response.status === 403 || code === 'model_not_found' || response.status >= 500) {
      lastError = new AiError('SERVER', `HTTP ${response.status} on ${model}${message ? `: ${message.slice(0, 80)}` : ''}`);
      continue;
    }
    throw new AiError('SERVER', `HTTP ${response.status}: ${message.slice(0, 120)}`);
  }
  throw lastError;
}

export async function checkAiKey(provider, apiKey) {
  const isOpenAI = provider === 'OpenAI';
  const response = await get(
    isOpenAI ? 'https://api.openai.com/v1/models' : 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
    isOpenAI ? { Authorization: `Bearer ${apiKey}` } : { 'x-goog-api-key': apiKey }
  );
  if (response.ok) return true;
  const data = await readJson(response);
  if (response.status === 401 || response.status === 403 || /api key not valid|api_key_invalid/i.test(errorMessage(data))) {
    throw new AiError('BAD_KEY');
  }
  if (response.status === 429) throw new AiError('RATE_LIMIT');
  throw new AiError('SERVER');
}
