// A quick outfit picked on the phone, with no AI and no internet.
// Used when the AI is slow or unavailable, so the user always gets an outfit.
// Pure function: easy to test, never fails as long as there is at least one clean item.

const ORDER = ['Outerwear', 'Tops', 'Bottoms', 'Shoes'];

const SEASON_BY_MONTH = [
  'Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer',
  'Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter',
];

// Rough "how warm should the clothes be" from the feels-like temperature.
function warmthNeed(feelsLike) {
  if (feelsLike <= 5) return 'cold';
  if (feelsLike <= 14) return 'cool';
  if (feelsLike <= 22) return 'mild';
  return 'hot';
}

const SEASONS_FOR_NEED = {
  cold: ['Winter', 'Autumn'],
  cool: ['Autumn', 'Spring', 'Winter'],
  mild: ['Spring', 'Autumn', 'Summer'],
  hot: ['Summer', 'Spring'],
};

const has = (item, words) => words.some((w) => item.name.toLowerCase().includes(w));
const RAIN_WORDS = ['rain', 'waterproof', 'boot', 'shell', 'parka', 'trench'];
const WARM_WORDS = ['coat', 'puffer', 'down', 'wool', 'parka', 'jacket', 'sweater', 'hoodie', 'fleece', 'boot'];
const LIGHT_WORDS = ['t-shirt', 'tee', 'tank', 'short', 'linen', 'sandal', 'dress'];

export function pickLocalOutfit({ weather, occasion, items, previousItemIds = [], random = Math.random }) {
  const c = weather.current;
  const feels = typeof c.feelsLike === 'number' ? c.feelsLike : c.temp;
  const need = warmthNeed(feels);
  const rainy = (c.precipChance || 0) >= 40 || (c.rainMm || 0) > 0;
  const windy = (c.windKmh || 0) >= 30;
  const month = SEASON_BY_MONTH[new Date().getMonth()];
  const wantOuterwear = need === 'cold' || need === 'cool' || rainy || windy;

  const score = (item) => {
    let s = random() * 2; // a little variety between tries
    const formality = item.formality || 'Casual';
    if (formality === occasion) s += 6;
    else if (occasion === 'Formal' && formality === 'Gym') s -= 6;
    else if (occasion === 'Gym' && formality === 'Formal') s -= 6;

    const seasons = item.seasons && item.seasons.length ? item.seasons : null;
    if (!seasons) s += 1; // "any season"
    else {
      if (seasons.some((x) => SEASONS_FOR_NEED[need].includes(x))) s += 3;
      if (seasons.includes(month)) s += 1;
    }

    if (rainy && has(item, RAIN_WORDS)) s += 5;
    if ((need === 'cold' || need === 'cool') && has(item, WARM_WORDS)) s += 2;
    if ((need === 'cold' || need === 'cool') && has(item, LIGHT_WORDS)) s -= 3;
    if (need === 'hot' && has(item, WARM_WORDS)) s -= 4;
    if (need === 'hot' && has(item, LIGHT_WORDS)) s += 2;

    if (previousItemIds.includes(item.id)) s -= 4; // prefer something different on "try again"
    return s;
  };

  const pieces = [];
  for (const category of ORDER) {
    if (category === 'Outerwear' && !wantOuterwear) continue;
    const candidates = items.filter((i) => i.category === category);
    if (candidates.length === 0) continue;
    const best = candidates
      .map((item) => ({ item, s: score(item) }))
      .sort((a, b) => b.s - a.s)[0].item;
    pieces.push({ item: best, reason: reasonFor(category, { need, rainy, windy, occasion }) });
  }
  if (pieces.length === 0 && items.length) {
    pieces.push({ item: items[0], reason: '' });
  }

  return { pieces, tip: tipFor({ c, need, rainy, windy }) };
}

function reasonFor(category, { need, rainy, windy, occasion }) {
  if (category === 'Outerwear') {
    if (rainy) return 'Keeps you dry if it rains';
    if (windy) return 'Blocks the wind';
    return 'An extra layer for the cool air';
  }
  if (category === 'Shoes' && rainy) return 'Better for wet streets';
  if (category === 'Tops') return need === 'hot' ? 'Light and cool for the heat' : `Fits a ${occasion.toLowerCase()} day`;
  if (category === 'Bottoms') return need === 'cold' ? 'Warm enough for today' : 'Goes with the rest of the outfit';
  return '';
}

// No temperature numbers here, so the text is right in both °C and °F.
function tipFor({ c, need, rainy, windy }) {
  let tip = {
    cold: 'It feels cold out, so this outfit keeps you warm.',
    cool: 'It is cool today, so a layer helps.',
    mild: 'Mild weather today, so a comfortable everyday outfit works.',
    hot: 'It is hot today, so this keeps it light.',
  }[need];
  if (rainy) tip += ` Rain chance is ${c.precipChance}%, so plan for wet weather.`;
  else if (windy) tip += ' It is windy today.';
  return tip;
}
