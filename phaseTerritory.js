/**
 * DHA Karachi phase rings, traced from OpenStreetMap administrative boundaries
 * (© OpenStreetMap contributors). A listing pin is one point per area name,
 * placed inside the ring that area belongs to. Search uses the written phase
 * when the message states one. Otherwise it uses these rings.
 *
 * Phase 7 Extension is its own ring and is searched as phase 7.
 */
const fs = require('fs');
const path = require('path');

const POLYGON_FILE = path.join(__dirname, 'data', 'dhaPhasePolygons.geojson');

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

/** Places whose map pin was checked against the rings. Longitude, latitude. */
const KNOWN_PINS = {
  'ittehad commercial': [67.07367, 24.80159],
  rahat: [67.07068, 24.80948],
  bukhari: [67.06334, 24.79466],
  muslim: [67.06416, 24.79003],
  badar: [67.04553, 24.79852],
  tauheed: [67.03761, 24.80851],
  khadda: [67.04995, 24.81348],
  jami: [67.07132, 24.83003],
  jamia: [67.07132, 24.83003],
  tariq: [67.07782, 24.82301],
  qasim: [67.06647, 24.78668],
  badban: [67.0607524, 24.8142491],
  seher: [67.07097, 24.81476],
  'khayaban e ittehad': [67.0770353, 24.8071952],
  'khayaban e seher': [67.0601608, 24.8053278],
  'khayaban e tariq': [67.0680598, 24.789932],
  shaheen: [67.0701726, 24.7943319],
  muhafiz: [67.0635346, 24.7984084],
  iqbal: [67.06887, 24.7796495],
  khalid: [67.0703116, 24.7763369],
  'khayaban e khalid': [67.0703116, 24.7763369],
  'aa beachfront': [67.0750403, 24.7512343],
  'hmr waterfront': [67.0750403, 24.7512343]
};

/**
 * One phase, or two when the name is used in more than one phase.
 * pinKey is the ring the saved point sits in.
 */
const PLACES = [
  { stem: 'aa beachfront', numbers: [8], pinKey: '8' },
  { stem: 'hmr waterfront', numbers: [8], pinKey: '8' },
  { stem: 'ittehad commercial', numbers: [6], pinKey: '6' },
  { stem: 'a market', numbers: [2], pinKey: '2' },
  { stem: 'b market', numbers: [2], pinKey: '2' },
  { stem: 'shamsheer', numbers: [5], pinKey: '5' },
  { stem: 'shaheen', numbers: [6], pinKey: '6' },
  { stem: 'muhafiz', numbers: [6], pinKey: '6' },
  { stem: 'badar', numbers: [5], pinKey: '5' },
  { stem: 'tauheed', numbers: [5], pinKey: '5' },
  { stem: 'saba', numbers: [5], pinKey: '5' },
  { stem: 'khadda', numbers: [5], pinKey: '5' },
  { stem: 'stadium', numbers: [5], pinKey: '5' },
  { stem: 'beach avenue', numbers: [8], pinKey: '8' },
  { stem: 'beach street', numbers: [8], pinKey: '8' },
  { stem: 'emaar', numbers: [8], pinKey: '8' },
  { stem: 'oceanfront', numbers: [8], pinKey: '8' },
  { stem: 'creek vista', numbers: [8], pinKey: '8' },
  { stem: 'coastal', numbers: [8], pinKey: '8' },
  { stem: 'rahat', numbers: [6], pinKey: '6' },
  { stem: 'bukhari', numbers: [6], pinKey: '6' },
  { stem: 'nishat', numbers: [6], pinKey: '6' },
  { stem: 'hilal', numbers: [6], pinKey: '6' },
  { stem: 'shahbaz', numbers: [6], pinKey: '6' },
  { stem: 'shehbaz', numbers: [6], pinKey: '6' },
  { stem: 'muslim', numbers: [6], pinKey: '6' },
  { stem: 'ghazi', numbers: [6], pinKey: '6' },
  { stem: 'seher', numbers: [6, 7], pinKey: '7' },
  { stem: 'iqbal', numbers: [8], pinKey: '8' },
  { stem: 'jamia', numbers: [7], pinKey: '7' },
  { stem: 'jami', numbers: [7], pinKey: '7' },
  { stem: 'saadi', numbers: [7], pinKey: '7' },
  { stem: 'badban', numbers: [5], pinKey: '5' },
  { stem: 'abbasi', numbers: [7], pinKey: '7e' },
  { stem: 'tariq', numbers: [7], pinKey: '7e' },
  { stem: 'ayubia', numbers: [7], pinKey: '7e' },
  { stem: 'burma', numbers: [1], pinKey: '1' },
  { stem: 'murtaza', numbers: [8], pinKey: '8' },
  { stem: 'sahil', numbers: [8], pinKey: '8' },
  { stem: 'tipu', numbers: [8], pinKey: '8' },
  { stem: 'zulfiqar', numbers: [8], pinKey: '8' },
  { stem: 'arafat', numbers: [8], pinKey: '8' },
  { stem: 'peninsula', numbers: [8], pinKey: '8' },
  { stem: 'qasim', numbers: [8], pinKey: '8' }
];

const features = JSON.parse(fs.readFileSync(POLYGON_FILE, 'utf8')).features;
const rings = new Map();
for (const feature of features) {
  const key = feature.properties.phase_key;
  const geom = feature.geometry;
  const list = geom.type === 'Polygon' ? [geom.coordinates[0]] : geom.coordinates.map((poly) => poly[0]);
  rings.set(key, list);
}

const learnedPins = new Map();
let postgisReadyFlag = false;

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(toheed|touheed|tuheed)\b/g, 'tauheed')
    .replace(/\b(bader|badr)\b/g, 'badar')
    .replace(/\b(?:panasula|panansula|paninsula|penisula|peninsulla)\b/g, 'peninsula')
    .replace(/\bsahlil\b/g, 'sahil')
    .replace(/\bbeech\s+avenue\b/g, 'beach avenue')
    .replace(/\b(?:khadda|khada)\s+market\b/g, 'khadda')
    .replace(/\bstadium\s+comm(?:ercial)?\b/g, 'khadda')
    .replace(/\b(?:delton|dalton)(?:\s+commercial)?\b/g, 'khadda')
    .replace(/\bkhada\b/g, 'khadda')
    .replace(/\b(sehar|sahar)\b/g, 'seher')
    .replace(/\b(bukahri|bokari|bokhari|bokhari)\b/g, 'bukhari')
    .replace(/\b(itthad|ittihad|itihad|ittehaad)\b/g, 'ittehad')
    .replace(/\bittehad\s+com\b/g, 'ittehad commercial')
    .replace(/\bsaher\b/g, 'seher')
    .replace(/\b(ayobia|ayoubi)\b/g, 'ayubia')
    .replace(/\b(zulfqar|zuliqar)\b/g, 'zulfiqar')
    .replace(/\b(ayoubia|ayyubia)\b/g, 'ayubia')
    .replace(/\b(?:almurtaza|almurtuza|murtuza)\b/g, 'murtaza')
    .replace(/\bal\s+murtazas?\b/g, 'murtaza')
    .replace(/\bal\s+murtuzas?\b/g, 'murtaza')
    .replace(/\bsabah\s+avenue\b/g, 'saba avenue')
    .replace(/\bcreek\s+vistas\b/g, 'creek vista')
    .replace(/\bbeache\b/g, 'beach')
    .replace(/\bbefor\b/g, 'before')
    .replace(/\bbuhkari\b/g, 'bukhari')
    .replace(/\b(?:khyaban|khybn|khaybn|khayabn|khayban|khyabn|khayaben|khy)\b/g, 'khayaban')
    .replace(/\b([a-z])\s+\1\b/g, '$1$1');
}

function phaseToken(raw) {
  const token = String(raw || '').toLowerCase();
  if (/^\d{1,2}$/.test(token)) {
    const n = Number(token);
    return n >= 1 && n <= 12 ? n : null;
  }
  if (ROMAN[token]) return ROMAN[token];
  if (WORDS[token]) return WORDS[token];
  return null;
}

function statedPhasesIn(text) {
  const found = [];
  const source = String(text || '');
  const re = /\b(?:phase|pahse|phse|fase|ph)[\s-]*(\d{1,2}|xii|xi|ix|viii|vii|vi|iv|v|iii|ii|i|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one)\b/gi;
  for (const match of source.matchAll(re)) {
    const n = phaseToken(match[1]);
    if (n && !found.includes(n)) found.push(n);
  }
  return found;
}

/**
 * A message is worth normalizing when it names a phase or a place.
 * "Tariq st - 2a" is a street, not a place. Plot, demand, and a phone are not enough.
 */
function messageHasPlaceOrPhase(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  if (statedPhasesIn(raw).length) return true;
  if (/\b(?:bahria|btk|precincts?|clifton)\b/i.test(raw)) return true;
  // A stated location counts even when it is outside the DHA place list.
  if (/\blocation\s*:/i.test(raw)) return true;
  if (/\b(?:islamabad|rawalpindi|murree|patriata|bharakahu|bhara\s+kahu)\b/i.test(raw)) return true;
  const key = fold(raw);
  const withoutStreets = key
    .replace(/\b\p{L}{3,}\s+(?:street|st|road|rd|lane|ln)\b/gu, ' ')
    .replace(/\b(?:street|st|road|rd|lane|ln)\s+\d+[a-z]?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (placeFromKey(withoutStreets)) return true;
  if (/\b(?:commercial|khayaban|khyaban|market)\b/.test(withoutStreets)) return true;
  if (/\b(?:dha|defence|defense|defance)\b/.test(withoutStreets)) return true;
  return false;
}

function isScrap(key) {
  if (!key || key.length < 3) return true;
  if (/^(dha|d h a|defence|defense|defance)( karachi)?$/.test(key)) return true;
  if (/^(main road|commercial|street|phase|karachi|pakistan)$/.test(key)) return true;
  if (/^p\d+[a-z]?$/.test(key)) return true;
  if (/^st\d+[a-z]?$/.test(key)) return true;
  if (/^sector\s*\d+[a-z]?$/.test(key)) return true;
  if (/^\d+(\s+\d+[a-z]?)?$/.test(key)) return true;
  return false;
}

function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = (yi > lat) !== (yj > lat)
      && lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInKey(lng, lat, phaseKey) {
  const list = rings.get(phaseKey) || [];
  return list.some((ring) => pointInRing(lng, lat, ring));
}

function phasesContaining(lng, lat) {
  const nums = [];
  for (const [key, list] of rings) {
    if (!list.some((ring) => pointInRing(lng, lat, ring))) continue;
    const n = key === '7e' ? 7 : Number(key);
    if (!nums.includes(n)) nums.push(n);
  }
  return nums;
}

function interior(phaseKey) {
  const ring = (rings.get(phaseKey) || [])[0];
  if (!ring || ring.length < 4) return null;
  let lng = 0;
  let lat = 0;
  const n = ring.length - 1;
  for (let i = 0; i < n; i += 1) {
    lng += ring[i][0];
    lat += ring[i][1];
  }
  const candidate = [lng / n, lat / n];
  if (pointInRing(candidate[0], candidate[1], ring)) return candidate;
  for (let i = 0; i < n; i += 1) {
    const mid = [(ring[i][0] + candidate[0]) / 2, (ring[i][1] + candidate[1]) / 2];
    if (pointInRing(mid[0], mid[1], ring)) return mid;
  }
  return [ring[0][0], ring[0][1]];
}

function saltedPin(phaseKey, salt) {
  const base = interior(phaseKey);
  const ring = (rings.get(phaseKey) || [])[0];
  if (!base || !ring) return null;
  let hash = 0;
  const text = String(salt || phaseKey);
  for (let i = 0; i < text.length; i += 1) hash = (hash * 33 + text.charCodeAt(i)) >>> 0;
  for (let step = 0; step < 24; step += 1) {
    const angle = ((hash + step * 19) % 360) * (Math.PI / 180);
    const dist = 0.0004 + ((hash >>> (step % 12)) % 80) / 200000;
    const lng = base[0] + Math.cos(angle) * dist;
    const lat = base[1] + Math.sin(angle) * dist;
    if (pointInRing(lng, lat, ring)) return [lng, lat];
  }
  return base;
}

/** Drop "near Shaheen" so the landmark does not become the place. */
function withoutLandmark(key) {
  return String(key || '')
    .replace(/\b[a-z0-9]+\s+facing\b/g, ' ')
    .replace(/\bfacing\s+[a-z0-9]+\b/g, ' ')
    .replace(/\b(?:near|opposite|opp|behind|beside|next to|close to|in front of|before|after|between|btw)\b.*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A commercial name used as a street, lane, park, or corner is not that commercial. Sahil Street is the place. */
const FALSE_FRIEND_STEMS = new Set([
  'rahat', 'bukhari', 'badar', 'shaheen', 'muslim', 'nishat', 'jami', 'jamia', 'tariq', 'shahbaz', 'shehbaz', 'seher'
]);

function isLooseLandmark(key, stem) {
  if (!FALSE_FRIEND_STEMS.has(stem)) return false;
  const road = new RegExp(`\\b${stem}\\s+(?:street|st|lane|park|corner|colony|hospital|residency|arcade|view)\\b`);
  if (!road.test(key)) return false;
  if (new RegExp(`\\b${stem}\\s+(?:commercial|avenue|market)\\b`).test(key)) return false;
  return true;
}

const ROAD_STEMS = new Set([
  'khayaban e ittehad', 'ittehad', 'khayaban e tariq', 'khayaban e seher', 'khayaban e khalid', 'dha 8'
]);

function samePlace(a, b) {
  const norm = (stem) => ({ shehbaz: 'shahbaz', jamia: 'jami' }[stem] || stem);
  return norm(a?.stem) === norm(b?.stem);
}

/**
 * Murtaza Lane and Murtaza Commercial are Phase 8.
 * A stored phase, or "Phase 6" written on the same line, does not move them.
 * A card that also names another commercial (Bukhari and Murtaza) is left alone.
 */
function murtazaPlacePhase(row) {
  const raw = [row?.area, row?.vicinity, row?.location_text, row?.street_text, row?.listing_excerpt]
    .map((part) => String(part || ''))
    .join(' ');
  let key = fold(raw);
  if (!/\bmurtaza\b/.test(key)) return null;
  key = withoutLandmark(key);
  key = fold(stripPhaseWords(key));
  key = key.replace(/\bkhayaban(?:\s+e)?\s+[a-z]+\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\bmurtaza\b/.test(key)) return null;
  const other = [
    'bukhari', 'badar', 'tauheed', 'saba', 'khadda', 'stadium', 'rahat', 'nishat',
    'hilal', 'shahbaz', 'shehbaz', 'muslim', 'ghazi', 'seher', 'iqbal', 'jamia', 'jami',
    'saadi', 'badban', 'khalid', 'abbasi', 'tariq', 'ayubia', 'burma', 'sahil', 'tipu',
    'arafat', 'peninsula', 'qasim', 'shamsheer', 'muhafiz', 'ittehad'
  ];
  for (const stem of other) {
    if (new RegExp(`\\b${stem}\\b`).test(key)) return null;
  }
  return 8;
}

function pushPlace(hits, place) {
  if (!place || place.numbers.length !== 1) return;
  if (/^\d+ commercial$/.test(place.stem)) return;
  if (hits.some((hit) => hit.stem === place.stem)) return;
  hits.push(place);
}

/** Every commercial named in one line. A numbered street and a park/lane/corner do not count. */
function placesIn(text) {
  let key = withoutLandmark(fold(text));
  key = fold(stripPhaseWords(key));
  if (!key) return [];
  if (/\b\d{1,2}(?:st|nd|rd|th)?\s+commercial\b/.test(key)) return [];
  const hits = [];
  const khayabanTariq = /\bkhayaban\b/.test(key) && /\btariq\b/.test(key) && !/\bcommercial\b/.test(key);
  const khayabanSeher = /\bkhayaban\b/.test(key) && /\bseher\b/.test(key);
  const stems = [...PLACES].sort((a, b) => b.stem.length - a.stem.length);
  for (const place of stems) {
    if (khayabanTariq && place.stem === 'tariq') continue;
    if (khayabanSeher && place.stem === 'seher') continue;
    const escaped = place.stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`\\b${escaped}\\b`).test(key)) continue;
    if (isLooseLandmark(key, place.stem)) continue;
    pushPlace(hits, place);
  }
  if (/\bittehad\b/.test(key) && !hits.some((hit) => /ittehad/.test(hit.stem))) {
    if (/\bcommercial\b/.test(key)) pushPlace(hits, { numbers: [6], pinKey: '6', stem: 'ittehad commercial' });
    else if (/\bkhayaban\b/.test(key)) pushPlace(hits, { numbers: [7], pinKey: '7', stem: 'khayaban e ittehad' });
    else pushPlace(hits, { numbers: [6], pinKey: '6', stem: 'ittehad' });
  }
  if (/\bkhalid\b/.test(key) && /\bcommercial\b/.test(key)) {
    pushPlace(hits, { numbers: [7], pinKey: '7e', stem: 'khalid commercial' });
  } else if (/\bkhayaban\b/.test(key) && /\bkhalid\b/.test(key)) {
    pushPlace(hits, { numbers: [8], pinKey: '8', stem: 'khayaban e khalid' });
  }
  if (/\bd\s*cutting\b/.test(key) || /\bzone\s*[a-e]\b/.test(key) || /\b[a-e]\s+zone\b/.test(key)) {
    pushPlace(hits, { numbers: [8], pinKey: '8', stem: 'zone' });
  }
  if (/\bdha\s+(?:viii|8)\b/.test(key)) pushPlace(hits, { numbers: [8], pinKey: '8', stem: 'dha 8' });
  if (khayabanSeher) pushPlace(hits, { numbers: [6], pinKey: '6', stem: 'khayaban e seher' });
  if (khayabanTariq) pushPlace(hits, { numbers: [6], pinKey: '6', stem: 'khayaban e tariq' });
  return hits;
}

function meaningfulPlaces(hits) {
  const commercials = hits.filter((hit) => !ROAD_STEMS.has(hit.stem));
  return commercials.length ? commercials : hits;
}

/**
 * The one polygon a named place belongs to.
 * The commercial on the area line wins over a road, a footer address, or a written phase.
 * A numbered commercial street does not, and neither does a landmark after "near".
 * Two commercials in different phases are left alone. Bare Ittehad with Phase 7 is the khayaban.
 */
function polygonPlace(row) {
  if (!row || row.is_property === false) return null;
  if (murtazaPlacePhase(row) === 8) return null;
  const fields = [row.area, row.vicinity, row.location_text, row.street_text];
  const primary = meaningfulPlaces([row.area, row.location_text].flatMap((field) => placesIn(field)));
  const secondary = meaningfulPlaces([row.vicinity, row.street_text].flatMap((field) => placesIn(field)));
  let hits = primary;
  const primaryIsRoad = primary.length > 0 && primary.every((hit) => ROAD_STEMS.has(hit.stem));
  const secondaryCommercial = secondary.filter((hit) => !ROAD_STEMS.has(hit.stem));
  if (!primary.length || (primaryIsRoad && secondaryCommercial.length)) hits = secondaryCommercial.length ? secondaryCommercial : secondary;
  const phases = [...new Set(hits.map((hit) => hit.numbers[0]))];
  if (phases.length !== 1) return null;
  const stated = statedPhasesIn(fields.filter(Boolean).join(' '));
  const onlyIttehadRoad = hits.length > 0 && hits.every((hit) => hit.stem === 'ittehad');
  if (onlyIttehadRoad && stated.includes(7) && !stated.includes(6)) return null;
  return { phase: phases[0], stem: hits[0].stem, pinKey: hits[0].pinKey };
}

function listingMentionsPlace(row, place) {
  if (!place) return false;
  const own = meaningfulPlaces([row?.area, row?.location_text, row?.listing_excerpt, row?.summary].flatMap((field) => placesIn(field)));
  if (own.some((hit) => samePlace(hit, place))) return true;
  const primary = meaningfulPlaces([row?.area, row?.location_text].flatMap((field) => placesIn(field)));
  if (primary.length && !primary.some((hit) => samePlace(hit, place))) return false;
  const vicinity = meaningfulPlaces([row?.vicinity, row?.street_text].flatMap((field) => placesIn(field)));
  return vicinity.some((hit) => samePlace(hit, place));
}

function matchPlace(key) {
  const place = matchPlaceCore(key);
  if (place && isLooseLandmark(key, place.stem)) return null;
  return place;
}

function matchPlaceCore(key) {
  if (!key) return null;
  const numbered = key.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+commercial\b/);
  if (numbered) {
    const n = Number(numbered[1]);
    if (n === 12) return { numbers: [2], pinKey: '2', stem: '12 commercial' };
    if (n >= 13 && n <= 26) return { numbers: [6], pinKey: '6', stem: `${n} commercial` };
    if (n >= 1 && n <= 11) return { numbers: [4], pinKey: '4', stem: `${n} commercial` };
  }
  if (/\bd\s*cutting\b/.test(key) || /\bzone\s*[a-e]\b/.test(key) || /\b[a-e]\s+zone\b/.test(key)) {
    return { numbers: [8], pinKey: '8', stem: 'zone' };
  }
  if (/\bittehad\b/.test(key)) {
    if (/\bcommercial\b/.test(key)) return { numbers: [6], pinKey: '6', stem: 'ittehad commercial' };
    if (/\bkhayaban\b/.test(key)) return { numbers: [7], pinKey: '7', stem: 'khayaban e ittehad' };
    return { numbers: [6], pinKey: '6', stem: 'ittehad' };
  }
  if (/\bkhayaban\b/.test(key) && /\bseher\b/.test(key)) {
    return { numbers: [6], pinKey: '6', stem: 'khayaban e seher' };
  }
  if (/\bkhayaban\b/.test(key) && /\btariq\b/.test(key)) {
    return { numbers: [6], pinKey: '6', stem: 'khayaban e tariq' };
  }
  if (/\bdha\s+viii\b/.test(key) || /\bdha\s+8\b/.test(key)) {
    return { numbers: [8], pinKey: '8', stem: 'dha 8' };
  }
  if (/\bgulshan\b/.test(key)) return null;
  if (/\bkhalid\b/.test(key) && /\bcommercial\b/.test(key)) {
    return { numbers: [7], pinKey: '7e', stem: 'khalid commercial' };
  }
  if (/\bkhayaban\b/.test(key) && /\bkhalid\b/.test(key)) {
    return { numbers: [8], pinKey: '8', stem: 'khayaban e khalid' };
  }
  for (const place of PLACES) {
    if (new RegExp(`\\b${place.stem}\\b`).test(key)) return place;
  }
  return null;
}

function placeFromKey(key) {
  if (!key || isScrap(key)) return null;
  if (statedPhasesIn(key).length) return null;
  const trimmed = withoutLandmark(key);
  if (trimmed && trimmed !== key) {
    const onPlace = matchPlace(trimmed);
    if (onPlace) return onPlace;
  }
  return matchPlace(key);
}

function columnPhases(row) {
  const phase = row?.phase == null || row.phase === '' ? null : Number(row.phase);
  if (phase == null || Number.isNaN(phase)) return [];
  const maxRaw = row.phase_max == null || row.phase_max === '' ? phase : Number(row.phase_max);
  const max = maxRaw >= phase ? maxRaw : phase;
  const nums = [];
  for (let n = phase; n <= max && n <= 12; n += 1) nums.push(n);
  return nums;
}

function fieldsOf(row) {
  return [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .concat(Array.isArray(row?.place_tags) ? row.place_tags : [])
    .map((part) => String(part || '').trim())
    .filter(Boolean);
}

function pinFor(stem, pinKey, salt) {
  const known = KNOWN_PINS[stem] || learnedPins.get(stem);
  if (known && pointInKey(known[0], known[1], pinKey)) return { lng: known[0], lat: known[1] };
  const salted = saltedPin(pinKey, salt || stem || pinKey);
  if (!salted) return { lng: null, lat: null };
  return { lng: salted[0], lat: salted[1] };
}

/**
 * Phases and pin for one listing. A phase written on the row wins over the area.
 * No Google call.
 */
function assignTerritory(row) {
  const empty = { phases: [], lat: null, lng: null, source: 'none' };
  if (!row || row.is_property === false) return empty;
  if (murtazaPlacePhase(row) === 8) {
    const pin = pinFor('murtaza', '8', fold(row.area || row.vicinity || row.location_text || 'murtaza'));
    return { phases: [8], lat: pin.lat, lng: pin.lng, source: 'area' };
  }
  const pinned = polygonPlace(row);
  if (pinned) {
    const salt = fold(row.area || row.vicinity || row.location_text || pinned.stem);
    const pin = pinFor(pinned.stem, pinned.pinKey, salt);
    return { phases: [pinned.phase], lat: pin.lat, lng: pin.lng, source: 'area' };
  }
  const written = [];
  for (const field of fieldsOf(row)) {
    for (const n of statedPhasesIn(field)) {
      if (!written.includes(n)) written.push(n);
    }
  }
  const fromColumn = columnPhases(row);
  if (written.length || fromColumn.length) {
    const phases = [];
    for (const n of [...written, ...fromColumn]) {
      if (!phases.includes(n)) phases.push(n);
    }
    const pinKey = phases.includes(7) && !rings.has(String(phases[0])) ? '7' : String(phases[0]);
    const ringKey = rings.has(pinKey) ? pinKey : '6';
    let matched = null;
    for (const field of fieldsOf(row)) {
      const place = placeFromKey(fold(field));
      if (place && place.numbers.length === 1 && phases.includes(place.numbers[0])) {
        matched = place;
        break;
      }
    }
    const salt = fold(row.area || row.vicinity || row.location_text || '') || `phase ${ringKey}`;
    const pin = matched
      ? pinFor(matched.stem, matched.pinKey, salt)
      : pinFor(salt, ringKey, salt);
    return { phases, lat: pin.lat, lng: pin.lng, source: 'written' };
  }
  let shared = null;
  for (const field of fieldsOf(row)) {
    const place = placeFromKey(fold(field));
    if (!place) continue;
    if (place.numbers.length === 1) {
      const pin = pinFor(place.stem, place.pinKey, fold(field));
      return { phases: place.numbers.slice(), lat: pin.lat, lng: pin.lng, source: 'area' };
    }
    shared = place;
  }
  if (!shared) return empty;
  const pin = pinFor(shared.stem, shared.pinKey, shared.stem);
  const inside = phasesContaining(pin.lng, pin.lat);
  const only = inside.length === 1 ? inside : [shared.pinKey === '7e' ? 7 : Number(shared.pinKey)];
  return { phases: only, lat: pin.lat, lng: pin.lng, source: 'shared' };
}

function specificPlaceName(row) {
  for (const field of [row?.area, row?.vicinity, row?.location_text]) {
    const key = fold(field);
    if (!key || isScrap(key) || statedPhasesIn(key).length) continue;
    if (placeFromKey(key)) continue;
    if (!/[a-z]{4,}/.test(key)) continue;
    return String(field).trim().slice(0, 120);
  }
  return '';
}

function rememberPin(name, lng, lat, phases) {
  const stem = fold(name);
  if (!stem || lng == null || lat == null) return;
  learnedPins.set(stem, [lng, lat]);
  learnedPins.set(`${stem}|phases`, phases);
}

async function geocodeUnpinned(db, rows) {
  const list = (rows || []).filter((row) => row && row.is_property && !assignTerritory(row).phases.length);
  if (!list.length) return;
  const { geocodeAddress } = require('./ai/googlePhaseMap');
  for (const row of list) {
    const place = specificPlaceName(row);
    if (!place) continue;
    const key = fold(place);
    const learned = learnedPins.get(key);
    const learnedPhases = learnedPins.get(`${key}|phases`);
    if (learned && Array.isArray(learnedPhases) && learnedPhases.length === 1) {
      row.phase_marks = learnedPhases.slice();
      row.geo_lng = learned[0];
      row.geo_lat = learned[1];
      continue;
    }
    let hit;
    try {
      hit = await geocodeAddress(`${place}, DHA, Karachi, Pakistan`);
    } catch (err) {
      continue;
    }
    if (!hit || hit.lat == null || hit.lng == null) continue;
    const phases = phasesContaining(hit.lng, hit.lat);
    if (phases.length !== 1) continue;
    row.phase_marks = phases;
    row.geo_lat = hit.lat;
    row.geo_lng = hit.lng;
    rememberPin(place, hit.lng, hit.lat, phases);
    if (db && typeof db.query === 'function') {
      db.query(
        `INSERT INTO area_pins (area_key, phases, lat, lng, updated_at)
         VALUES ($1, $2::smallint[], $3, $4, NOW())
         ON CONFLICT (area_key) DO UPDATE SET phases = EXCLUDED.phases, lat = EXCLUDED.lat, lng = EXCLUDED.lng, updated_at = NOW()`,
        [key, phases, hit.lat, hit.lng]
      ).catch(() => {});
    }
  }
}

function stripPhaseWords(text) {
  return String(text || '').replace(
    /\b(?:phase|pahse|phse|fase|ph)[\s-]*(?:\d{1,2}|xii|xi|ix|viii|vii|vi|iv|v|iii|ii|i|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one)\b/gi,
    ' '
  );
}

function rangedPhases(text) {
  const found = [];
  const re = /\b(?:phase|pahse|phse|fase|ph)[\s-]*(\d{1,2})\s*(?:to|and|-|\/)\s*(?:(?:phase|pahse|phse|fase|ph)[\s-]*)?(\d{1,2})\b/gi;
  for (const match of String(text || '').matchAll(re)) {
    let start = Number(match[1]);
    let end = Number(match[2]);
    if (start > end) [start, end] = [end, start];
    if (start < 1 || end > 12) continue;
    for (let n = start; n <= end; n += 1) {
      if (!found.includes(n)) found.push(n);
    }
  }
  return found;
}

/** True when search can still return this row for more than one phase. */
function needsSinglePhase(row) {
  if (!row || row.is_property === false) return false;
  const phase = row.phase == null || row.phase === '' ? null : Number(row.phase);
  const maxRaw = row.phase_max == null || row.phase_max === '' ? null : Number(row.phase_max);
  const max = maxRaw != null && phase != null && maxRaw >= phase ? maxRaw : phase;
  const marks = Array.isArray(row.phase_marks) ? [...new Set(row.phase_marks.map(Number))] : [];
  const text = fieldsOf(row).join(' ');
  const multiText = statedPhasesIn(text).length > 1 || rangedPhases(text).length > 1;
  if (phase != null && max === phase && marks.length === 1 && marks[0] === phase) return false;
  if (phase != null && max != null && max > phase) return true;
  if (marks.length > 1) return true;
  if (multiText) return true;
  return false;
}

function locationKeys(row) {
  const keys = [];
  for (const field of [row?.area, row?.vicinity, row?.location_text]) {
    const key = fold(stripPhaseWords(field));
    if (!key || key.length < 4 || isScrap(key)) continue;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Phase saved from a Google pin for this place. Empty means the pin is outside every phase. */
function learnedPhasesFor(row) {
  if (!row || isDhaCityListing(row) || isBahriaTownListing(row) || isCliftonNeighborhood(row) || isOutsideDhaNeighborhood(row)) return null;
  for (const key of locationKeys(row)) {
    if (placeFromKey(key)) continue;
    const phases = learnedPins.get(`${key}|phases`);
    if (Array.isArray(phases)) return phases.map(Number);
  }
  return null;
}

function namedPlace(row) {
  for (const field of fieldsOf(row)) {
    const place = placeFromKey(fold(stripPhaseWords(field)));
    if (place && place.numbers.length === 1) return place;
  }
  return null;
}

/** DHA / Defence / a phase number, with no other area name. */
function isGenericDefenceLabel(row) {
  const fields = [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  if (!fields.length) return true;
  return fields.every((field) => {
    const key = fold(stripPhaseWords(field));
    if (!key) return true;
    if (isScrap(key)) return true;
    if (/^(dha|defence|defense|defance)( karachi)?$/.test(key)) return true;
    if (/^(karachi|plot|plots|house|flat|apartment|phase)$/.test(key)) return true;
    return false;
  });
}

function areaOnlyPhases(row) {
  let shared = null;
  for (const field of fieldsOf(row)) {
    const place = placeFromKey(fold(stripPhaseWords(field)));
    if (!place) continue;
    if (place.numbers.length === 1) return place.numbers.slice();
    shared = place;
  }
  if (!shared && row?.listing_excerpt) {
    const place = placeFromKey(fold(stripPhaseWords(row.listing_excerpt)));
    if (place && place.numbers.length === 1 && ['beach avenue', 'peninsula', 'khadda'].includes(place.stem)) {
      return place.numbers.slice();
    }
  }
  if (!shared) {
    const learned = learnedPhasesFor(row);
    return learned && learned.length === 1 ? learned.slice() : [];
  }
  const pin = pinFor(shared.stem, shared.pinKey, shared.stem);
  const inside = phasesContaining(pin.lng, pin.lat);
  return inside.length === 1 ? inside : [shared.pinKey === '7e' ? 7 : Number(shared.pinKey)];
}

function societyText(row) {
  return fieldsOf(row)
    .concat([row?.city, row?.listing_excerpt])
    .map((part) => String(part || ''))
    .join(' ');
}

/** DHA City Karachi, not a Defence phase. A sector code is a City sector even if a phase number was copied onto it. */
function isDhaCityListing(row) {
  const text = societyText(row);
  if (/\b(?:dha\s*city|\bdck\b)\b/i.test(text)) return true;
  if (/\bsector\s*\d{1,2}\s*[a-z]?\b/i.test(text)) return true;
  return false;
}

/** Bahria Town Karachi, a precinct, or a numbered apartment tower. Khayaban-e-Bahria in DHA is not this. */
function isBahriaTownListing(row) {
  const text = societyText(row);
  if (/\b(?:bahria\s+town|\bbtk\b|precincts?|bahria\s+heights?)\b/i.test(text)) return true;
  // P8 is a precinct. Phase 8 / Ph 8 on the same place line stays DHA.
  const place = fieldsOf(row).join(' ');
  if (/(?:^|[^A-Za-z])p(?!h)[\.\-\s]?\d{1,2}[a-z]?\b/i.test(place)
    && !/\b(?:phase|pahse|phse|fase|ph)\s*(?:[ivxlcdm]{1,6}|\d{1,2})\b/i.test(place)) {
    return true;
  }
  if (/\bphase\s*(?:9|1\d)[a-z]\b/i.test(text)) return true;
  const towerText = [row?.area, row?.vicinity, row?.location_text, row?.street_text, String(row?.listing_excerpt || '').slice(0, 180)]
    .filter(Boolean)
    .join(' ');
  if (!/\btower\s*\d{1,2}\b/i.test(towerText)) return false;
  if (statedPhasesIn(towerText).some((n) => n >= 1 && n <= 8)) return false;
  const placeFields = [row?.area, row?.vicinity, row?.location_text, row?.street_text].filter(Boolean).join(' ');
  if (placeFromKey(fold(stripPhaseWords(placeFields)))) return false;
  return true;
}

/**
 * The one phase written on the place line.
 * Murtaza stays phase 8. A place name does not replace this.
 * Null when the line names several phases or none.
 */
function writtenPhase(row) {
  if (murtazaPlacePhase(row) === 8) return 8;
  const placeLine = [row?.area, row?.vicinity, row?.location_text, row?.street_text].filter(Boolean).join(' ');
  if (/\b(?:phase|pahse|phse|fase|ph)[\s-]*\d{1,2}\s*(?:to|and|-|\/)\s*(?:(?:phase|pahse|phse|fase|ph)[\s-]*)?\d{1,2}\b/i.test(placeLine)) {
    return null;
  }
  const found = [];
  const fields = [row?.area, row?.vicinity, row?.location_text, row?.street_text];
  for (const field of fields) {
    for (const n of statedPhasesIn(field)) {
      if (!found.includes(n)) found.push(n);
    }
  }
  if (!found.length) {
    for (const n of statedPhasesIn(row?.listing_excerpt)) {
      if (!found.includes(n)) found.push(n);
    }
  }
  const blob = fold([row?.area, row?.vicinity, row?.location_text].filter(Boolean).join(' '));
  if (/\bdha\s+(?:viii|8)\b/.test(blob) && !found.includes(8)) found.push(8);
  return found.length === 1 ? found[0] : null;
}

/** Karachi neighborhoods that are not a Defence phase. */
function isOutsideDhaNeighborhood(row) {
  const text = societyText(row);
  if (isGulshanNeighborhood(row)) return true;
  if (/\b(?:pechs|dhoraji|gulistan|civil\s+lines|nagan|superhighway|zamzama|seaview|tanzeem|gizri|darakh?shan|florida)\b/i.test(text)) return true;
  if (/\bsea\s*view\b/i.test(text) || /\bbath\s+island\b/i.test(text) || /\bboat\s+basin\b/i.test(text)) return true;
  if (/\bkhayaban(?:\s*-?\s*e)?\s*(?:faisal|hafiz|momin)\b/i.test(text)) return true;
  if (/\bjohar\b/i.test(text)) {
    const dhaPhase = /\b(?:dha|defence|defense)\b/i.test(text) && statedPhasesIn(text).some((n) => n >= 1 && n <= 8);
    if (!dhaPhase) return true;
  }
  if (/\bphase\s*(?:1[3-9]|[2-9]\d)\b/i.test(text) && !statedPhasesIn(text).some((n) => n >= 1 && n <= 12)) return true;
  if (/\b(?:lahore|islamabad|rawalpindi)\b/i.test(text) && !/\bkarachi\b/i.test(text)) return true;
  return false;
}

/** Gulshan-e-Iqbal and the other Gulshan blocks are not DHA. Khayaban-e-Iqbal is. */
function isGulshanNeighborhood(row) {
  const place = [row?.area, row?.vicinity, row?.location_text, row?.street_text].filter(Boolean).join(' ');
  if (!/\bgulshan\b/i.test(place)) return false;
  if (/\b(?:khayaban|commercial)\b/i.test(place)) return false;
  if (/\b(?:dha|defence|defense)\b/i.test(place) && statedPhasesIn(place).some((n) => n >= 1 && n <= 8)) return false;
  return true;
}

/** One card that names two different known places does not belong to either phase search. */
function conflictingPlacePhases(row) {
  const text = [row?.area, row?.vicinity, row?.location_text].filter(Boolean).join(' | ');
  const phases = new Set();
  for (const part of text.split(/[|,;/]+/)) {
    const hit = placeFromKey(fold(stripPhaseWords(part)));
    if (hit && hit.numbers.length === 1) phases.add(hit.numbers[0]);
  }
  return phases.size > 2;
}

/** Clifton blocks, boat basin, and Seaview. A DHA phase written on the same place line is not this. */
function isCliftonNeighborhood(row) {
  const place = [row?.area, row?.vicinity, row?.location_text, row?.street_text].filter(Boolean).join(' ');
  if (!/\bclifton\b/i.test(place)) return false;
  if (placeFromKey(fold(stripPhaseWords(place)))) return false;
  if (/\b(?:dha|defence|defense)\b/i.test(place) && statedPhasesIn(place).some((n) => n >= 1 && n <= 8)) return false;
  return true;
}

/**
 * A Defence / DHA Karachi phase listing.
 * DHA City markets, Bahria precincts, and Clifton blocks are not.
 */
function isDhaKarachiPhaseListing(row) {
  if (!row || row.is_property === false) return false;
  if (isDhaCityListing(row) || isBahriaTownListing(row) || isOutsideDhaNeighborhood(row)) return false;
  if (murtazaPlacePhase(row) === 8) return true;
  if (areaOnlyPhases(row).length === 1) return true;
  const text = societyText(row);
  return statedPhasesIn(text).length > 0 && /\b(?:dha|d\.h\.a|defence|defense)\b/i.test(text);
}

/** Drop a phase number that was copied from a DHA City, Bahria, or Clifton listing. */
function releaseWrongSocietyPhase(row) {
  if (!row || row.is_property === false) return false;
  if (isDhaKarachiPhaseListing(row)) return false;
  if (!isDhaCityListing(row) && !isBahriaTownListing(row) && !isCliftonNeighborhood(row) && !isOutsideDhaNeighborhood(row)) return false;
  const phase = row.phase == null || row.phase === '' ? null : Number(row.phase);
  const marks = Array.isArray(row.phase_marks) ? row.phase_marks : [];
  if (phase == null && row.phase_max == null && !marks.length) return false;
  row.phase = null;
  row.phase_max = null;
  row.phase_marks = [];
  return true;
}

/**
 * When this place already has one phase on older listings, use that phase.
 * A split vote, a society listing, or a phase already chosen is left alone.
 */
async function phaseFromEarlierListings(db, row) {
  if (!db || !row || row.is_property === false) return false;
  if (row.phase != null && row.phase !== '') return false;
  if (isDhaCityListing(row) || isBahriaTownListing(row) || isCliftonNeighborhood(row) || isOutsideDhaNeighborhood(row)) return false;
  const keys = locationKeys(row);
  const key = keys.find((item) => item.length >= 5);
  if (!key) return false;
  const { rows } = await db.query(
    `SELECT phase, count(*)::int AS n
       FROM normalized_messages
      WHERE is_property IS TRUE
        AND phase BETWEEN 1 AND 12
        AND (phase_max IS NULL OR phase_max = phase)
        AND ($2::int IS NULL OR whatsapp_message_id <> $2)
        AND regexp_replace(lower(coalesce(area, '')), '[^a-z0-9]+', ' ', 'g') = $1
      GROUP BY phase`,
    [key, row.whatsapp_message_id == null ? null : Number(row.whatsapp_message_id)]
  );
  const total = rows.reduce((sum, item) => sum + item.n, 0);
  if (total < 3) return false;
  rows.sort((a, b) => b.n - a.n);
  if (rows[0].n / total < 0.8) return false;
  const phase = Number(rows[0].phase);
  row.phase = phase;
  row.phase_max = phase;
  row.phase_marks = [phase];
  return true;
}

function stripWrongPhase(text, phase) {
  const source = String(text || '');
  if (!source || phase == null) return source.trim();
  if (/\b(?:phase|pahse|phse|fase|ph)[\s-]*\d{1,2}\s*(?:to|and|-|\/)\s*/i.test(source)) return source.trim();
  return source
    .replace(/\b(?:phase|pahse|phse|fase|ph)[\s-]*(?:\d{1,2}|xii|xi|ix|viii|vii|vi|iv|v|iii|ii|i|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one)\b/gi, (full) => {
      const nums = statedPhasesIn(full);
      return nums.length === 1 && nums[0] !== Number(phase) ? ' ' : full;
    })
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^,+|,+$/g, '')
    .trim();
}

function scrubVicinity(row, pinned) {
  const excerpt = fold(`${row.listing_excerpt || ''} ${row.summary || ''}`);
  const parts = String(row.vicinity || '').split(/\s*,\s*/).map((part) => part.trim()).filter(Boolean);
  const kept = [];
  for (const part of parts) {
    const hits = placesIn(part);
    const foreign = hits.filter((hit) => !ROAD_STEMS.has(hit.stem) && !samePlace(hit, pinned));
    const stated = statedPhasesIn(part).filter((n) => n !== pinned.phase);
    const folded = fold(part);
    const inExcerpt = folded && (excerpt.includes(folded) || excerpt.includes(fold(stripPhaseWords(part))));
    if (foreign.length && !inExcerpt) continue;
    if (!hits.length && stated.length && !inExcerpt) continue;
    const cleaned = stripWrongPhase(part, pinned.phase);
    if (cleaned) kept.push(cleaned);
  }
  return kept.join(', ');
}

function scrubPlaceTags(row) {
  if (!Array.isArray(row.place_tags) || !row.place_tags.length) return false;
  const phase = row.phase == null || row.phase === '' ? null : Number(row.phase);
  const next = row.place_tags.filter((tag) => {
    const stated = statedPhasesIn(tag);
    if (stated.length) return phase == null || stated.every((n) => n === phase);
    const hits = placesIn(tag);
    if (!hits.length) return true;
    return hits.some((hit) => listingMentionsPlace(row, hit));
  });
  if (next.length === row.place_tags.length && next.every((tag, index) => tag === row.place_tags[index])) return false;
  row.place_tags = next;
  return true;
}

/** Drop a footer address and a phase label that the listing text does not say. */
function alignListingPlace(row) {
  let changed = false;
  const pinned = murtazaPlacePhase(row) === 8
    ? { phase: 8, stem: 'murtaza', pinKey: '8' }
    : polygonPlace(row);
  if (pinned) {
    const areaHits = placesIn(row.area);
    const areaSaysPlace = areaHits.some((hit) => samePlace(hit, pinned));
    const areaPhase = statedPhasesIn(row.area);
    const areaConflicts = areaPhase.length > 0 && !areaPhase.includes(pinned.phase) && !areaSaysPlace;
    if (areaConflicts) {
      const location = String(row.location_text || '').trim();
      const locationRow = { ...row, area: location, vicinity: '', location_text: '', street_text: '' };
      if (location && listingMentionsPlace(locationRow, pinned)) {
        row.area = location;
        changed = true;
      }
    } else if (areaSaysPlace) {
      const stripped = stripWrongPhase(row.area, pinned.phase);
      if (stripped && stripped !== String(row.area || '').trim()) {
        row.area = stripped;
        changed = true;
      }
    }
    if (row.vicinity) {
      const next = scrubVicinity(row, pinned);
      if (next !== String(row.vicinity).trim()) {
        row.vicinity = next || null;
        changed = true;
      }
    }
  }
  if (scrubPlaceTags(row)) changed = true;
  return changed;
}

/** A known place name sets the one phase. A street-only scrap does not. */
function applyKnownAreaPhase(row) {
  if (!row || row.is_property === false) return false;
  const phaseChanged = applyPinnedPhase(row);
  const textChanged = alignListingPlace(row);
  return phaseChanged || textChanged;
}

function applyPinnedPhase(row) {
  if (conflictingPlacePhases(row)) {
    const phase = row.phase == null || row.phase === '' ? null : Number(row.phase);
    const marks = Array.isArray(row.phase_marks) ? row.phase_marks : [];
    if (phase == null && row.phase_max == null && !marks.length) return false;
    row.phase = null;
    row.phase_max = null;
    row.phase_marks = [];
    return true;
  }
  if (isDhaCityListing(row) || isBahriaTownListing(row) || isCliftonNeighborhood(row) || isOutsideDhaNeighborhood(row)) {
    return releaseWrongSocietyPhase(row);
  }
  if (murtazaPlacePhase(row) === 8) {
    const current = row.phase == null || row.phase === '' ? null : Number(row.phase);
    if (current === 8 && Array.isArray(row.phase_marks) && row.phase_marks.length === 1 && Number(row.phase_marks[0]) === 8) return false;
    row.phase = 8;
    row.phase_max = 8;
    row.phase_marks = [8];
    return true;
  }
  const pinned = polygonPlace(row);
  if (pinned) {
    const current = row.phase == null || row.phase === '' ? null : Number(row.phase);
    const marks = Array.isArray(row.phase_marks) ? row.phase_marks.map(Number) : [];
    const maxOk = row.phase_max == null || row.phase_max === '' || Number(row.phase_max) === pinned.phase;
    const marksOk = marks.length === 1 && marks[0] === pinned.phase;
    if (current === pinned.phase && maxOk && marksOk) return false;
    row.phase = pinned.phase;
    row.phase_max = pinned.phase;
    row.phase_marks = [pinned.phase];
    const salt = fold(row.area || row.vicinity || row.location_text || pinned.stem);
    const pin = pinFor(pinned.stem, pinned.pinKey, salt);
    if (pin.lat != null && pin.lng != null) {
      row.geo_lat = pin.lat;
      row.geo_lng = pin.lng;
    }
    return true;
  }
  const written = writtenPhase(row);
  if (written) {
    const current = row.phase == null || row.phase === '' ? null : Number(row.phase);
    const marks = Array.isArray(row.phase_marks) ? row.phase_marks.map(Number) : [];
    const maxOk = row.phase_max == null || row.phase_max === '' || Number(row.phase_max) === written;
    const marksOk = !marks.length || (marks.length === 1 && marks[0] === written);
    if (current === written && maxOk && marksOk) return false;
    row.phase = written;
    row.phase_max = written;
    row.phase_marks = [written];
    return true;
  }
  const learned = learnedPhasesFor(row);
  if (learned && learned.length === 0) {
    const phase = row.phase == null || row.phase === '' ? null : Number(row.phase);
    const marks = Array.isArray(row.phase_marks) ? row.phase_marks : [];
    if (phase == null && row.phase_max == null && !marks.length) return false;
    row.phase = null;
    row.phase_max = null;
    row.phase_marks = [];
    return true;
  }
  const home = areaOnlyPhases(row);
  if (home.length !== 1) return false;
  const phase = home[0];
  const current = row.phase == null || row.phase === '' ? null : Number(row.phase);
  const maxRaw = row.phase_max == null || row.phase_max === '' ? null : Number(row.phase_max);
  const max = maxRaw != null && current != null && maxRaw >= current ? maxRaw : current;
  const marks = Array.isArray(row.phase_marks) ? row.phase_marks.map(Number) : [];
  const already = current === phase && (max == null || max === phase) && marks.length === 1 && marks[0] === phase;
  if (already) return false;
  row.phase = phase;
  row.phase_max = phase;
  row.phase_marks = [phase];
  const pin = assignTerritory(row);
  if (pin.lat != null && pin.lng != null) {
    row.geo_lat = pin.lat;
    row.geo_lng = pin.lng;
  }
  return true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Listings that claim more than one phase get one phase.
 * Google Geocoding supplies the pin. The phase is the ring that contains it.
 */
async function resolveMultiPhaseRows(rows) {
  const targets = (rows || []).filter((row) => needsSinglePhase(row));
  const summary = { targets: targets.length, google: 0, area: 0, saved: 0 };
  if (!targets.length) return summary;
  const { geocodeAddress, placeCandidates, areaKey } = require('./ai/googlePhaseMap');
  const cache = new Map();

  async function locate(place) {
    const key = areaKey(place);
    if (!key) return { phase: null };
    if (cache.has(key)) return cache.get(key);
    await sleep(200);
    const hit = await geocodeAddress(`${place}, DHA, Karachi, Pakistan`);
    if (hit.error === 'GOOGLE_MAPS_API_KEY missing' || /REQUEST_DENIED|API key/i.test(String(hit.error || ''))) {
      const fatal = new Error(hit.error || 'Google geocode denied');
      fatal.fatal = true;
      throw fatal;
    }
    const pinPhases = hit.lat != null && hit.lng != null ? phasesContaining(hit.lng, hit.lat) : [];
    const formatted = String(hit.formatted || '');
    const addressPhase = hit.phaseNumber && /karachi/i.test(formatted) && /dha|defence|defense/i.test(formatted)
      ? Number(hit.phaseNumber)
      : null;
    const phase = pinPhases.length === 1 ? pinPhases[0] : (pinPhases.length === 0 ? addressPhase : null);
    const result = {
      phase: phase || null,
      lat: pinPhases.length === 1 ? hit.lat : null,
      lng: pinPhases.length === 1 ? hit.lng : null
    };
    cache.set(key, result);
    return result;
  }

  for (const row of targets) {
    let chosen = null;
    for (const place of placeCandidates(row).slice(0, 4)) {
      const hit = await locate(place);
      if (!hit.phase) continue;
      chosen = { phase: hit.phase, lat: hit.lat, lng: hit.lng, source: 'google' };
      break;
    }
    if (!chosen) {
      const only = areaOnlyPhases(row);
      if (only.length === 1) chosen = { phase: only[0], source: 'area' };
    }
    if (!chosen) {
      const marks = Array.isArray(row.phase_marks) ? row.phase_marks.map(Number) : [];
      const text = fieldsOf(row).join(' ');
      const phase = row.phase == null || row.phase === ''
        ? (marks[0] || statedPhasesIn(text)[0] || rangedPhases(text)[0])
        : Number(row.phase);
      if (phase) chosen = { phase, source: 'saved' };
    }
    if (!chosen) continue;
    row.phase = chosen.phase;
    row.phase_max = chosen.phase;
    row.phase_marks = [chosen.phase];
    if (chosen.lat != null && chosen.lng != null) {
      row.geo_lat = chosen.lat;
      row.geo_lng = chosen.lng;
    } else {
      const pin = assignTerritory(row);
      row.geo_lat = pin.lat;
      row.geo_lng = pin.lng;
    }
    summary[chosen.source] += 1;
  }
  return summary;
}

function applyTerritory(row) {
  if (!row || !row.is_property || (Array.isArray(row.phase_marks) && row.phase_marks.length)) return;
  const assigned = assignTerritory(row);
  if (!assigned.phases.length) return;
  row.phase_marks = assigned.phases;
  if (assigned.lat != null && assigned.lng != null) {
    row.geo_lat = assigned.lat;
    row.geo_lng = assigned.lng;
  }
}

async function ensurePhaseStore(db) {
  await db.query('ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS phase_marks SMALLINT[]');
  await db.query(`CREATE TABLE IF NOT EXISTS area_pins (
    area_key TEXT PRIMARY KEY,
    phases SMALLINT[] NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  try {
    const saved = await db.query('SELECT area_key, phases, lat, lng FROM area_pins');
    for (const row of saved.rows) {
      rememberPin(row.area_key, row.lng, row.lat, row.phases.map(Number));
    }
  } catch (_) { /* table may be new */ }
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await db.query(`CREATE TABLE IF NOT EXISTS phase_boundaries (
      phase_key TEXT PRIMARY KEY,
      phase_number SMALLINT NOT NULL,
      boundary geometry(MultiPolygon, 4326) NOT NULL
    )`);
    await db.query('CREATE INDEX IF NOT EXISTS phase_boundaries_gix ON phase_boundaries USING gist (boundary)');
    for (const feature of features) {
      const key = feature.properties.phase_key;
      const num = key === '7e' ? 7 : Number(key);
      const multi = feature.geometry.type === 'Polygon'
        ? { type: 'MultiPolygon', coordinates: [feature.geometry.coordinates] }
        : feature.geometry;
      await db.query(
        `INSERT INTO phase_boundaries (phase_key, phase_number, boundary)
         VALUES ($1, $2, ST_SetSRID(ST_GeomFromGeoJSON($3), 4326))
         ON CONFLICT (phase_key) DO UPDATE SET
           phase_number = EXCLUDED.phase_number,
           boundary = EXCLUDED.boundary`,
        [key, num, JSON.stringify(multi)]
      );
    }
    postgisReadyFlag = true;
  } catch (err) {
    postgisReadyFlag = false;
    console.warn('[phase] postgis boundaries skipped:', String(err.message || err).slice(0, 180));
  }
  return postgisReadyFlag;
}

function postgisReady() {
  return postgisReadyFlag;
}

module.exports = {
  assignTerritory,
  applyTerritory,
  geocodeUnpinned,
  ensurePhaseStore,
  postgisReady,
  phasesContaining,
  pointInKey,
  specificPlaceName,
  statedPhasesIn,
  fold,
  needsSinglePhase,
  resolveMultiPhaseRows,
  messageHasPlaceOrPhase,
  areaOnlyPhases,
  namedPlace,
  isGenericDefenceLabel,
  applyKnownAreaPhase,
  writtenPhase,
  phaseFromEarlierListings,
  learnedPhasesFor,
  rememberPin,
  murtazaPlacePhase,
  polygonPlace,
  listingMentionsPlace,
  isDhaCityListing,
  isBahriaTownListing,
  isCliftonNeighborhood,
  isGulshanNeighborhood,
  isOutsideDhaNeighborhood,
  conflictingPlacePhases,
  isDhaKarachiPhaseListing,
  releaseWrongSocietyPhase
};
