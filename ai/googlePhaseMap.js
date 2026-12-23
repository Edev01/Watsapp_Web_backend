/**
 * When one WhatsApp message lists several properties under one phase header,
 * a known local place can replace the header phase. A phase written on that
 * offer itself is kept. Google is not asked to fill a phase or a search tag.
 */
const PHASE_IN_NAME = /\bphase\s*(?:\d{1,2}|[ivx]{1,5})\b/i;
const SKIP_PLACE = /^(dha|d\.h\.a\.?|defence|defense|defance|karachi|pakistan|clifton)$/i;
const GENERIC_PLACE = /^(commercial|street|block|lane|plot|house|near|main|road|avenue|area|society|phase)$/i;
const ROMAN_PHASE = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12
};

function areaKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function addPhaseNumbers(text, into) {
  const source = String(text || '');
  for (const match of source.matchAll(/\bphase\s*(\d{1,2})\b/gi)) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 20) into.add(n);
  }
  for (const match of source.matchAll(/\b(?:phase|defence|defense)\s+(xii|xi|x|ix|viii|vii|vi|iv|v|iii|ii|i)\b/gi)) {
    const n = ROMAN_PHASE[match[1].toLowerCase()];
    if (n) into.add(n);
  }
}

function phaseNumbersFromComponents(components, formatted) {
  const nums = new Set();
  for (const component of components || []) {
    addPhaseNumbers(component.long_name || component.long || '', nums);
  }
  addPhaseNumbers(formatted || '', nums);
  return [...nums];
}

function phaseNameFromNumber(n) {
  return n ? `Phase ${n}` : null;
}

/** A Google result we can treat as an area under a phase, not a floor or a sentence. */
function isSearchablePhaseArea(name) {
  const text = String(name || '').trim();
  const key = areaKey(text);
  if (!key || key.length < 4 || text.length > 42) return false;
  if (/[,:]/.test(text)) return false;
  if (SKIP_PLACE.test(key) || GENERIC_PLACE.test(key)) return false;
  if (/\d+\s*(yard|yds|sq)/i.test(text)) return false;
  if (/\b(floor|bungalow|banglow|plot|demand|front|corner|facing|bedroom|portion|apartment|flat|house|shop|close to|next to|between)\b/i.test(text)) {
    return false;
  }
  return true;
}

/** Area names Google Geocoding placed in this phase. */
async function areasForPhase(db, phaseNumber) {
  const n = Number(phaseNumber);
  if (!n) return [];
  await ensurePhaseTable(db);
  const { rows } = await db.query(
    `SELECT area_name FROM google_phase_places
      WHERE phase_number = $1 AND phase_name IS NOT NULL`,
    [n]
  );
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const name = String(row.area_name || '').trim();
    const key = areaKey(name);
    if (!isSearchablePhaseArea(name) || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function splitPlaces(value) {
  return String(value || '')
    .split(/[,/|]|\s+&\s+|\s+\band\b\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Location strings worth sending to Google, most specific field first. */
function placeCandidates(row) {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    let text = String(raw || '').replace(/\bphase\s*(?:\d{1,2}|[ivx]{1,5})\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const key = areaKey(text);
    if (!key || key.length < 4 || seen.has(key)) return;
    if (SKIP_PLACE.test(key) || GENERIC_PLACE.test(key) || PHASE_IN_NAME.test(text)) return;
    seen.add(key);
    out.push(text);
  };
  push(row?.area);
  push(row?.location_text);
  push(row?.street_text);
  for (const tag of row?.place_tags || []) push(tag);
  for (const part of splitPlaces(row?.vicinity)) push(part);
  for (const part of splitPlaces(row?.location_text)) push(part);
  for (const part of splitPlaces(row?.street_text)) push(part);
  return out.slice(0, 8);
}

async function ensurePhaseTable(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS google_phase_places (
       area_key TEXT PRIMARY KEY,
       area_name TEXT NOT NULL,
       phase_name TEXT,
       phase_number SMALLINT,
       formatted_address TEXT,
       lat DOUBLE PRECISION,
       lng DOUBLE PRECISION,
       updated_at TIMESTAMPTZ DEFAULT NOW()
     )`
  );
}

async function geocodeAddress(address) {
  const key = process.env.GOOGLE_MAPS_API_KEY || '';
  if (!key) return { error: 'GOOGLE_MAPS_API_KEY missing' };
  const url = 'https://maps.googleapis.com/maps/api/geocode/json?' + new URLSearchParams({
    address,
    key,
    region: 'pk'
  });
  const res = await fetch(url);
  const data = await res.json();
  if (data.status !== 'OK' || !data.results?.[0]) {
    return { error: data.error_message || data.status || 'no result' };
  }
  const top = data.results[0];
  const nums = phaseNumbersFromComponents(top.address_components, top.formatted_address);
  const phaseNumber = nums.length === 1 ? nums[0] : null;
  return {
    phaseNumber,
    phaseName: phaseNameFromNumber(phaseNumber),
    formatted: top.formatted_address || null,
    components: top.address_components || [],
    lat: top.geometry?.location?.lat ?? null,
    lng: top.geometry?.location?.lng ?? null,
    error: nums.length > 1 ? 'multiple_phases' : null
  };
}

async function geocodePlace(place) {
  const queries = [`${place}, Karachi, Pakistan`, `${place}, DHA, Karachi, Pakistan`];
  if (/\bcomm\b/i.test(place)) {
    queries.push(`${place.replace(/\bcomm\b/gi, 'Commercial')}, DHA, Karachi, Pakistan`);
  }
  let last = { error: 'no result' };
  for (const address of queries) {
    const hit = await geocodeAddress(address);
    last = hit;
    if (hit.phaseNumber) return hit;
    if (hit.error === 'GOOGLE_MAPS_API_KEY missing' || /REQUEST_DENIED|API key/i.test(String(hit.error || ''))) {
      return hit;
    }
  }
  return last;
}

async function resolvePlace(db, place) {
  const key = areaKey(place);
  if (!key) return null;
  const cached = await db.query(
    `SELECT area_key, area_name, phase_name, phase_number FROM google_phase_places WHERE area_key = $1`,
    [key]
  );
  if (cached.rows[0]?.phase_name) return cached.rows[0];

  const geo = await geocodePlace(place);
  if (geo.error === 'GOOGLE_MAPS_API_KEY missing' || /REQUEST_DENIED|API key/i.test(String(geo.error || ''))) {
    return null;
  }
  await db.query(
    `INSERT INTO google_phase_places (
       area_key, area_name, phase_name, phase_number, formatted_address, lat, lng, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (area_key) DO UPDATE SET
       phase_name = EXCLUDED.phase_name,
       phase_number = EXCLUDED.phase_number,
       formatted_address = EXCLUDED.formatted_address,
       lat = EXCLUDED.lat,
       lng = EXCLUDED.lng,
       updated_at = NOW()`,
    [key, place, geo.phaseName || null, geo.phaseNumber || null, geo.formatted || null, geo.lat ?? null, geo.lng ?? null]
  );
  return { area_key: key, area_name: place, phase_name: geo.phaseName || null, phase_number: geo.phaseNumber || null };
}

function phasesNamedIn(text) {
  const nums = new Set();
  addPhaseNumbers(text, nums);
  for (const match of String(text || '').matchAll(/\bph\s*-?\s*(\d{1,2})\b/gi)) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 20) nums.add(n);
  }
  return [...nums];
}

function sharedHeaderPhases(rows) {
  const lists = rows.map((row) => phasesNamedIn(row.listing_excerpt)).filter((list) => list.length);
  if (lists.length < 2) return new Set();
  const [first, ...rest] = lists;
  return new Set(first.filter((n) => rest.every((list) => list.includes(n))));
}

function isBareStreet(text) {
  const key = areaKey(text);
  return /^(?:street|st|lane|ln|road)\s*\d+$/.test(key) || /^\d+(?:st|nd|rd|th)?\s+(?:street|st|lane|ln)$/.test(key);
}

/** Place names on this offer, not the shared header and not a bare street number. */
function offerPlaceNames(row) {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    const key = areaKey(text);
    if (!key || key.length < 4 || seen.has(key) || isBareStreet(text)) return;
    if (SKIP_PLACE.test(key) || GENERIC_PLACE.test(key)) return;
    if (!/\b(khayaban|khyaban|commercial|comm|zone|sahil|sector|block)\b/i.test(text)) return;
    seen.add(key);
    out.push(text);
  };
  const excerpt = String(row?.listing_excerpt || '');
  const named = excerpt.match(
    /\b(?:khayaban(?:\s*-?\s*e)?\s*-?\s*[a-z]{3,}|zone\s+[a-e]|sahil(?:\s+commercial)?|[a-z]{4,}(?:\s+[a-z]{3,})?\s+commercial(?:\s+area)?)\b/gi
  ) || [];
  for (const name of named) push(name);
  for (const place of placeCandidates(row)) push(place);
  return out.slice(0, 4);
}

function replacePhaseMentions(text, from, to) {
  if (!text || from == null || Number(from) === Number(to)) return text;
  const roman = Object.entries(ROMAN_PHASE).find(([, n]) => n === Number(from));
  let out = String(text).replace(
    new RegExp(`\\b((?:dha|defence|defense)\\s+)?phase\\s*0*${Number(from)}\\b`, 'ig'),
    (_, prefix) => `${prefix || ''}Phase ${to}`
  );
  if (roman) {
    out = out.replace(
      new RegExp(`\\b((?:dha|defence|defense)\\s+)?phase\\s+${roman[0]}\\b`, 'ig'),
      (_, prefix) => `${prefix || ''}Phase ${to}`
    );
  }
  return out;
}

function rewriteListingPhase(row, next) {
  const previous = row.phase;
  for (const field of ['vicinity', 'location_text', 'street_text', 'summary']) {
    row[field] = replacePhaseMentions(row[field], previous, next);
  }
  const tags = (Array.isArray(row.place_tags) ? row.place_tags : [])
    .map((tag) => replacePhaseMentions(tag, previous, next));
  const phaseName = phaseNameFromNumber(next);
  if (!tags.some((tag) => areaKey(tag) === areaKey(phaseName))) tags.push(phaseName);
  const seen = new Set();
  row.place_tags = tags.filter((tag) => {
    const key = areaKey(tag);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  row.phase = next;
}

function localPlacePhase(place) {
  const { areaOnlyPhases } = require('../phaseTerritory');
  const phases = areaOnlyPhases({ is_property: true, area: place, listing_excerpt: place });
  return phases.length === 1 ? phases[0] : null;
}

/**
 * Several offers under one phase header. A known local phase for a named place
 * replaces the header when it is different. An offer that writes its own
 * phase keeps that phase. Google is not asked.
 */
async function correctSplitListingPhases(rows, lookup) {
  if (!Array.isArray(rows)) return rows;
  const props = rows.filter((row) => row && row.is_property);
  if (props.length < 2) return rows;
  const headerPhases = sharedHeaderPhases(props);
  const ask = lookup || localPlacePhase;
  const cache = new Map();
  for (const row of props) {
    try {
      const { isBtkKarachiText, parsePrecincts } = require('./btkPrecincts');
      const blob = [row.area, row.vicinity, row.listing_excerpt, ...(row.place_tags || [])].join(' ');
      if (isBtkKarachiText(blob) || parsePrecincts(row.listing_excerpt || blob).length) continue;
    } catch (_) { /* optional */ }
    const own = phasesNamedIn(row.listing_excerpt).filter((n) => !headerPhases.has(n));
    if (own.length) continue;
    const phases = new Set();
    let matchedPlace = '';
    for (const place of offerPlaceNames(row)) {
      const key = areaKey(place);
      if (!cache.has(key)) {
        try {
          cache.set(key, await ask(place));
        } catch (err) {
          console.info(`[extract] local phase lookup failed for "${place}": ${String(err.message || err).slice(0, 120)}`);
          cache.set(key, null);
        }
      }
      const n = Number(cache.get(key));
      if (!n) continue;
      phases.add(n);
      if (!matchedPlace) matchedPlace = place;
    }
    if (phases.size !== 1) continue;
    const next = [...phases][0];
    if (next === row.phase) continue;
    const previous = row.phase;
    rewriteListingPhase(row, next);
    console.info(`[extract] listing "${matchedPlace}" is Phase ${next}, not Phase ${previous == null ? 'null' : previous}`);
  }
  return rows;
}

function applyPhase(row, n) {
  if (n < 1 || n > 20) return false;
  const phaseName = phaseNameFromNumber(n);
  row.phase = n;
  const tags = Array.isArray(row.place_tags) ? row.place_tags.slice() : [];
  if (!tags.some((t) => String(t).toLowerCase() === phaseName.toLowerCase())) tags.push(phaseName);
  row.place_tags = tags;
  return true;
}

function skipGoogleDhaPhaseFill(row) {
  const blob = [row?.area, row?.vicinity, row?.location_text, row?.street_text, row?.listing_excerpt, ...(row?.place_tags || [])].join(' ');
  try {
    const { isBtkKarachiText, parsePrecincts } = require('./btkPrecincts');
    if (isBtkKarachiText(blob) || parsePrecincts(blob).length) return true;
  } catch (_) { /* optional */ }
  if (/\bclifton\b/i.test(blob) && !/\b(dha|defence|defense)\b/i.test(blob)) return true;
  if (/\bdefence view\b|\bdefense view\b/i.test(blob)) return true;
  return false;
}

function statedPhasesInListing(row) {
  const nums = new Set();
  const bits = [row?.area, row?.vicinity, row?.location_text, row?.street_text, row?.listing_excerpt];
  for (const bit of bits) addPhaseNumbers(bit, nums);
  return [...nums];
}

/**
 * Keep a phase the listing itself wrote. Do not ask Google, and do not
 * invent a Phase N search tag from a map result.
 */
async function fillMissingPhases(_db, rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  for (const row of rows) {
    if (!row?.is_property || row.phase != null) continue;
    if (skipGoogleDhaPhaseFill(row)) continue;
    const stated = statedPhasesInListing(row);
    if (stated.length === 1) applyPhase(row, stated[0]);
  }
  return rows;
}

function isOnlyPhaseLabel(name, phaseNumber) {
  const key = areaKey(name);
  const n = String(phaseNumber);
  return (
    key === `phase ${n}` ||
    key === `dha phase ${n}` ||
    key === `defence phase ${n}` ||
    key === `defense phase ${n}`
  );
}

const BARE_STEM_BLOCK = new Set([
  'muslim', 'hilal', 'iqbal', 'tariq', 'hafiz', 'corner', 'creek', 'main', 'phase',
  'street', 'commercial', 'avenue', 'lane', 'road', 'block', 'area', 'market', 'industrial',
  'bahria', 'gizri', 'saba', 'park', 'homes', 'views', 'florida', 'emaar', 'sector'
]);

const EXTRA_PHASE_AREAS = {
  2: ['A Market', 'B Market'],
  5: ['Saba Commercial', 'Saba Commercial Area'],
  8: ['Zone A', 'Zone B', 'Zone C', 'Zone D', 'Zone E', 'Khayaban-e-Arafat', 'Arafat', 'D Cutting']
};

/** A real place label. Drops message scraps such as "off Faisal". */
function isPhaseAreaLabel(name) {
  const text = String(name || '').trim();
  if (!isSearchablePhaseArea(text)) return false;
  if (/^(off|near|before|after|behind|opposite|opp|touch|main)\b/i.test(text)) return false;
  if (/\b(off|before|touch|demand|yards?)\b/i.test(text)) return false;
  if (/\bphase\b/i.test(text) && !/\b(commercial|khayaban|street|avenue|lane|road|boulevard)\b/i.test(text)) return false;
  return true;
}

/**
 * A place we can show as a phase chip and match in search.
 * Streets, plot codes, and ad scraps are not areas.
 */
function isPhaseAreaChip(name) {
  if (!isPhaseAreaLabel(name)) return false;
  const key = areaKey(name);
  if (/\b(payment|weeks?|plot|apartment|apartments|tower|towers|homes|properties|masjid|villa|villas|emaar|views|park)\b/.test(key)) return false;
  if (/^[a-z]{1,3}-?\d+[a-z]?$/.test(key)) return false;
  if (/^(street|st|lane|ln|sector|block|road|belt)\b/.test(key)) return false;
  if (/\b(street|lane|sector|block)\s*-?\s*\d/.test(key)) return false;
  if (/\b\d+(st|nd|rd|th)\s+(street|lane|road)\b/.test(key)) return false;
  if (/\b(bahria|hafiz|gizri|al ?murtaza|commercial avenue)\b/.test(key)) return false;
  if (/^(dha|defence|defense)\s+phase\s+\d+(\s+commercial)?$/.test(key)) return false;
  if (/^commercial\s+(lanes?|areas?|streets?)$/.test(key)) return false;
  if (/^(commercial|market|zone|cutting|khayaban|khyaban)$/.test(key)) return false;
  if (/\b(street|lane|road)\b/.test(key) && !/\b(commercial|market)\b/.test(key)) return false;
  if (/\b(commercial|khayaban|khyaban|market|zone|cutting)\b/.test(key)) return true;
  return false;
}

function phaseChildren(phaseNumber) {
  const data = require('../data/dhaKarachiRegions.json');
  const region = (data.regions || []).find((r) => r.parent_key === `phase-${Number(phaseNumber)}`);
  return Array.isArray(region?.children) ? region.children : [];
}

/** Place names worth asking Google about for this phase. Phase aliases are skipped. */
function phasePlaceCandidates(phaseNumber) {
  const seen = new Set();
  const out = [];
  for (const raw of phaseChildren(phaseNumber)) {
    const name = String(raw || '').trim();
    const key = areaKey(name);
    if (!key || seen.has(key) || isOnlyPhaseLabel(name, phaseNumber)) continue;
    const stripped = key
      .replace(/\b(dha|defence|defense|ph)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped === `phase ${phaseNumber}` || stripped === String(phaseNumber)) continue;
    if (!isPhaseAreaLabel(name)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function areaStem(name) {
  const parts = areaKey(name)
    .split(' ')
    .filter((w) => w && !['e', 'khayaban', 'khyaban', 'commercial', 'lane', 'street', 'avenue', 'road', 'area'].includes(w));
  return parts[parts.length - 1] || areaKey(name);
}

function titlePlace(name) {
  return String(name || '')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\bE\b/g, 'e');
}

function labelScore(name) {
  let score = 0;
  if (/commercial/i.test(name)) score += 50;
  if (/tauheed/i.test(name)) score += 2;
  if (/khayaban/i.test(name)) score += 30;
  if (/\bmarket\b/i.test(name)) score += 20;
  const len = String(name || '').length;
  score += len <= 28 ? Math.max(0, 24 - len) : -len;
  return score;
}

/** One readable name per place, for the results row. */
function labelsFromConfirmed(names) {
  const groups = new Map();
  for (const name of names || []) {
    if (!isPhaseAreaChip(name)) continue;
    const rawStem = areaStem(name);
    const stem = rawStem === 'toheed' || rawStem === 'touheed' || rawStem === 'tuheed'
      ? 'tauheed'
      : rawStem === 'bader'
        ? 'badar'
        : rawStem;
    if (!groups.has(stem)) groups.set(stem, []);
    groups.get(stem).push(name);
  }
  const labels = [];
  for (const list of groups.values()) {
    const best = list.slice().sort((a, b) => labelScore(b) - labelScore(a))[0];
    labels.push(titlePlace(best));
  }
  return labels;
}

/** Search strings: the confirmed names, plus a short stem when ads only say "Bukhari". */
function searchTermsFromConfirmed(names) {
  const seen = new Set();
  const out = [];
  const push = (name) => {
    const text = String(name || '').trim();
    const key = areaKey(text);
    if (!key || seen.has(key) || !isPhaseAreaChip(text)) return;
    seen.add(key);
    out.push(text);
  };
  const skipStem = new Set(['e', 'khayaban', 'khyaban', 'commercial', 'lane', 'lanes', 'street', 'avenue', 'road', 'area']);
  for (const name of names || []) {
    push(name);
    for (const stem of areaKey(name).split(' ')) {
      if (skipStem.has(stem) || stem.length < 4 || BARE_STEM_BLOCK.has(stem)) continue;
      push(stem);
    }
  }
  return out;
}

function looksLikePhaseArea(name, types) {
  if (!isSearchablePhaseArea(name)) return false;
  const typeText = (types || []).join(' ');
  if (/neighborhood|sublocality|political|route|locality|geocode/.test(typeText)) return true;
  return /\b(commercial|khayaban|khyaban|street|lane|avenue|boulevard|block|sector|zone|extension|ext)\b/i.test(name);
}

/** Area names from a Places Text Search payload for one DHA phase. */
function collectPhaseAreaNames(results, phaseNumber) {
  const want = Number(phaseNumber);
  const seen = new Set();
  const out = [];
  const push = (name) => {
    const text = String(name || '').trim();
    if (!looksLikePhaseArea(text) || isOnlyPhaseLabel(text, want)) return;
    const key = areaKey(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(text);
  };

  for (const result of results || []) {
    const blob = `${result?.name || ''} ${result?.formatted_address || ''}`;
    const nums = new Set();
    addPhaseNumbers(blob, nums);
    if (nums.size && !nums.has(want)) continue;
    const mentionsDha = /\b(dha|d\.h\.a|defence|defense)\b/i.test(blob);
    if (!nums.has(want) && !mentionsDha) continue;
    push(result?.name);
    for (const part of String(result?.formatted_address || '').split(',')) push(part);
  }
  return out;
}

async function ensurePhaseAreaSetTable(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS google_phase_area_sets (
       phase_number SMALLINT PRIMARY KEY,
       area_names TEXT[] NOT NULL DEFAULT '{}',
       updated_at TIMESTAMPTZ DEFAULT NOW()
     )`
  );
}

async function googleGet(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const data = await res.json();
  return data;
}

/** Chips and match terms for one phase: real areas only, plus the known map names. */
function phaseAreaResult(phaseNumber, names) {
  const seen = new Set();
  const clean = [];
  const mapNames = [...phasePlaceCandidates(phaseNumber), ...(EXTRA_PHASE_AREAS[phaseNumber] || [])];
  const childKeys = new Set(mapNames.map((name) => areaKey(name)));
  const childStems = new Set();
  for (const name of mapNames) {
    for (const stem of areaKey(name).split(' ')) {
      if (stem.length >= 4 && !BARE_STEM_BLOCK.has(stem)) childStems.add(stem);
    }
  }
  const push = (name) => {
    const text = String(name || '').trim();
    const key = areaKey(text);
    if (!key || seen.has(key) || isOnlyPhaseLabel(text, phaseNumber)) return;
    const stem = areaStem(text);
    const folded = stem === 'toheed' || stem === 'touheed' || stem === 'tuheed' ? 'tauheed' : stem === 'bader' ? 'badar' : stem;
    const onMap = childKeys.has(key);
    const knownStem = childStems.has(stem) || childStems.has(folded);
    if (onMap) {
      if (!isPhaseAreaChip(text)) return;
    } else if (!isPhaseAreaChip(text) || !knownStem) {
      return;
    }
    seen.add(key);
    clean.push(text);
  };
  for (const name of names || []) push(name);
  for (const name of mapNames) push(name);
  return {
    names: clean,
    areas: searchTermsFromConfirmed(clean),
    labels: labelsFromConfirmed(clean)
  };
}

function foldAreaKey(name) {
  return areaKey(name).replace(/\b(toheed|touheed|tuheed)\b/g, 'tauheed').replace(/\b(bader|badr)\b/g, 'badar').replace(/\bkhada\b/g, 'khadda').replace(/\b(sehar|sahar)\b/g, 'seher').replace(/\b(bokhari)\b/g, 'bukhari').replace(/\b(itihad|ittehaad|ethad|etihad|eithad)\b/g, 'ittehad').replace(/\b(khy|khe|khyaban|khu)\b/g, 'khayaban').replace(/\bst\b/g, 'street').replace(/\bdarakshan\b/g, 'darakhshan').replace(/\bshahid\b/g, 'shaheed').replace(/\b(ayobia|ayubi|ayubia)\b/g, 'ayobiya').replace(/\b(chota|chhota)\b/g, 'small').replace(/\bsea\s*view\b/g, 'seaview');
}

const GENERIC_QUERY_WORDS = new Set([
  'karachi', 'pakistan', 'dha', 'defence', 'defense', 'defance', 'city', 'town',
  'area', 'block', 'sector', 'commercial', 'market', 'phase', 'street', 'road',
  'lane', 'khayaban', 'khyaban', 'extension', 'main', 'near', 'south', 'north',
  'east', 'west', 'avenue', 'comm', 'park', 'villa', 'villas', 'apartment',
  'apartments', 'shaheed', 'shahid', 'staff', 'course', 'view', 'golf'
]);

/** Khadda Market, Stadium Commercial, and Delton/Dalton are one Phase 5 place. */
const KHADDA_FAMILY_TERMS = [
  'khadda market', 'khada market', 'khadda', 'khada',
  'stadium commercial', 'stadium comm',
  'delton commercial', 'dalton commercial', 'deltons commercial', 'daltons commercial',
  'delton', 'dalton', 'deltons', 'daltons'
];
const KHADDA_FAMILY_TOKENS = [
  'khadda', 'khada', 'stadium commercial', 'stadium comm',
  'delton', 'dalton', 'deltons', 'daltons'
];

function isKhaddaFamilyQuery(query) {
  const key = areaKey(query);
  if (!key) return false;
  if (/\b(?:khadda|khada)\b/.test(key)) return true;
  if (/\bstadium\s+comm(?:ercial)?\b/.test(key)) return true;
  if (/\b(?:deltons?|daltons?)\b/.test(key)) return true;
  return false;
}

function khaddaFamilySearch() {
  return {
    areas: KHADDA_FAMILY_TERMS.slice(),
    tokens: KHADDA_FAMILY_TOKENS.slice(),
    labels: ['Khadda Market', 'Stadium Commercial', 'Delton Commercial']
  };
}

const TOKEN_PAIRS = [
  ['tauheed', 'toheed'], ['tauheed', 'touheed'], ['tauheed', 'tuheed'],
  ['badar', 'badr'], ['badar', 'bader'],
  ['khadda', 'khada'],
  ['seher', 'sehar'], ['seher', 'sahar'],
  ['bukhari', 'bokhari'],
  ['ittehad', 'itihad'], ['ittehad', 'ittehaad']
];

/** Words that identify one place. A bare name stays broad. A named commercial, avenue, or khayaban stays specific. */
function specificAreaTokens(query) {
  if (isKhaddaFamilyQuery(query)) return khaddaFamilySearch().tokens;
  const key = foldAreaKey(query);
  if (/\bdha city\b/.test(key) || key === 'dck') return ['dha city', 'dck'];
  const kind = /\bcommercial\b/.test(key) ? 'commercial' : /\bavenue\b/.test(key) ? 'avenue' : /\bkhayaban\b/.test(key) ? 'khayaban' : '';
  if (kind) {
    const names = key.split(' ').filter((word) => word.length >= 3 && !GENERIC_QUERY_WORDS.has(word) && word !== 'avenue' && !/^\d+$/.test(word));
    if (names.length) {
      const name = names.join(' ');
      if (kind === 'commercial') return [`${name} commercial`, `${name} comm`];
      if (kind === 'avenue') return [`${name} avenue`, `${name} ave`];
      return [`khayaban e ${name}`, `khayaban ${name}`];
    }
  }
  const words = key.split(' ').filter((word) => word.length >= 3 && !GENERIC_QUERY_WORDS.has(word));
  const tokens = new Set();
  if (words.length) tokens.add(words.join(' '));
  for (const word of words) {
    tokens.add(word);
    for (const [left, right] of TOKEN_PAIRS) {
      if (word === left) tokens.add(right);
      if (word === right) tokens.add(left);
    }
  }
  if (!tokens.size) {
    const phrase = key.replace(/\b(karachi|pakistan)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (phrase) tokens.add(phrase);
  }
  return [...tokens];
}

function labelHasAreaToken(label, tokens) {
  const key = foldAreaKey(label);
  return (tokens || []).some((token) => token && key.includes(token));
}

/**
 * A named-place search matches that place and its spellings.
 * Neighboring commercials returned by the map stay out of the inventory query.
 */
function specificAreaTerms(query, labels) {
  if (isKhaddaFamilyQuery(query)) {
    const family = khaddaFamilySearch();
    const kept = (labels || []).filter((label) => labelHasAreaToken(label, family.tokens));
    const areas = family.areas.slice();
    const seen = new Set(areas.map((name) => areaKey(name)));
    for (const label of kept) {
      const key = areaKey(label);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      areas.push(label);
    }
    return { areas, labels: kept.length ? kept : family.labels, tokens: family.tokens };
  }
  const tokens = specificAreaTokens(query);
  const kept = (labels || []).filter((label) => labelHasAreaToken(label, tokens));
  const seen = new Set();
  const areas = [];
  const push = (term) => {
    const text = String(term || '').trim();
    const key = areaKey(text);
    if (!key || key.length < 4 || seen.has(key)) return;
    if (!labelHasAreaToken(text, tokens)) return;
    seen.add(key);
    areas.push(text);
  };
  for (const token of tokens) push(token);
  for (const label of kept) {
    for (const term of spellingVariants(label)) push(term);
    push(String(label).replace(/\s+area$/i, ''));
  }
  const shown = kept.length ? kept : [titlePlace(String(query || '').replace(/\bkarachi\b/ig, ' ').replace(/\s+/g, ' ').trim())].filter(Boolean);
  return { areas, labels: shown, tokens };
}

function spellingVariants(name) {
  const text = String(name || '').trim();
  const variants = [text];
  const key = areaKey(text);
  if (/\btauheed\b/.test(key)) {
    variants.push(text.replace(/tauheed/ig, 'Toheed'));
    variants.push(text.replace(/tauheed/ig, 'Touheed'));
  }
  if (/\b(toheed|touheed|tuheed)\b/.test(key)) {
    variants.push(text.replace(/to+u?heed/ig, 'Tauheed'));
  }
  if (/\bbader\b/.test(key)) variants.push(text.replace(/bader/ig, 'Badar'));
  return variants;
}

/** Area names written in a Google place result for this phase. Shops and other phases are skipped. */
function tagsFromGooglePlaces(results, phaseNumber) {
  const want = Number(phaseNumber);
  const groups = new Map();
  const take = (raw) => {
    let text = String(raw || '').replace(/\s+/g, ' ').trim();
    text = text.replace(/^[A-Za-z]\s+(?=[A-Za-z])/, '').trim();
    text = text.replace(/^(?:d\.?\s*h\.?\s*a\.?|dha|defence|defense)\s+/i, '').trim();
    text = text.replace(/^phase\s+\d+\s+/i, '').trim();
    const lead = /^(housing|defence|defense|authority|area|commercial|phase|street|lane|road|the|and|of)\s+/i;
    while (lead.test(text)) text = text.replace(lead, '').trim();
    if (!text || isOnlyPhaseLabel(text, want)) return;
    const key = foldAreaKey(text);
    if (!key || key.length < 4) return;
    if (/^(defence|defense|dha)(\s+v|\s+\d+)?$/.test(key)) return;
    if (/\b(kfc|restaurant|cafe|salon|bakery|shop|supermarket|greeno|mini|super|cloth|bahria)\b/.test(key)) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(text);
  };

  const areaRe = /\b([A-Za-z]+(?:\s+[A-Za-z]+){0,3}\sCommercial(?:\s+Area)?)\b/gi;
  const marketRe = /\b([A-Za-z]+(?:\s+[A-Za-z]+){0,2}\sMarket)\b/gi;
  const khayabanRe = /\bKhayaban(?:-e-|\s+e\s+)[A-Za-z]+\b/gi;
  const sectorRe = /\bSector\s*[0-9]{1,2}\s*[A-Za-z]?\b/gi;
  for (const result of results || []) {
    const address = `${result?.formatted_address || ''} ${result?.vicinity || ''}`;
    const blob = `${result?.name || ''} ${address}`;
    const nums = new Set();
    addPhaseNumbers(blob, nums);
    if (want) {
      const roman = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'][want] || '';
      const romanHit = roman && new RegExp(`\\bdefence\\s+${roman}\\b`, 'i').test(blob);
      const mentionsWant = nums.has(want) || romanHit;
      const otherOnly = nums.size > 0 && !nums.has(want);
      if (!mentionsWant || otherOnly) continue;
    }
    for (const match of address.matchAll(areaRe)) take(match[1]);
    for (const match of address.matchAll(marketRe)) take(match[1]);
    for (const match of address.matchAll(khayabanRe)) take(match[0]);
    for (const match of address.matchAll(sectorRe)) take(match[0]);
    const name = String(result?.name || '').trim();
    if (/^[A-Za-z]+(?:\s+[A-Za-z]+){0,3}\sCommercial(?:\s+Area)?$/i.test(name)) take(name);
    if (/^[A-Za-z]+\sMarket$/i.test(name)) take(name);
  }

  const labels = [];
  for (const list of groups.values()) {
    const best = list.slice().sort((a, b) => {
      const as = /commercial area/i.test(a) ? 2 : /market|khayaban/i.test(a) ? 1 : 0;
      const bs = /commercial area/i.test(b) ? 2 : /market|khayaban/i.test(b) ? 1 : 0;
      return bs - as || a.length - b.length;
    })[0];
    labels.push(titlePlace(best));
  }
  return labels.sort((a, b) => a.localeCompare(b, 'en'));
}

function phaseFromQuery(query) {
  const nums = new Set();
  addPhaseNumbers(query, nums);
  return nums.size === 1 ? [...nums][0] : null;
}

const liveLocationCache = new Map();

/**
 * Live Google places for any search. Nothing is written to the database.
 * labels are the locations to show. areas are the tags used to pick inventory.
 */
async function googleLocationsForQuery(query) {
  const text = String(query || '').trim();
  if (!text) return { areas: [], labels: [] };
  const key = `q-${areaKey(text)}`;
  const cached = liveLocationCache.get(key);
  if (cached && Date.now() - cached.at < 2 * 60 * 1000) return cached.value;
  if (discoverInflight.has(key)) return discoverInflight.get(key);
  const job = googleLocationsForQueryOnce(text)
    .then((value) => {
      liveLocationCache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => discoverInflight.delete(key));
  discoverInflight.set(key, job);
  return job;
}

async function googleLocationsForPhase(phaseNumber) {
  const n = Number(phaseNumber);
  if (!n) return { areas: [], labels: [] };
  return googleLocationsForQuery(`DHA Phase ${n}`);
}

async function googleLocationsForQueryOnce(query) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
  if (!apiKey) return { areas: [], labels: [] };
  const q = /karachi/i.test(query) ? query : `${query} Karachi`;
  const textUrl = (text, extra) => 'https://maps.googleapis.com/maps/api/place/textsearch/json?' + new URLSearchParams({
    query: text,
    region: 'pk',
    key: apiKey,
    ...(extra || {})
  });
  let results = [];
  try {
    const centerData = await googleGet(textUrl(q));
    results = results.concat(centerData.results || []);
    const center = centerData.results?.[0]?.geometry?.location;
    if (center) {
      const bias = { location: `${center.lat},${center.lng}`, radius: '4500' };
      const extras = ['commercial area', 'khayaban', 'market', 'sector', 'block', 'street'];
      const pages = await Promise.all(extras.map((word) => googleGet(textUrl(`${word} ${q}`, bias)).catch(() => ({ results: [] }))));
      for (const page of pages) results = results.concat(page.results || []);
    }
  } catch (_) {
    return { areas: [], labels: [] };
  }
  const phase = phaseFromQuery(query);
  let pool = results;
  if (!phase) {
    const tokens = areaKey(query).split(' ').filter((word) => word.length >= 4 && !['karachi', 'pakistan', 'dha', 'defence', 'defense'].includes(word));
    if (tokens.length) {
      pool = results.filter((result) => {
        const blob = areaKey(`${result?.name || ''} ${result?.formatted_address || ''} ${result?.vicinity || ''}`);
        return tokens.some((token) => blob.includes(token));
      });
    }
  }
  const labels = tagsFromGooglePlaces(pool, phase || 0);
  if (!phase) {
    return specificAreaTerms(query, labels);
  }
  const seen = new Set();
  const areas = [];
  const push = (term) => {
    const text = String(term || '').trim();
    const key = areaKey(text);
    if (!key || key.length < 4 || seen.has(key)) return;
    seen.add(key);
    areas.push(text);
  };
  for (const label of labels) {
    for (const term of spellingVariants(label)) push(term);
    push(String(label).replace(/\s+area$/i, ''));
    for (const stem of areaKey(label).split(' ')) {
      if (stem.length >= 5 && !BARE_STEM_BLOCK.has(stem)) push(stem);
    }
  }
  push(`phase ${phase}`);
  push(`dha phase ${phase}`);
  return { areas, labels, tokens: [] };
}

/** Ask Google which place names sit in this DHA phase. Cached for a day. */
async function discoverPhaseAreas(db, phaseNumber) {
  const n = Number(phaseNumber);
  if (!n) return { areas: [], labels: [] };
  const key = String(n);
  if (discoverInflight.has(key)) return discoverInflight.get(key);
  const job = discoverPhaseAreasOnce(db, n).finally(() => discoverInflight.delete(key));
  discoverInflight.set(key, job);
  return job;
}

const discoverInflight = new Map();

async function discoverPhaseAreasOnce(db, phaseNumber) {
  await ensurePhaseTable(db);
  await ensurePhaseAreaSetTable(db);
  const cached = await db.query(
    `SELECT area_names, updated_at FROM google_phase_area_sets WHERE phase_number = $1`,
    [phaseNumber]
  );
  const row = cached.rows[0];
  const fresh = row && Date.now() - new Date(row.updated_at).getTime() < 24 * 60 * 60 * 1000;
  const cachedNames = Array.isArray(row?.area_names) ? row.area_names : [];
  const cacheOk = fresh && cachedNames.length >= 8 && cachedNames.every((name) => isPhaseAreaLabel(name));
  if (cacheOk) {
    const found = phaseAreaResult(phaseNumber, cachedNames);
    return { areas: found.areas, labels: found.labels };
  }

  const known = (await areasForPhase(db, phaseNumber)).filter((name) => isPhaseAreaLabel(name));
  const candidates = phasePlaceCandidates(phaseNumber);
  const confirmed = [];
  const queue = candidates.slice();
  async function confirmWorker() {
    while (queue.length) {
      const name = queue.shift();
      try {
        const hit = await resolvePlace(db, name);
        if (Number(hit?.phase_number) === Number(phaseNumber)) confirmed.push(name);
      } catch (_) {}
    }
  }
  await Promise.all([confirmWorker(), confirmWorker(), confirmWorker(), confirmWorker()]);

  let discovered = [];
  const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
  if (apiKey) {
    const queries = [
      `DHA Phase ${phaseNumber} Karachi`,
      `commercial area DHA Phase ${phaseNumber} Karachi`
    ];
    const pages = await Promise.all(queries.map(async (q) => {
      try {
        const url = 'https://maps.googleapis.com/maps/api/place/textsearch/json?' + new URLSearchParams({
          query: q,
          region: 'pk',
          key: apiKey
        });
        const data = await googleGet(url);
        if (data.status && data.status !== 'OK' && data.status !== 'ZERO_RESULTS') return [];
        return data.results || [];
      } catch (_) {
        return [];
      }
    }));
    discovered = collectPhaseAreaNames(pages.flat(), phaseNumber).filter((name) => isPhaseAreaLabel(name));
  }

  const seen = new Set();
  const confirmedNames = [];
  for (const name of [...confirmed, ...discovered, ...known, ...(EXTRA_PHASE_AREAS[phaseNumber] || [])]) {
    const text = String(name || '').trim();
    const akey = areaKey(text);
    if (!isPhaseAreaLabel(text) || isOnlyPhaseLabel(text, phaseNumber) || seen.has(akey)) continue;
    seen.add(akey);
    confirmedNames.push(text);
  }
  const found = phaseAreaResult(phaseNumber, confirmedNames);
  if (found.names.length) {
    await db.query(
      `INSERT INTO google_phase_area_sets (phase_number, area_names, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (phase_number) DO UPDATE SET
         area_names = EXCLUDED.area_names,
         updated_at = NOW()`,
      [phaseNumber, found.names]
    );
  }
  return { areas: found.areas, labels: found.labels };
}

function isNonDhaAreaName(name) {
  const k = areaKey(name);
  if (!k) return true;
  // Bahria / BTK must never appear as a DHA sub-area chip or match key.
  if (/\b(bahria|btk|precinct)\b/.test(k)) return true;
  if (/^(tower|estate|area|commercial|comm|street|st|lane|road|western)$/.test(k)) return true;
  return false;
}

async function discoverDhaAreas(db) {
  const phases = [1, 2, 4, 5, 6, 7, 8];
  const found = await Promise.all(phases.map((n) => discoverPhaseAreas(db, n)));
  const seen = new Set();
  const areas = [];
  const labels = [];
  for (const set of found) {
    for (const name of set.areas || []) {
      if (isNonDhaAreaName(name)) continue;
      const key = areaKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      areas.push(name);
    }
    for (const name of set.labels || []) {
      if (isNonDhaAreaName(name)) continue;
      const key = `label:${areaKey(name)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      labels.push(name);
    }
  }
  return { areas, labels };
}

const SPELL_GENERIC = new Set([
  'commercial', 'comm', 'area', 'khayaban', 'khyaban', 'street', 'st', 'lane', 'road',
  'avenue', 'block', 'phase', 'market', 'society', 'dha', 'defence', 'defense', 'defance',
  'housing', 'authority', 'officers', 'pakistan', 'karachi', 'e'
]);
const SPELL_VOWELS = ['a', 'e', 'i', 'o', 'u'];

function isDefenceKarachiText(text) {
  const blob = String(text || '').toLowerCase();
  const dha = /\b(dha|d\.h\.a|defence|defense)\b/.test(blob);
  const karachi = /\bkarachi\b/.test(blob) || dha;
  return dha && karachi;
}

function consonantKey(word) {
  return String(word || '').toLowerCase().replace(/[^a-z]/g, '').replace(/[aeiou]/g, '');
}

function distinctiveStem(phrase) {
  const words = areaKey(phrase).split(' ').filter((word) => word && !SPELL_GENERIC.has(word) && word.length >= 4);
  return words.sort((a, b) => b.length - a.length)[0] || '';
}

function isDhaParentName(name) {
  const key = areaKey(name);
  if (!key) return true;
  if (/^(dha|defence|defense|defance)( karachi| pakistan)?$/.test(key)) return true;
  if (/defence housing authority|pakistan defence|dha phase /.test(key)) return true;
  return false;
}

/** Vowel spellings of one Defence place: seher / sehar / sahar commercial. */
function areaSpellingTerms(canonical, typed) {
  const clean = (value) => areaKey(value).replace(/\bcomm\b/g, 'commercial');
  const base = clean(canonical);
  const typedKey = clean(typed);
  if (!base) return [];
  const words = base.split(' ').filter(Boolean);
  const withoutArea = words.filter((word) => word !== 'area').join(' ');
  const stems = words.filter((word) => !SPELL_GENERIC.has(word) && word.length >= 4);
  const stem = stems.sort((a, b) => b.length - a.length)[0] || '';
  const variants = new Set([base, withoutArea, typedKey].filter(Boolean));
  if (stem) {
    const skeleton = consonantKey(stem);
    const candidates = new Set([stem]);
    const chars = stem.split('');
    const vowelSlots = [];
    chars.forEach((ch, index) => {
      if ('aeiou'.includes(ch)) vowelSlots.push(index);
    });
    let lattice = [chars.slice()];
    for (const index of vowelSlots.slice(0, 3)) {
      const next = [];
      const choices = new Set([chars[index], 'a', 'e']);
      for (const form of lattice) {
        for (const vowel of choices) {
          const copy = form.slice();
          copy[index] = vowel;
          next.push(copy);
        }
      }
      lattice = next;
    }
    for (const form of lattice) candidates.add(form.join(''));
    chars.forEach((ch, index) => {
      if (!'aeiou'.includes(ch)) return;
      for (const vowel of SPELL_VOWELS) {
        const copy = chars.slice();
        copy[index] = vowel;
        candidates.add(copy.join(''));
      }
      candidates.add(chars.filter((_, i) => i !== index).join(''));
    });
    for (let index = 1; index < stem.length; index += 1) {
      for (const vowel of SPELL_VOWELS) {
        const copy = chars.slice();
        copy.splice(index, 0, vowel);
        candidates.add(copy.join(''));
      }
    }
    const tail = words.filter((word) => word !== stem && word !== 'area');
    for (const word of candidates) {
      if (word[0] !== stem[0] || consonantKey(word) !== skeleton || Math.abs(word.length - stem.length) > 2) continue;
      variants.add(tail.length ? `${word} ${tail.join(' ')}` : word);
      if (words.includes('commercial')) variants.add(`${word} commercial`);
      if (word.length >= 5) variants.add(word);
    }
  }
  return [...variants].map((term) => term.replace(/\s+/g, ' ').trim()).filter((term) => term.length >= 4);
}

function nameMatchesQuery(name, query) {
  const want = consonantKey(distinctiveStem(query));
  const got = consonantKey(distinctiveStem(name));
  if (!want || !got) return false;
  return want === got;
}

function defencePlaceName(geo, query) {
  if (!geo || geo.error === 'GOOGLE_MAPS_API_KEY missing') return null;
  const formatted = geo.formatted || '';
  if (!isDefenceKarachiText(formatted)) return null;
  const prefer = ['neighborhood', 'sublocality_level_1', 'sublocality', 'route'];
  const found = [];
  for (const type of prefer) {
    const hit = (geo.components || []).find((component) => (component.types || []).includes(type));
    const name = String(hit?.long_name || '').trim();
    if (name) found.push(name);
  }
  const first = formatted.split(',')[0].trim();
  if (first) found.push(first);
  return found.find((name) => isPhaseAreaLabel(name) && !isDhaParentName(name) && nameMatchesQuery(name, query)) || null;
}

function addressAreaName(formatted) {
  const matches = String(formatted || '').match(
    /\b([A-Za-z]{3,}(?:\s+[A-Za-z]{3,}){0,2}\s+(?:commercial|khayaban|khyaban)(?:\s+area)?)\b/gi
  ) || [];
  const names = matches
    .map((part) => part.trim())
    .filter((part) => isPhaseAreaLabel(part) && !isDhaParentName(part));
  return names.sort((a, b) => b.length - a.length)[0] || '';
}

function googleAreaFromResult(result, query) {
  const name = String(result?.name || '').trim();
  const formatted = String(result?.formatted_address || '').trim();
  const blob = `${name} ${formatted}`;
  if (!isDefenceKarachiText(blob)) return null;
  const fromAddress = addressAreaName(formatted);
  const options = [];
  if (name && isPhaseAreaLabel(name) && !isDhaParentName(name)) options.push(name);
  const samePlace = fromAddress && (
    (name && nameMatchesQuery(fromAddress, name)) ||
    (query && nameMatchesQuery(fromAddress, query))
  );
  if (samePlace) options.push(fromAddress);
  const matching = query
    ? options.filter((option) => nameMatchesQuery(option, query))
    : options;
  if (!matching.length) return null;
  matching.sort((a, b) => {
    const areaBoost = (value) => (/\barea\b/i.test(value) ? 1 : 0);
    return (areaBoost(b) - areaBoost(a)) || (b.length - a.length);
  });
  const chosen = matching[0];
  const score = (/\barea\b/i.test(chosen) ? 20 : 0) + chosen.length;
  return { name: chosen, formatted: formatted || blob, score };
}

function choosePlacesArea(results, query) {
  let best = null;
  for (const result of results || []) {
    const hit = googleAreaFromResult(result, query);
    if (!hit) continue;
    if (!best || hit.score > best.score) best = hit;
  }
  return best ? { name: best.name, formatted: best.formatted } : null;
}

async function placesDefenceArea(query) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
  if (!apiKey) return null;
  const url = 'https://maps.googleapis.com/maps/api/place/textsearch/json?' + new URLSearchParams({
    query: `${query}, DHA Karachi`,
    region: 'pk',
    key: apiKey
  });
  let data;
  try {
    data = await googleGet(url);
  } catch (err) {
    console.info(`[search] google places failed ${String(err.message || err).slice(0, 120)}`);
    return null;
  }
  const rows = data.results || [];
  console.info(
    `[search] google places status=${data.status || 'ok'} query="${query}" ` +
      `results=${rows.slice(0, 5).map((row) => row.name).join(' | ') || '(none)'}`
  );
  return choosePlacesArea(rows, query);
}

/**
 * Snap a misspelled Defence Karachi area to the Google place, and list the
 * spellings that should match the same listings.
 */
async function correctDefenceArea(_db, query) {
  const typed = areaKey(query);
  if (!typed || typed.length < 4) return null;
  if (/^(dha|defence|defense|defance)( karachi)?$/.test(typed)) return null;

  console.info(`[search] google maps lookup "${typed}"`);
  let hit = await placesDefenceArea(typed);
  let via = 'places';
  if (!hit) {
    const geo = await geocodeAddress(`${typed}, DHA, Karachi, Pakistan`);
    console.info(`[search] google geocode status=${geo.error || 'ok'} formatted="${geo.formatted || ''}"`);
    if (geo.error === 'GOOGLE_MAPS_API_KEY missing' || /REQUEST_DENIED|API key/i.test(String(geo.error || ''))) {
      return null;
    }
    const name = defencePlaceName(geo, typed);
    if (name) hit = { name, formatted: geo.formatted || '' };
    via = 'geocode';
  }
  if (!hit) {
    console.info(`[search] google maps had no Defence area for "${typed}"`);
    return null;
  }
  const terms = areaSpellingTerms(hit.name, typed);
  console.info(`[search] google ${via} "${typed}" -> "${hit.name}" | ${hit.formatted || ''}`);
  if (!terms.length) return null;
  return { name: hit.name, terms, formatted: hit.formatted || '', via };
}

/** One DHA phase owns each commercial. Roads that cross phases are not chips. */
const PLACE_HOME_PHASE = {
  'aa beachfront': 8,
  'hmr waterfront': 8,
  'a market': 2,
  'b market': 2,
  burma: 1,
  abbasi: 1,
  shamsheer: 5,
  shaheen: 6,
  muhafiz: 6,
  badar: 5,
  tauheed: 5,
  saba: 5,
  khadda: 5,
  stadium: 5,
  rahat: 6,
  bukhari: 6,
  nishat: 6,
  seher: 6,
  hilal: 6,
  shahbaz: 6,
  shehbaz: 6,
  muslim: 6,
  ghazi: 6,
  iqbal: 8,
  jami: 7,
  jamia: 7,
  khalid: 8,
  saadi: 7,
  badban: 5,
  murtaza: 8,
  sahil: 8,
  tariq: 8,
  tipu: 8,
  zulfiqar: 8,
  zulfqar: 8,
  zuliqar: 8,
  arafat: 8,
  peninsula: 8,
  qasim: 8,
  ayubia: 8,
  ayoubia: 8,
  ayyubia: 8
};

function homePhaseForPlace(name) {
  const key = foldAreaKey(name);
  if (!key) return null;
  const numbered = key.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+commercial\b/);
  if (numbered) {
    const n = Number(numbered[1]);
    if (n === 12) return 2;
    if (n >= 13 && n <= 26) return 6;
    if (n >= 1 && n <= 11) return 4;
  }
  if (/\bd\s*cutting\b/.test(key) || /\bzone\s*[a-e]\b/.test(key) || /\b[a-e]\s+zone\b/.test(key)) return 8;
  if (/\bittehad\b/.test(key)) {
    if (/\bcommercial\b/.test(key)) return 6;
    if (/\bkhayaban\b/.test(key)) return 7;
    return 6;
  }
  if (/\bshaheen\b/.test(key) && !/\bcommercial\b/.test(key)
    && (/\bkhayaban\b/.test(key) || /\bmain\s+shaheen\b/.test(key))) return 8;
  if (/\bkhayaban\b/.test(key) && /\brizwan\b/.test(key)) return 7;
  if (/\bgulshan\b/.test(key)) return null;
  if (/\bkhalid\b/.test(key) && /\bcommercial\b/.test(key)) return 7;
  const homes = new Set();
  for (const [stem, phase] of Object.entries(PLACE_HOME_PHASE)) {
    if (new RegExp(`\\b${stem}\\b`).test(key)) homes.add(phase);
  }
  return homes.size === 1 ? [...homes][0] : null;
}

/** A chip stays on a phase search only when that place belongs to the phase. */
function chipBelongsToPhase(name, phaseNumber) {
  const want = Number(phaseNumber);
  if (!want) return false;
  const nums = new Set();
  addPhaseNumbers(name, nums);
  if (nums.size) return nums.size === 1 && nums.has(want);
  return homePhaseForPlace(name) === want;
}

module.exports = {
  geocodeAddress,
  areaKey,
  areaSpellingTerms,
  choosePlacesArea,
  correctDefenceArea,
  phaseNumbersFromComponents,
  phaseNameFromNumber,
  placeCandidates,
  isSearchablePhaseArea,
  isPhaseAreaLabel,
  isPhaseAreaChip,
  phasePlaceCandidates,
  searchTermsFromConfirmed,
  labelsFromConfirmed,
  looksLikePhaseArea,
  collectPhaseAreaNames,
  tagsFromGooglePlaces,
  specificAreaTokens,
  specificAreaTerms,
  isKhaddaFamilyQuery,
  khaddaFamilySearch,
  googleLocationsForPhase,
  googleLocationsForQuery,
  areasForPhase,
  discoverPhaseAreas,
  discoverDhaAreas,
  ensurePhaseTable,
  geocodePlace,
  resolvePlace,
  fillMissingPhases,
  chipBelongsToPhase,
  homePhaseForPlace,
  offerPlaceNames,
  correctSplitListingPhases
};
