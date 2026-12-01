import { getClothes } from '../utils/storage';
import { getSettings } from '../db/settings';
import { getAiApiKey } from '../utils/secrets';
import { buildPrompt, parseOutfit } from './outfitPrompt';
import { AiError, callGemini, callOpenAI } from './aiClients';
import { requestOutfit } from './wearcastApi';
import { pickLocalOutfit } from './localOutfit';
import { hasBuiltInService, OUTFIT_DEADLINE_MS } from '../config';


export async function suggestOutfit({ weather, occasion, previousItemIds = [] }) {
  if (!weather) throw new AiError('NO_WEATHER');

  const clothes = await getClothes();
  const items = clothes.filter((c) => c.status === 'Clean'); //laundry items are never suggested
  if (items.length === 0) throw new AiError('NO_CLOTHES');

  const settings = await getSettings();
  const ownKey = await getAiApiKey(settings.aiProvider);
  const base = { occasion, createdAt: Date.now() };

  const quickPick = (code) => ({
    ...pickLocalOutfit({ weather, occasion, items, previousItemIds }),
    ...base,
    provider: 'Quick pick',
    fallback: code,
  });


  if (!ownKey && !hasBuiltInService()) return quickPick('NO_KEY');

  const deadline = Date.now() + OUTFIT_DEADLINE_MS;
  try {
    let text;
    let provider;
    if (ownKey) {
      const prompt = buildPrompt({ weather, occasion, items, previousItemIds });
      provider = settings.aiProvider;
      text =
        provider === 'OpenAI'
          ? await callOpenAI(prompt, ownKey, deadline)
          : await callGemini(prompt, ownKey, deadline);
    } else {
      ({ text, provider } = await requestOutfit(
        { weather, occasion, items, previousItemIds },
        Math.max(1000, deadline - Date.now())
      ));
    }

    const outfit = parseOutfit(text, items);
    if (!outfit) throw new AiError('BAD_RESPONSE');
    return { ...outfit, ...base, provider };
  } catch (e) {
    const code = e?.code || 'SERVER';
    console.warn(`AI outfit failed (${code}${e?.detail ? `: ${e.detail}` : ''}), using a quick pick instead`);
    return quickPick(code); 
  }
}
