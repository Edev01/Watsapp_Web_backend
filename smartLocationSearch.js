/**
 * Smart location query parsing for Pakistan real-estate search.
 * AND-groups of synonyms + boundary-safe phase matching
 * (so "phase vi" never matches "phase viii").
 */

const { assignTerritory, areaOnlyPhases, namedPlace, murtazaPlacePhase, polygonPlace, listingMentionsPlace, isDhaCityListing, isBahriaTownListing, isCliftonNeighborhood, isGulshanNeighborhood, isOutsideDhaNeighborhood, conflictingPlacePhases, isDhaKarachiPhaseListing, learnedPhasesFor, writtenPhase } = require('./phaseTerritory');
const { phaseAreaList, phaseAreaLabels, listingInPhaseAreas, listingPhaseMentionText } = require('./phaseSearchAreas');
const { interpretBtkSearch, hasPrecinctMarker } = require('./ai/btkPrecincts');

const {
  correctLocalityTypos,
  localityVariants,
  matchLocality,
  editDistance,
  isKhayabanFamilyToken,
  khayabanSearchPatterns,
  khayabanWordPatterns,
  khayabanStreetPatterns,
  khayabanShortERegex,
  canonicalizePlaceText
} = require('./pakistanLocalities');

const ROMAN_TO_INT = Object.freeze({
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
  xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20
});
const WORD_TO_INT = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20
});
const INT_TO_ROMAN = Object.freeze(
  Object.fromEntries(Object.entries(ROMAN_TO_INT).map(([k, v]) => [String(v), k]))
);
const INT_TO_WORD = Object.freeze(
  Object.fromEntries(Object.entries(WORD_TO_INT).map(([k, v]) => [String(v), k]))
);

const STOP = new Set([
  'the', 'a', 'an', 'in', 'at', 'of', 'for', 'and', 'or', 'near', 'to', 'on',
  'by', 'from', 'with', 'area', 'plot', 'house', 'main', 'new', 'old', 'ph',
  'street', 'st', 'avenue', 'ave', 'road', 'rd', 'lane', 'ln', 'belt', 'zone',
  'tower', 'towers', 'commercial', 'between', 'corner',
  // Urdu "in" (میں) — often written mein/main/mai; must not become a place
  'mein', 'mai', 'meny', 'mayn', 'me'
]);

/** True when every token is noise (main/mein/new/…) — not a real place query. */
function isWeakOnlyLocationQuery(raw) {
  const toks = normalizeSpaces(raw)
    .toLowerCase()
    .split(/\s+/)
    .map(cleanToken)
    .filter(Boolean);
  if (!toks.length) return true;
  return toks.every(
    (t) => STOP.has(t) || t === 'phase' || ROMAN_TO_INT[t] != null || WORD_TO_INT[t] != null || /^\d{1,2}$/.test(t)
  );
}

function correctPhaseTypos(text) {
  return String(text || '').replace(/[A-Za-z]+/g, (word) => {
    const lower = word.toLowerCase();
    if (lower === 'phase' || lower === 'phasee') {
      return word[0] === word[0].toUpperCase() ? 'Phase' : 'phase';
    }
    if (lower.length >= 3 && lower.length <= 6 && editDistance(lower, 'phase') <= 2 && lower[0] === 'p') {
      return word === word.toUpperCase() ? 'PHASE' : word[0] === word[0].toUpperCase() ? 'Phase' : 'phase';
    }
    return word;
  });
}

function normalizeSpaces(s) {
  return String(s || '')
    .replace(/[–—\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip commas/ampersands so "coral," / "5," never become must-tokens. */
function cleanToken(tok) {
  return String(tok || '')
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .trim();
}

function normalizeLoose(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[&,./\\|]+/g, ' ')
    .replace(/[–—\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePhaseNumber(token) {
  const t = String(token || '').toLowerCase();
  if (/^\d{1,2}$/.test(t)) return parseInt(t, 10);
  if (ROMAN_TO_INT[t]) return ROMAN_TO_INT[t];
  if (WORD_TO_INT[t]) return WORD_TO_INT[t];
  return null;
}

/**
 * Postgres regex that matches phase N with digit/roman/word, without
 * substring collisions (vi ⊂ viii, v ⊂ vii, etc.).
 */
function buildPhaseRegex(num) {
  const n = Number(num);
  const roman = INT_TO_ROMAN[String(n)] || '';
  const word = INT_TO_WORD[String(n)] || '';
  const alts = [String(n)];
  if (roman) alts.push(roman);
  if (word) alts.push(word);
  const body = alts
    .filter(Boolean)
    .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  // phase / ph / pahse / phse / fase, then number — next char must not be a-z/0-9
  return `(^|[^a-z0-9])(phase|pahse|phse|fase|ph)[[:space:]-]*(${body})([^a-z0-9]|$)`;
}

function societyForms(token) {
  const t = String(token || '').toLowerCase().trim();
  if (!t) return [];
  // Bare numbers are too noisy ("%10%" hits 1,100 / phones / 10th)
  if (/^\d+$/.test(t)) return [];
  const forms = new Set([t]);
  if (t === 'dha' || t === 'defence' || t === 'defense') {
    ['dha', 'defence', 'defense', 'defance'].forEach((x) => forms.add(x));
  }
  const hit = matchLocality(t);
  if (hit) localityVariants(hit).forEach((v) => forms.add(v.toLowerCase()));
  if (['flat', 'flats', 'apartment', 'apartments', 'appartment', 'appartments'].includes(t)) {
    ['flat', 'flats', 'apartment', 'apartments', 'appartment', 'appartments'].forEach((word) => forms.add(word));
  }
  if (t === 'commercial' || t === 'comm') {
    forms.add('commercial');
    forms.add('comm');
    forms.add(' com');
  }
  return [...forms];
}

/** Khadda Market, Stadium Commercial, and Dalton/Delton are one Phase 5 commercial. */
const KHADDA_NAMES = [
  'khadda market', 'khada market', 'stadium commercial', 'stadium comm',
  'delton commercial', 'dalton commercial', 'deltons commercial', 'daltons commercial',
  'khadda', 'khada', 'delton', 'dalton', 'deltons', 'daltons'
];

/** Boundary-safe "street/road 10" / "st/rd 10" (not 100, not 10th, not St 10.60 sizes). */
/**
 * OR of LIKE/ILIKE '%term%' clauses. One clause per term so a trigram index
 * can answer each term. ILIKE ANY(array) does not use that index.
 */
function likeOr(expr, values, params, { ilike = false } = {}) {
  const parts = [];
  const seen = new Set();
  const op = ilike ? 'ILIKE' : 'LIKE';
  for (const raw of values || []) {
    const s = String(raw || '').trim().toLowerCase();
    if (s.length < 3 || seen.has(s)) continue;
    seen.add(s);
    params.push(`%${s}%`);
    parts.push(`${expr} ${op} $${params.length}`);
  }
  if (!parts.length) return 'FALSE';
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

function buildStreetRegex(num) {
  const n = String(parseInt(num, 10));
  // Negative lookahead: reject Street 100 and St/Rd 10.60 (size decimals)
  return `(^|[^a-z0-9])(street|st\\.?|road|rd\\.?)[[:space:]\\-#]*${n}(?![0-9.])`;
}

function textHasStreet(text, num) {
  const t = String(text || '').toLowerCase();
  const n = String(parseInt(num, 10));
  const re = new RegExp(`(^|[^a-z0-9])(street|st\\.?|road|rd\\.?)[\\s\\-#]*${n}(?![0-9.])`, 'i');
  return re.test(t);
}

/** Prefer structured place fields — raw dumps often list many streets. */
function streetMatchText(row) {
  // Join with a barrier so "...Street" + "10)..." cannot form "Street 10"
  return [row.area, row.vicinity, row.location_text, row.street_text, row.listing_excerpt, row.summary]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .join(' | ');
}

/** Pull Street/Road N from free-text queries (e.g. "Precinct 48, Road 5"). */
function extractStreetNumber(raw) {
  const t = String(raw || '');
  const m = t.match(/\b(?:street|st\.?|road|rd\.?)\s*[#\-:]?\s*(\d{1,3})\b/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function khayabanForms(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return [];
  const forms = new Set();
  [
    `khayaban-e-${n}`,
    `khayaban e ${n}`,
    `khayaban ${n}`,
    `khyaban-e-${n}`,
    `khyaban e ${n}`,
    `khy-e-${n}`,
    `khy e ${n}`,
    `khy-${n}`,
    `kh-e-${n}`,
    `kh e ${n}`,
    `kh ${n}`,
    `khybn ${n}`,
    `khaybn ${n}`,
    `khayabn ${n}`,
    n
  ]
    .filter(Boolean)
    .forEach((v) => forms.add(v));
  return [...forms];
}

/**
 * @returns {{
 *   isId: number|null,
 *   mustGroups: string[][],
 *   phaseNumber: number|null,
 *   displayQuery: string
 * }}
 */
function parseSmartLocationQuery(raw) {
  const input = String(raw || '').trim();
  if (!input) {
    return {
      isId: null,
      isMessageId: null,
      mustGroups: [],
      phaseNumber: null,
      streetNumber: null,
      displayQuery: '',
      rawQuery: '',
      rejectAll: false
    };
  }

  // msg:123 / message:123 → WhatsApp message id; bare digits → listing id
  const msgId = input.match(/^(?:msg|message|m)[:#\-]?(\d{1,12})$/i);
  if (msgId) {
    return {
      isId: null,
      isMessageId: parseInt(msgId[1], 10),
      mustGroups: [],
      phaseNumber: null,
      streetNumber: null,
      displayQuery: input,
      rawQuery: input,
      rejectAll: false
    };
  }
  if (/^\d{1,12}$/.test(input)) {
    return {
      isId: parseInt(input, 10),
      isMessageId: null,
      mustGroups: [],
      phaseNumber: null,
      streetNumber: null,
      displayQuery: input,
      rawQuery: input,
      rejectAll: false
    };
  }

  // "street 10" / "st 10" / "road 5" / "rd-5" — dedicated matcher (never bare %10%)
  const streetOnly = input.match(
    /^\s*(?:street|st\.?|road|rd\.?)\s*[#\-:]?\s*(\d{1,3})\s*$/i
  );
  if (streetOnly) {
    const streetNumber = parseInt(streetOnly[1], 10);
    return {
      isId: null,
      isMessageId: null,
      mustGroups: [],
      phaseNumber: null,
      streetNumber,
      displayQuery: `street ${streetNumber}`,
      rawQuery: input,
      rejectAll: false
    };
  }

  let text = correctPhaseTypos(input);
  text = canonicalizePlaceText(text);
  text = normalizeSpaces(text);
  const lower = text.toLowerCase();

  const mustGroups = [];
  let placeOnlyGroups = [];
  let searchRegexes = [];
  let phaseNumber = null;
  const consumed = new Set();

  // phase 6 / pahse 7 / ph 8 / phase vii
  const phaseRe =
    /\b(?:phase|pahse|phse|fase|ph)\s*([ivxlcdm]{1,6}|\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
  const phaseMatch = lower.match(phaseRe);
  if (phaseMatch) {
    phaseNumber = parsePhaseNumber(phaseMatch[1]);
    if (phaseNumber) {
      consumed.add('phase');
      consumed.add('pahse');
      consumed.add('phse');
      consumed.add('fase');
      consumed.add('ph');
      consumed.add(phaseMatch[1].toLowerCase());
    }
  }

  // Khayaban-e-X / typo forms — require a real street name after the stem.
  // Short "kh"/"khy" ONLY match when "e" is present (khy-e-ittehad), so bare
  // "khayaban" is not eaten as kh + ayaban.
  const khyFullRe =
    /\b(?:khayaban|khyaban|khybn|khaybn|khayabn|khayban|khyabn|khayaben)\s*(?:-?\s*e\s*-?\s*|\s+)([a-z][a-z0-9]{2,})\b/i;
  const khyShortRe =
    /\b(?:khy|kh)\s*-?\s*e\s*-?\s*([a-z][a-z0-9]{2,})\b/i;
  const khyMatch = lower.match(khyFullRe) || lower.match(khyShortRe);
  if (khyMatch) {
    mustGroups.push(khayabanForms(khyMatch[1]));
    consumed.add(khyMatch[1].toLowerCase());
    [
      'khayaban', 'khyaban', 'khybn', 'khaybn', 'khayabn', 'khayban', 'khyabn',
      'khayaben', 'khy', 'kh', 'e'
    ].forEach((w) => consumed.add(w));
  }

  const tokens = lower.split(/[\s,&/|]+/).map(cleanToken).filter(Boolean);
  if (/\bittehad\b/.test(lower) && /\b(?:commercial|comm|com)\b/.test(lower)) {
    mustGroups.push(['ittehad commercial', 'ittehad com', 'ittehad comm']);
    ['ittehad', 'commercial', 'comm', 'com'].forEach((word) => consumed.add(word));
  }
  if (KHADDA_NAMES.some((name) => lower.includes(name))) {
    mustGroups.push(KHADDA_NAMES);
    KHADDA_NAMES.forEach((name) => name.split(' ').forEach((word) => consumed.add(word)));
    consumed.add('market');
    consumed.add('commercial');
    consumed.add('comm');
  }

  // Bare "khayaban" / "khybn" (no street name) → match Khayaban word family
  // + kh-e-X short forms (regex) + known corridor streets on place fields only
  if (!khyMatch) {
    const bareKhy = tokens.find((tok) => isKhayabanFamilyToken(tok));
    if (bareKhy) {
      mustGroups.push(khayabanWordPatterns());
      placeOnlyGroups.push(khayabanStreetPatterns());
      searchRegexes.push(khayabanShortERegex());
      consumed.add(bareKhy);
      [
        'khayaban', 'khyaban', 'khybn', 'khaybn', 'khayabn', 'khayban', 'khyabn',
        'khayaben', 'khy', 'kh', 'e'
      ].forEach((w) => consumed.add(w));
    }
  }

  for (const tok of tokens) {
    if (STOP.has(tok) || consumed.has(tok)) continue;
    if (/^\d{1,3}$/.test(tok)) continue; // bare nums never become ILIKE %10%
    if (/^\d{1,2}$/.test(tok) && phaseNumber != null) continue;
    if (tok === 'phase' || ROMAN_TO_INT[tok] || WORD_TO_INT[tok]) continue;
    // ordinals like 25th / 4th are weak alone — keep only with street context via direct match
    if (/^\d{1,3}(st|nd|rd|th)$/i.test(tok)) continue;
    if (isKhayabanFamilyToken(tok)) continue;

    const forms = societyForms(tok);
    if (forms.length) {
      mustGroups.push(forms);
      consumed.add(tok);
      continue;
    }

    if (tok.length >= 3) {
      const group = new Set([tok]);
      const hit = matchLocality(tok);
      if (hit) localityVariants(hit).forEach((v) => group.add(v.toLowerCase()));
      mustGroups.push([...group]);
    }
  }

  if (!mustGroups.length && phaseNumber == null) {
    const spaced = normalizeSpaces(lower);
    // Do not fall back to ILIKE %main%/%mein% — weak-only queries match nothing useful
    if (!isWeakOnlyLocationQuery(spaced)) {
      mustGroups.push(
        [spaced, spaced.replace(/\s+/g, '-'), spaced.replace(/\s+/g, '')].filter(Boolean)
      );
    }
  }

  const cleaned = mustGroups
    .map((g) => [
      ...new Set(
        g
          .map((x) => String(x).trim().toLowerCase())
          .filter((x) => x.length >= 2)
      )
    ])
    .filter((g) => g.length > 0);

  // Cap AND fan-out so long street strings don't over-constrain
  const capped = cleaned.slice(0, phaseNumber != null ? 2 : 3);

  const rejectAll =
    !capped.length &&
    !placeOnlyGroups.length &&
    !searchRegexes.length &&
    phaseNumber == null &&
    isWeakOnlyLocationQuery(input);

  return {
    isId: null,
    isMessageId: null,
    mustGroups: capped,
    placeOnlyGroups,
    searchRegexes,
    phaseNumber,
    streetNumber: extractStreetNumber(input),
    displayQuery: text,
    rawQuery: input,
    rejectAll
  };
}

/**
 * Build SQL fragment + params for smart location match.
 * Always OR-match exact/substring area|vicinity|city so every DB place name is searchable.
 */
function buildSmartLocationSql(parsed, searchableExpr, params) {
  if (parsed.rejectAll) {
    return { sql: ' AND FALSE ', parsed };
  }

  if (parsed.isMessageId != null) {
    params.push(parsed.isMessageId);
    const idx = params.length;
    return {
      sql: ` AND n.whatsapp_message_id = $${idx} `,
      parsed
    };
  }

  if (parsed.isId != null) {
    params.push(parsed.isId);
    const idx = params.length;
    // Prefer exact listing row id; only if none, match WhatsApp message id (scrap check)
    return {
      sql: ` AND (
        n.id = $${idx}
        OR (
          NOT EXISTS (SELECT 1 FROM normalized_messages nx WHERE nx.id = $${idx})
          AND n.whatsapp_message_id = $${idx}
        )
      ) `,
      parsed
    };
  }

  // Street N: boundary-safe only on place fields (never bare %10%, never raw dump)
  if (parsed.streetNumber != null) {
    const n = parsed.streetNumber;
    const placeExpr =
      `LOWER(CONCAT_WS(' | ', NULLIF(TRIM(COALESCE(n.area,'')), ''), ` +
      `NULLIF(TRIM(COALESCE(n.vicinity,'')), ''), ` +
      `NULLIF(TRIM(COALESCE(n.summary,'')), ''), ` +
      `NULLIF(TRIM(COALESCE(n.listing_excerpt,'')), '')))`;
    params.push(buildStreetRegex(n));
    const reIdx = params.length;
    return {
      sql: ` AND (${placeExpr} ~* $${reIdx}) `,
      parsed
    };
  }

  const parts = [];

  // Boundary-safe phase match (critical: vi must not match viii)
  if (parsed.phaseNumber != null) {
    params.push(buildPhaseRegex(parsed.phaseNumber));
    parts.push(`${searchableExpr} ~* $${params.length}`);
  }

  const mustClauses = [];
  for (const group of parsed.mustGroups || []) {
    mustClauses.push(likeOr(searchableExpr, group, params));
  }

  // Place-only aliases (Main Central Drive under Khayaban) — city / area / vicinity only.
  const placeClauses = [];
  for (const group of parsed.placeOnlyGroups || []) {
    const arms = ['n.area', 'n.vicinity', 'n.city'].map((col) => likeOr(col, group, params, { ilike: true }));
    placeClauses.push(`(${arms.join(' OR ')})`);
  }
  for (const re of parsed.searchRegexes || []) {
    params.push(re);
    placeClauses.push(`${searchableExpr} ~* $${params.length}`);
  }

  if (mustClauses.length && placeClauses.length) {
    // Bare Khayaban: (word hits) OR (corridor streets / kh-e-X regex)
    parts.push(
      `((${mustClauses.join(' AND ')}) OR (${placeClauses.join(' OR ')}))`
    );
  } else if (mustClauses.length) {
    for (const c of mustClauses) parts.push(c);
  } else if (placeClauses.length) {
    parts.push(
      placeClauses.length === 1 ? placeClauses[0] : `(${placeClauses.join(' OR ')})`
    );
  }

  // Direct place-name match: raw query against area / vicinity / city
  const directParts = [];
  const raw = String(parsed.rawQuery || '').trim();
  if (raw.length >= 3 && !isWeakOnlyLocationQuery(raw)) {
    const exact = raw.toLowerCase();
    const loose = normalizeLoose(raw);
    params.push(exact);
    const exactIdx = params.length;
    directParts.push(`LOWER(TRIM(COALESCE(n.area, ''))) = $${exactIdx}`);
    directParts.push(`LOWER(TRIM(COALESCE(n.vicinity, ''))) = $${exactIdx}`);
    directParts.push(`LOWER(TRIM(COALESCE(n.city, ''))) = $${exactIdx}`);
    params.push(`%${exact}%`);
    const likeIdx = params.length;
    directParts.push(`LOWER(COALESCE(n.area, '')) LIKE $${likeIdx}`);
    directParts.push(`LOWER(COALESCE(n.vicinity, '')) LIKE $${likeIdx}`);
    directParts.push(`LOWER(COALESCE(n.city, '')) LIKE $${likeIdx}`);
    if (loose && loose !== exact) {
      params.push(`%${loose}%`);
      const looseIdx = params.length;
      directParts.push(
        `regexp_replace(LOWER(COALESCE(n.area, '')), '[,&/|]+', ' ', 'g') LIKE $${looseIdx}`
      );
      directParts.push(
        `regexp_replace(LOWER(COALESCE(n.vicinity, '')), '[,&/|]+', ' ', 'g') LIKE $${looseIdx}`
      );
    }
  }

  if (!parts.length && !directParts.length) {
    return { sql: '', parsed };
  }

  if (parts.length && directParts.length) {
    return {
      sql: ` AND ((${parts.join(' AND ')}) OR (${directParts.join(' OR ')})) `,
      parsed
    };
  }
  if (directParts.length) {
    return { sql: ` AND (${directParts.join(' OR ')}) `, parsed };
  }
  return {
    sql: ` AND (${parts.join(' AND ')}) `,
    parsed
  };
}

/** Regex that matches a written phase other than `want` (1–12). */
function buildOtherPhaseRegex(want) {
  const skip = Number(want);
  const parts = [];
  for (let n = 1; n <= 12; n += 1) {
    if (n === skip) continue;
    parts.push(buildPhaseRegex(n));
  }
  return parts.join('|');
}

function locationPhaseText(row) {
  return [row?.area, row?.vicinity, row?.city, row?.location_text, row?.street_text]
    .map((x) => String(x || ''))
    .join(' ');
}

/** The card's own place line names a different phase, and not the one searched. */
function locationNamesOtherPhase(row, want) {
  const text = locationPhaseText(row);
  if (textHasPhase(text, want)) return false;
  for (let n = 1; n <= 12; n += 1) {
    if (n !== Number(want) && textHasPhase(text, n)) return true;
  }
  return false;
}

/**
 * Keep a card for a phase search.
 * A place line that says another phase is out, even when the stored phase
 * number matches or the message body mentions this phase.
 */
function isDefenceViewPlace(row) {
  return /\bdefen[cs]e\s+view\b/i.test(locationPhaseText(row));
}

function isCliftonOnlyPlace(row) {
  return isCliftonNeighborhood(row);
}

function listingCoversPhase(row, want) {
  const wanted = Number(want);
  const phase = row?.phase == null || row?.phase === '' ? null : Number(row.phase);
  const max = row?.phase_max == null || row?.phase_max === '' ? phase : Number(row.phase_max);
  if (phase == null) return false;
  if (phase === wanted) return true;
  if (max != null && phase <= wanted && max >= wanted) return true;
  return false;
}

function rowPhaseNumbers(row) {
  const text = [locationPhaseText(row), ...(Array.isArray(row?.place_tags) ? row.place_tags : [])].join(' ');
  const nums = [];
  for (let n = 1; n <= 12; n += 1) {
    if (textHasPhase(text, n)) nums.push(n);
  }
  return nums;
}

function rowHasPhaseRange(row) {
  const text = [locationPhaseText(row), ...(Array.isArray(row?.place_tags) ? row.place_tags : [])].join(' ');
  return /\b(?:phase|pahse|phse|fase|ph)[\s-]*\d{1,2}\s*(?:to|and|-|\/)\s*(?:(?:phase|pahse|phse|fase|ph)[\s-]*)?\d{1,2}\b/i.test(text);
}

/**
 * A saved phase number does not keep a named place in that phase.
 * The listing has to be a known place of this phase, say this phase,
 * or be a street of it. Ethad, Khy Rizwan, and Bahria Hills are not
 * "phase 2" or "phase 6" just because that number was stored.
 */
function namedPlaceWithoutThisPhase(row, wanted) {
  const blob = [row?.area, row?.vicinity, row?.location_text, row?.street_text, row?.listing_excerpt]
    .map((part) => String(part || ''))
    .join(' ');
  if (textHasPhase(blob, wanted)) return false;
  const name = `${row?.area || ''} ${row?.vicinity || ''}`.trim();
  if (!name) return false;
  if (/\b(?:street|st|lane|road|commercial|comm)\b/i.test(name)) return false;
  const rest = name
    .replace(/\b(?:dha|defence|defense|d\.?\s*h\.?\s*a\.?|phase|pahse|phse|fase|ph|and|or|to|karachi|\d+|[ivx]+)\b/gi, ' ')
    .replace(/[^a-z]+/gi, ' ')
    .trim();
  if (!rest) return false;
  return true;
}

function phaseTokenNumber(token) {
  return parsePhaseNumber(String(token || '').toLowerCase());
}

function bedroomAfter(text, index) {
  return /^\s*(?:\+|(?:bed|beds|bedroom|bedrooms|bath|baths|planning|sq|yard|yards|yd|yds)\b)/i.test(String(text || '').slice(index));
}

/** 1,020 and 1,000 are sizes, so the digits after a phase comma are not more phases. */
function phaseAmountToken(text, index, token) {
  const raw = String(token || '');
  if (!/^\d{1,2}$/.test(raw)) return false;
  const source = String(text || '');
  const after = source.slice(index + raw.length);
  if (/^\d/.test(after) || /^,\d{3}\b/.test(after)) return true;
  if (/,$/.test(source.slice(0, index)) && /^\d/.test(after)) return true;
  return false;
}

function phaseStreetOrOrdinal(text, index, token) {
  const after = String(text || '').slice(index + String(token || '').length);
  if (/^(?:st|nd|rd|th)\b/i.test(after)) return true;
  if (/^\s*(?:commercial|comm|com|street|st|floor|fl)\b/i.test(after)) return true;
  return false;
}

function mentionedPhaseNumbers(text) {
  const found = new Set();
  const raw = String(text || '');
  const token = '(?:[0-9]{1,2}|viii|vii|iii|xii|xi|ix|vi|iv|ii|x|v|i|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
  const re = new RegExp(
    `(^|[^a-z0-9])(?:phase|pahse|phse|fase|ph)[\\s-]*(${token})(?![a-z0-9])((?:\\s*(?:to|and|or|&|/|,|-|\\.)\\s*(?:(?:phase|pahse|phse|fase|ph)[\\s-]*)?${token}(?![a-z0-9]))*)`,
    'gi'
  );
  let match;
  while ((match = re.exec(raw))) {
    const start = phaseTokenNumber(match[2]);
    if (!start) continue;
    const startAt = match.index + match[0].indexOf(match[2]);
    if (phaseAmountToken(raw, startAt, match[2])) continue;
    if (bedroomAfter(raw, startAt + String(match[2]).length)) continue;
    if (phaseStreetOrOrdinal(raw, startAt, match[2])) continue;
    found.add(start);
    const tail = String(match[3] || '');
    if (!tail) continue;
    if (bedroomAfter(raw, match.index + match[0].length)) continue;
    const nums = [];
    const tailRe = new RegExp(`(^|[^a-z0-9])(${token})(?![a-z0-9])`, 'gi');
    const tailStart = match.index + match[0].length - tail.length;
    let tailMatch;
    while ((tailMatch = tailRe.exec(tail))) {
      const tok = tailMatch[2];
      const at = tailStart + tailMatch.index + tailMatch[1].length;
      if (phaseAmountToken(raw, at, tok)) continue;
      if (phaseStreetOrOrdinal(raw, at, tok)) continue;
      const n = phaseTokenNumber(tok);
      if (n) nums.push({ n, end: tailMatch.index + tailMatch[0].length });
    }
    if (!nums.length) continue;
    const last = nums[nums.length - 1];
    if (bedroomAfter(tail, last.end)) continue;
    const values = nums.map((item) => item.n);
    const expand = /\bto\b/i.test(tail) || (values.length === 1 && /[-–]/.test(tail) && !/[,/&]|and|or/i.test(tail));
    if (expand) {
      const from = Math.min(start, ...values);
      const to = Math.max(start, ...values);
      for (let n = from; n <= to; n += 1) found.add(n);
    } else {
      values.forEach((n) => found.add(n));
    }
  }
  for (let n = 1; n <= 12; n += 1) {
    if (textHasPhase(raw, n)) found.add(n);
  }
  return found;
}

function listingMentionsWantedPhase(row, wanted) {
  return mentionedPhaseNumbers(listingPhaseMentionText(row)).has(Number(wanted));
}

function listingMentionsOtherPhase(row, wanted) {
  const mentioned = mentionedPhaseNumbers(listingPhaseMentionText(row));
  for (const n of mentioned) {
    if (n !== Number(wanted)) return true;
  }
  return false;
}

function listingIsForeignPhaseSociety(row) {
  if (isDefenceViewPlace(row)) return true;
  if (isDhaCityListing(row)) return true;
  const cityText = listingPhaseMentionText(row);
  if (/\bdha\s*city|\bdck\b/i.test(cityText)) return true;
  if (/\bsector\s*[a-z0-9]/i.test(cityText)) return true;
  if (isBahriaTownListing(row)) return true;
  const society = listingPhaseMentionText(row);
  if (/\bbahria\b/i.test(society) && !/khayaban[\s\-]*e?[\s\-]*bahria|khy[\s\-]*e?[\s\-]*bahria/i.test(society)) return true;
  if (isGulshanNeighborhood(row)) return true;
  const text = listingPhaseMentionText(row);
  if (/\b(?:pechs|dhoraji|gulistan|florida|lahore|islamabad|rawalpindi)\b/i.test(text)) return true;
  return false;
}

function listedPhaseSearchKeeps(row, wanted) {
  if (listingIsForeignPhaseSociety(row)) return false;
  if (listingMentionsWantedPhase(row, wanted)) return true;
  if (isCliftonNeighborhood(row)) return false;
  const place = listingPhaseMentionText(row);
  if (Number(wanted) !== 8 && /\b(?:emaar|oceanfront|creek\s+vista)\b/i.test(place)) return false;
  if (listingInPhaseAreas(row, wanted) && !listingMentionsOtherPhase(row, wanted)) return true;
  return false;
}

function phaseSearchKeeps(row, want, areas) {
  const wanted = Number(want);
  if (!wanted) return true;
  if (phaseAreaList(wanted)) return listedPhaseSearchKeeps(row, wanted);
  if (wanted !== 8) {
    if (listingIsForeignPhaseSociety(row)) return false;
    if (isCliftonNeighborhood(row) && !listingMentionsWantedPhase(row, wanted)) return false;
    return listingMentionsWantedPhase(row, wanted);
  }
  if (isDefenceViewPlace(row)) return false;
  if (isDhaCityListing(row)) return false;
  if (isBahriaTownListing(row)) return false;
  if (isCliftonNeighborhood(row)) return false;
  if (isGulshanNeighborhood(row) || isOutsideDhaNeighborhood(row)) return false;
  const learned = learnedPhasesFor(row);
  if (learned && learned.length === 0) return false;

  if (murtazaPlacePhase(row) === 8) return wanted === 8;
  const pinned = polygonPlace(row);
  if (pinned) return pinned.phase === wanted;
  if (conflictingPlacePhases(row)) return false;
  const written = writtenPhase(row);
  if (written) return written === wanted;

  const areaPhase = areaOnlyPhases(row);
  if (areaPhase.length === 1) return areaPhase[0] === wanted;

  if (namedPlaceWithoutThisPhase(row, wanted)) return false;

  const phase = row?.phase == null || row.phase === '' ? null : Number(row.phase);
  const maxRaw = row?.phase_max == null || row.phase_max === '' ? null : Number(row.phase_max);
  const max = maxRaw != null && phase != null && maxRaw >= phase ? maxRaw : phase;
  const span = phase != null && max != null && max > phase;
  const resolved = phase != null && !span;
  const named = rowPhaseNumbers(row);
  const multiText = named.length > 1 || rowHasPhaseRange(row);
  const marks = Array.isArray(row?.phase_marks) ? [...new Set(row.phase_marks.map(Number))] : [];

  // A resolved phase is the only phase, even when the text still names several.
  if (resolved && multiText) {
    const stated = new Set(named);
    const placeText = [locationPhaseText(row), ...(Array.isArray(row?.place_tags) ? row.place_tags : [])].join(' ');
    const rangeRe = /\b(?:phase|pahse|phse|fase|ph)[\s-]*(\d{1,2})\s*(?:to|and|-|\/)\s*(?:(?:phase|pahse|phse|fase|ph)[\s-]*)?(\d{1,2})\b/gi;
    for (const match of placeText.matchAll(rangeRe)) {
      stated.add(Number(match[1]));
      stated.add(Number(match[2]));
    }
    if (stated.size && !stated.has(phase)) {
      const nums = [...stated];
      const lo = Math.min(...nums);
      const hi = Math.max(...nums);
      if (phase < lo || phase > hi) return stated.has(wanted);
    }
    return phase === wanted;
  }
  // A saved range matches its start until that row is resolved to one phase.
  if (span) return phase === wanted;
  if (named.length === 1) return named[0] === wanted;
  if (resolved) return phase === wanted;
  if (phase == null && marks.length === 1) return marks[0] === wanted;
  if (phase == null && marks.length > 1) return false;
  const assigned = assignTerritory(row);
  if (assigned.phases.length === 1) return assigned.phases[0] === wanted;
  return false;
}

/** JS-side guard: does text contain phase N with proper boundaries? */
function textHasPhase(text, num) {
  const t = String(text || '').toLowerCase();
  const roman = INT_TO_ROMAN[String(num)] || '';
  const word = INT_TO_WORD[String(num)] || '';
  const alts = [String(num), roman, word].filter(Boolean).join('|');
  const re = new RegExp(
    `(^|[^a-z0-9])(phase|pahse|phse|fase|ph)[\\s\\-]*(${alts})([^a-z0-9]|$)`,
    'gi'
  );
  let match;
  while ((match = re.exec(t))) {
    const after = t.slice(match.index + match[0].length);
    if (/^\s*(?:bed|beds|bedroom|bedrooms|bath|baths)\b/.test(after)) continue;
    return true;
  }
  return false;
}

function scoreLocationMatch(row, parsed) {
  if (!parsed || parsed.isId != null || parsed.isMessageId != null) return 0;
  const text = [
    row.area,
    row.vicinity,
    row.city,
    row.summary,
    row.listing_excerpt,
    row.raw_message
  ]
    .map((x) => String(x || '').toLowerCase())
    .join(' ');

  let score = 0;
  const raw = String(parsed.rawQuery || '').toLowerCase().trim();
  const area = String(row.area || '').toLowerCase().trim();
  const vicinity = String(row.vicinity || '').toLowerCase().trim();
  const city = String(row.city || '').toLowerCase().trim();
  if (raw && (area === raw || vicinity === raw || city === raw)) score += 120;
  else if (raw && (area.includes(raw) || vicinity.includes(raw) || city.includes(raw))) score += 80;

  if (parsed.streetNumber != null) {
    if (textHasStreet(streetMatchText(row), parsed.streetNumber)) score += 80;
    else score -= 100;
  }

  const googleAreas = Array.isArray(parsed.googlePhaseAreas) ? parsed.googlePhaseAreas : [];
  const areaHit = googleAreas.some((name) => {
    const n = String(name || '').toLowerCase().trim();
    return n.length >= 4 && text.includes(n);
  });
  if (areaHit) score += 60;

  if (parsed.phaseNumber != null) {
    if (textHasPhase(text, parsed.phaseNumber)) score += 100;
    else if (!areaHit && score < 80) score -= 100;
    // Penalize other phases dominating vicinity/area
    for (let p = 1; p <= 12; p += 1) {
      if (p === parsed.phaseNumber) continue;
      if (textHasPhase(`${row.vicinity || ''} ${row.area || ''}`, p) && !textHasPhase(`${row.vicinity || ''} ${row.area || ''}`, parsed.phaseNumber)) {
        score -= 40;
      }
    }
  }
  // Weak token "main" alone in area should not outrank real phase hits
  const areaVic = `${area} ${vicinity}`;
  if (/\bmain\b/i.test(areaVic) && !/\bphase\b/i.test(areaVic) && parsed.phaseNumber != null) {
    score -= 30;
  }
  for (const group of parsed.mustGroups || []) {
    if (group.some((g) => text.includes(String(g).toLowerCase()))) score += 20;
  }
  const placeOnlyText = `${area} ${vicinity} ${city}`;
  for (const group of parsed.placeOnlyGroups || []) {
    if (group.some((g) => placeOnlyText.includes(String(g).toLowerCase()))) score += 25;
  }
  return score;
}

const DHA_ONLY = /^(?:dha|defence|defense|defance)(?:\s+karachi)?$/;
const GENERIC_TAIL = new Set([
  'city', 'town', 'area', 'society', 'karachi', 'pakistan', 'housing', 'authority'
]);

/**
 * DHA / phase queries stay one search. They are not split into
 * "dha" plus the rest (that union returns every DHA listing).
 * - "dha" → every DHA listing
 * - "dha phase 6" → that phase only
 * - "dha bukhari" → that area only
 */
/** Scraped WhatsApp row id: "12377", "#12377", "id:12377". */
function parseScrapedMessageId(raw) {
  const text = String(raw || '').trim();
  const match = text.match(/^(?:id\s*[:=]?\s*|#)?(\d+)$/i);
  if (!match) return null;
  const id = Number(match[1]);
  if (!Number.isInteger(id) || id < 1) return null;
  return id;
}

function interpretDhaSearch(raw) {
  let text = correctPhaseTypos(String(raw || ''));
  text = normalizeSpaces(text.replace(/[,]+/g, ' ')).toLowerCase().replace(/\./g, '');
  if (!text) return { kind: 'other', phaseNumber: null, area: '' };
  if (parseScrapedMessageId(raw) != null) {
    return { kind: 'message-id', phaseNumber: null, area: '', messageId: parseScrapedMessageId(raw) };
  }

  if (/^(dck|d c k)$/.test(text) || /^dha city/.test(text)) {
    return { kind: 'phrase', phaseNumber: null, area: 'dha city' };
  }
  if (/\bdefen[cs]e\s+view\b/.test(text)) {
    return { kind: 'other', phaseNumber: null, area: text };
  }
  if (/\bclifton\b/.test(text)) {
    return { kind: 'other', phaseNumber: null, area: text };
  }
  if (/\b(?:sector|precinct)\b/.test(text) && !/\bphase\b/.test(text)) {
    return { kind: 'other', phaseNumber: null, area: text };
  }

  const phaseRe =
    /\b(?:phase|pahse|phse|fase|ph)\s*([ivxlcdm]{1,6}|\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
  const phaseMatch = text.match(phaseRe);
  if (phaseMatch) {
    const phaseNumber = parsePhaseNumber(phaseMatch[1]);
    if (phaseNumber) {
      const rest = text
        .replace(phaseRe, ' ')
        .replace(/\b(?:dha|defence|defense|defance|karachi)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const area = rest.split(' ').filter((word) => word.length >= 4 && !GENERIC_TAIL.has(word)).join(' ');
      return { kind: 'phase', phaseNumber, area };
    }
  }

  if (DHA_ONLY.test(text)) return { kind: 'dha-all', phaseNumber: null, area: '' };

  const prefixed = text.match(/^(?:dha|defence|defense|defance)\s+(.+)$/);
  if (!prefixed) return { kind: 'other', phaseNumber: null, area: '' };

  const area = prefixed[1].trim();
  const tailTokens = area.split(/\s+/).filter(Boolean);
  if (!area || tailTokens.every((tok) => GENERIC_TAIL.has(tok))) {
    return { kind: 'phrase', phaseNumber: null, area: text };
  }
  return { kind: 'area', phaseNumber: null, area };
}

/**
 * The query string picks one area.
 * Phase / Ph + number is DHA. P + number, Pr + number, or Precinct is Bahria.
 * A phase word is never read as a precinct. A P-code is never read as a phase.
 */
function areaSearchTarget(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return { family: 'other' };
  const dha = interpretDhaSearch(text);
  const phaseMarker = dha.kind === 'phase' && dha.phaseNumber;
  const precinctMarker = hasPrecinctMarker(text);
  const bahriaWord = /\b(?:bahria|btk)\b/i.test(text);
  const dhaWord = /\b(?:dha|d\.h\.a|defence|defense|defance)\b/i.test(text);

  const phaseExtension = phaseMarker && (
    /^(?:ext|extension)$/i.test(String(dha.area || '').trim())
    || (!String(dha.area || '').trim() && /\b(?:ext|extension)\b/i.test(text))
  );
  if (phaseMarker && !phaseExtension && !precinctMarker && !(bahriaWord && !dhaWord)) {
    return { family: 'dha-phase', phaseNumber: dha.phaseNumber, area: dha.area || '' };
  }
  if (precinctMarker || bahriaWord) {
    const intent = interpretBtkSearch(text);
    if (intent) return { family: 'btk', intent };
  }
  if (phaseMarker && !phaseExtension) {
    return { family: 'dha-phase', phaseNumber: dha.phaseNumber, area: dha.area || '' };
  }
  return { family: 'other' };
}

/** DHA City, Clifton, and Bahria searches. A phase query is not one of these. */
function societySearchKind(parsed) {
  const text = String(parsed?.rawQuery || parsed?.displayQuery || '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || /\bphase\b/.test(text)) return null;
  if (/^(?:dck|dha city)\b/.test(text)) return 'dha-city';
  if (/\bclifton\b/.test(text)) return 'clifton';
  if (/\b(?:bahria|btk)\b/.test(text)) return 'bahria';
  return null;
}

const PLACE_KIND_DROP = new Set([
  'dha', 'defence', 'defense', 'defance', 'karachi', 'pakistan', 'phase',
  'commercial', 'avenue', 'khayaban', 'e', 'area', 'main', 'street', 'road',
  'lane', 'block', 'sector', 'market', 'comm', 'ave', 'shaheed', 'shahid'
]);

const PLACE_KIND_SPELLINGS = {
  bukhari: ['bukhari', 'bokhari'],
  saba: ['saba', 'sabah'],
  seher: ['seher', 'sehar', 'sahar'],
  tauheed: ['tauheed', 'toheed', 'touheed'],
  badar: ['badar', 'bader'],
  ittehad: ['ittehad', 'itihad', 'ittehaad'],
  shahbaz: ['shahbaz', 'shehbaz'],
  jami: ['jami', 'jamia'],
  small: ['small', 'chota', 'chhota'],
  darakhshan: ['darakhshan', 'darakshan'],
  ayobiya: ['ayobiya', 'ayobia', 'ayubi', 'ayubia'],
  shaheed: ['shaheed', 'shahid'],
  seaview: ['seaview', 'sea view']
};

/** Fold a place line so Commercial, Comm, Avenue, and Khayaban spellings compare. */
function placeSearchKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\bb\s*\/\s*w\b/g, ' between ')
    .replace(/\bb\s*\/\s*n\b/g, ' brand new ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(?:bokhari|bukahri|bokari)\b/g, 'bukhari')
    .replace(/\bsabah\b/g, 'saba')
    .replace(/\b(?:sehar|sahar|saher)\b/g, 'seher')
    .replace(/\b(?:toheed|touheed|tuheed)\b/g, 'tauheed')
    .replace(/\b(?:bader|badr)\b/g, 'badar')
    .replace(/\b(?:itihad|ittehaad|ethad|etihad|eithad|etihaad|itthad)\b/g, 'ittehad')
    .replace(/\b(?:shehbaz|shabaz)\b/g, 'shahbaz')
    .replace(/\bjamia\b/g, 'jami')
    .replace(/\b(?:khyaban|khybn|khaybn|khayabn|khayban|khyabn|khayaben|khyban|khay|khe|khy|khu)\b/g, 'khayaban')
    .replace(/\bkh\s+e\b/g, 'khayaban e')
    .replace(/\bkh\s+(?=[a-z]{3,})/g, 'khayaban e ')
    .replace(/\bcomm\b/g, 'commercial')
    .replace(/\bcom\b/g, 'commercial')
    .replace(/\bave\b/g, 'avenue')
    .replace(/\bst\b/g, 'street')
    .replace(/\bdarakshan\b/g, 'darakhshan')
    .replace(/\bshahid\b/g, 'shaheed')
    .replace(/\b(?:ayobia|ayubia|ayubi|ayoobi)\b/g, 'ayobiya')
    .replace(/\b(?:chhota|chota)\b/g, 'small')
    .replace(/\bsea\s*view\b/g, 'seaview');
}

/** A bare place name, with no commercial, avenue, or khayaban word. */
function barePlaceName(query) {
  const key = placeSearchKey(query)
    .replace(/\b(?:dha|defence|defense|defance|karachi|pakistan)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!key || /\b(?:commercial|avenue|khayaban|phase)\b/.test(key)) return null;
  if (/\b(?:khadda|khada|stadium|deltons?|daltons?)\b/.test(key)) return null;
  const names = key.split(' ').filter((word) => word.length >= 3 && !PLACE_KIND_DROP.has(word) && !/^\d+$/.test(word));
  if (names.length !== 1) return null;
  return names[0];
}

/** Bare name keeps the commercial, the khayaban, the avenue, and the plain name. */
function barePlaceKeeps(row, name) {
  if (!name) return true;
  const text = listingKindText(row);
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text);
}

/**
 * A search that names commercial, avenue, or khayaban.
 * A bare name such as "saba" or "bukhari" returns null, so both places stay in.
 * Khadda, Stadium, and Delton stay one family.
 */
function placeKindIntent(query) {
  const key = placeSearchKey(query);
  if (!key) return null;
  if (/\b(?:khadda|khada|stadium|deltons?|daltons?)\b/.test(key)) return null;
  let kind = null;
  if (/\bcommercial\b/.test(key)) kind = 'commercial';
  else if (/\bavenue\b/.test(key)) kind = 'avenue';
  else if (/\bkhayaban\b/.test(key)) kind = 'khayaban';
  if (!kind) return null;
  const names = key.split(' ').filter((word) => (
    word.length >= 3 && !PLACE_KIND_DROP.has(word) && !/^\d+$/.test(word)
  ));
  if (names[0] === 'akram') {
    const akramNames = names.filter((word) => word !== 'hussain');
    if (!akramNames.length) return null;
    return { kind, names: akramNames, name: akramNames.join(' ') };
  }
  if (!names.length) return null;
  return { kind, names, name: names.join(' ') };
}

function placeKindSpellings(name) {
  return PLACE_KIND_SPELLINGS[name] || [name];
}

function titlePlaceWords(name) {
  return String(name || '').replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** SQL phrases for one specified place. Hyphen and space forms both match. */
function placeKindTerms(intent) {
  if (!intent || !intent.names || !intent.names.length) {
    return { areas: [], tokens: [], labels: [] };
  }
  const areas = [];
  const push = (term) => {
    const text = String(term || '').trim().toLowerCase();
    if (text.length >= 3 && !areas.includes(text)) areas.push(text);
  };
  const stems = intent.names.map((name) => placeKindSpellings(name));
  const combos = stems.reduce((acc, options) => {
    if (!acc.length) return options.map((word) => [word]);
    const next = [];
    for (const prefix of acc) {
      for (const word of options) next.push(prefix.concat(word));
    }
    return next;
  }, []);
  for (const parts of combos) {
    const name = parts.join(' ');
    const dashed = parts.join('-');
    if (intent.kind === 'commercial') {
      push(`${name} commercial`);
      push(`${name} comm`);
      push(`${name} com`);
      push(`commercial ${name}`);
      push(`comm ${name}`);
      push(`com ${name}`);
    } else     if (intent.kind === 'avenue') {
      push(`${name} avenue`);
      push(`${name} ave`);
      push(`avenue ${name}`);
      if (name === 'sunrise') {
        push('sunrise street');
        push('sunrise st');
        push('street sunrise');
      }
    } else if (intent.kind === 'khayaban') {
      push(`khayaban e ${name}`);
      push(`khayaban-e-${dashed}`);
      push(`khayaban ${name}`);
      push(`khayaban-e-${name}`);
      push(`khy e ${name}`);
      push(`khy-e-${dashed}`);
      push(`khy-e ${name}`);
      push(`khy ${name}`);
      push(`khy-${dashed}`);
      push(`khyaban e ${name}`);
      push(`khyaban ${name}`);
      push(`khay e ${name}`);
      push(`khay ${name}`);
      push(`khay-e-${dashed}`);
      push(`kh e ${name}`);
      push(`kh-e-${dashed}`);
      push(`kh ${name}`);
      push(`khyban e ${name}`);
      push(`khyban ${name}`);
      push(`main ${name}`);
      push(`main khayaban ${name}`);
      push(`main khayaban e ${name}`);
      push(`main khy ${name}`);
      push(`main khy e ${name}`);
      push(`main khay ${name}`);
      push(`main kh ${name}`);
    }
    if (/\bmuhammad hussain\b|\bmohammad hussain\b/.test(name)) {
      push('muhammad hussain');
      push('mohammad hussain');
    }
  }
  const labelName = titlePlaceWords(intent.name);
  const labels = intent.kind === 'commercial'
    ? [`${labelName} Commercial`]
    : intent.kind === 'avenue'
      ? [`${labelName} Avenue`]
      : [`Khayaban-e-${labelName}`];
  return { areas, tokens: areas.slice(), labels };
}

function cleanKindField(part) {
  const key = placeSearchKey(part);
  return key.replace(/\b(?:near|opposite|opp|behind|beside|between|btw|before|after|facing)\b.*$/, ' ').trim();
}

function listingKindFields(row) {
  const fields = [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .map(cleanKindField)
    .filter(Boolean);
  if (fields.length) return fields;
  return (Array.isArray(row?.place_tags) ? row.place_tags : []).map(cleanKindField).filter(Boolean);
}

function listingKindText(row) {
  return listingKindFields(row).join(' ');
}

function listingMentionFields(row) {
  const fields = listingKindFields(row);
  const extra = [row?.listing_excerpt, row?.summary, row?.property_sub_type]
    .map(cleanKindField)
    .filter(Boolean);
  return fields.concat(extra);
}

function escapePlaceWord(name) {
  return String(name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function placeKindNamePattern(intent) {
  const names = (intent.names || [intent.name]).map((name) => String(name || '').trim()).filter(Boolean);
  if (!names.length) return '';
  return names.map((name) => {
    const spellings = [...new Set(placeKindSpellings(name).map((word) => String(word || '').trim()).filter(Boolean))];
    return `(?:${spellings.map(escapePlaceWord).join('|')})`;
  }).join('\\s+');
}

function textNamesCommercial(text, intent) {
  const name = placeKindNamePattern(intent);
  if (!name || !text) return false;
  if (new RegExp(`\\b(?:${name})\\s+commercial\\b|\\bcommercial\\s+(?:${name})\\b`).test(text)) return true;
  return new RegExp(`\\b(?:${name})\\b`).test(text) && /\bcommercial\b/.test(text);
}

function listingRawPlaceFields(row) {
  return [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .map((part) => placeSearchKey(part))
    .filter(Boolean);
}

function listingRawMentionFields(row) {
  const fields = listingRawPlaceFields(row);
  const extra = [row?.listing_excerpt, row?.summary, row?.property_sub_type]
    .map((part) => placeSearchKey(part))
    .filter(Boolean);
  return fields.concat(extra);
}

function textNamesAvenue(text, intent) {
  const name = placeKindNamePattern(intent);
  if (!name || !text) return false;
  return new RegExp(`\\b(?:${name})\\s+avenue\\b|\\bavenue\\s+(?:${name})\\b`).test(text);
}

function textNamesKhayaban(text, intent) {
  const name = placeKindNamePattern(intent);
  if (!name || !text) return false;
  if (new RegExp(`\\bkhayaban(?:\\s+e)?\\s+(?:${name})\\b|\\b(?:${name})\\s+khayaban\\b`).test(text)) return true;
  if (
    new RegExp(`\\bmain\\s+(?:khayaban(?:\\s+e)?\\s+)?(?:${name})\\b`).test(text)
    && !textNamesCommercial(text, intent)
    && !textNamesAvenue(text, intent)
  ) {
    return true;
  }
  return false;
}

function listingNamesKhayaban(row, intent) {
  return listingRawPlaceFields(row).some((text) => textNamesKhayaban(text, intent));
}

function listingNamesCommercial(row, intent) {
  return listingRawMentionFields(row).some((text) => textNamesCommercial(text, intent));
}

function listingPlaceNamesCommercial(row, intent) {
  return listingRawPlaceFields(row).some((text) => textNamesCommercial(text, intent));
}

function listingPlaceNamesAvenue(row, intent) {
  return listingKindFields(row).some((text) => textNamesAvenue(text, intent));
}

function listingPlaceIsGeneric(row) {
  const text = listingRawPlaceFields(row).join(' ');
  if (!text) return true;
  const leftover = text
    .replace(/\b(?:dha|defence|defense|defance|karachi|pakistan|phase|ph|area|street|road|lane|block|sector|extension|ext|near|opposite|opp)\b/g, ' ')
    .replace(/\b(?:viii|vii|iii|xii|xi|ix|vi|iv|ii|x|v|i)\b/g, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)?\b/g, ' ')
    .replace(/\b[a-z]\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return !leftover;
}

function listingPlaceMentionsStem(row, intent) {
  const name = placeKindNamePattern(intent);
  if (!name) return false;
  const re = new RegExp(`\\b(?:${name})\\b`);
  return listingKindFields(row).some((text) => re.test(text));
}

function listingAreaField(row) {
  return cleanKindField(row?.area);
}

function listingSecondaryKindFields(row) {
  return [row?.vicinity, row?.location_text, row?.street_text]
    .map(cleanKindField)
    .filter(Boolean);
}

function textNamesAnyCommercial(text) {
  return /\bcommercial\b/.test(String(text || ''));
}

/** Offices, shops, mezzanines, and workspaces are commercial inventory. */
function isCommercialUnit(row) {
  const type = String(row?.property_type || row?.propertyType || '').toLowerCase();
  if (/\b(office|shop|commercial|showroom|retail|warehouse|comercial|commerical|commericial)\b/.test(type)) {
    return true;
  }
  const text = [
    row?.property_type,
    row?.property_sub_type,
    row?.listing_excerpt,
    row?.summary,
    row?.area,
    row?.vicinity
  ].map((part) => String(part || '')).join(' ');
  return /\b(offices?|shops?|mezzanines?|mezanines?|mezz|workspaces?|work\s*spaces?)\b/i.test(text);
}

function listingMentionsPlaceName(row, intent) {
  const name = placeKindNamePattern(intent);
  if (!name) return false;
  const re = new RegExp(`\\b(?:${name})\\b`);
  return listingMentionFields(row).some((text) => re.test(text));
}

function listingOnOtherRoad(row, intent) {
  if (listingPlaceNamesCommercial(row, intent)) return false;
  if (listingNamesKhayaban(row, intent) || listingPlaceNamesAvenue(row, intent)) return true;
  const name = placeKindNamePattern(intent);
  if (name && listingRawPlaceFields(row).some((text) => new RegExp(`\\b(?:${name})\\s+road\\b`).test(text))) {
    return true;
  }
  if (!listingRawPlaceFields(row).length) {
    if (listingNamesCommercial(row, intent)) return false;
    const mention = listingRawMentionFields(row).join(' ');
    return textNamesKhayaban(mention, intent) || textNamesAvenue(mention, intent);
  }
  return false;
}

/** Keep a listing only when it names the commercial, avenue, or khayaban that was searched. */
function placeKindKeeps(row, intent) {
  if (!intent || !intent.name) return true;
  const name = intent.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (intent.kind === 'commercial') {
    if (listingOnOtherRoad(row, intent)) return false;
    if (listingPlaceNamesCommercial(row, intent)) return true;
    if (listingNamesCommercial(row, intent) && (listingPlaceIsGeneric(row) || listingPlaceMentionsStem(row, intent) || !listingRawPlaceFields(row).length)) {
      return true;
    }
    if (isCommercialUnit(row) && listingPlaceMentionsStem(row, intent)) return true;
    if (!listingKindFields(row).length && isCommercialUnit(row) && listingMentionsPlaceName(row, intent)) return true;
    return false;
  }
  if (intent.kind === 'avenue') {
    const re = new RegExp(`\\b${name}\\s+avenue\\b|\\bavenue\\s+${name}\\b`);
    if (listingKindFields(row).some((text) => re.test(text))) return true;
    if (intent.name === 'sunrise') {
      return listingKindFields(row).some((text) => /\bsunrise\s+(?:street|st)\b|\b(?:street|st)\s+sunrise\b/.test(text));
    }
    return false;
  }
  if (intent.kind === 'khayaban') {
    if (/\bmuhammad hussain\b/.test(intent.name) || /\bmohammad hussain\b/.test(intent.name)) {
      const text = listingRawMentionFields(row).join(' ');
      if (/\b(?:muhammad|mohammad)\s+hussain\b/.test(text)) return true;
    }
    const area = placeSearchKey(row?.area);
    if (area) {
      if (textNamesKhayaban(area, intent)) return true;
      if (textNamesCommercial(area, intent) || textNamesAnyCommercial(area) || textNamesAvenue(area, intent)) {
        return false;
      }
    }
    const secondary = [row?.vicinity, row?.location_text, row?.street_text]
      .map((part) => placeSearchKey(part))
      .filter(Boolean);
    if (secondary.some((text) => textNamesKhayaban(text, intent))) return true;
    if (listingPlaceIsGeneric(row) || !listingRawPlaceFields(row).length) {
      return listingRawMentionFields(row).some((text) => (
        textNamesKhayaban(text, intent) && !textNamesAnyCommercial(text)
      ));
    }
    return false;
  }
  return true;
}

const AREA_SEARCH_DROP = new Set([
  'dha', 'defence', 'defense', 'defance', 'karachi', 'pakistan', 'phase', 'ph',
  'commercial', 'avenue', 'khayaban', 'e', 'area', 'main', 'street', 'road',
  'lane', 'block', 'sector', 'market', 'comm', 'ave', 'st', 'near', 'the',
  'and', 'park', 'villa', 'villas', 'apartment', 'apartments', 'flat', 'flats',
  'golf', 'course', 'staff', 'extension', 'ext', 'shaheed', 'shahid', 'view'
]);

const OUTSIDE_DHA_QUERY = /\b(?:gulshan|pechs|dhoraji|gulistan|johar|civil|nagan|superhighway|gizri|zamzama|seaview|tanzeem|darakhshan|momin)\b/;

function listingAreaSearchText(row) {
  const place = placeSearchKey([
    row?.area, row?.vicinity, row?.location_text, row?.street_text,
    ...(Array.isArray(row?.place_tags) ? row.place_tags : [])
  ].filter(Boolean).join(' '));
  if (place && !listingPlaceIsGeneric(row)) return place;
  return placeSearchKey([
    place,
    row?.listing_excerpt,
    row?.summary
  ].filter(Boolean).join(' '));
}

function letteredStreetLetter(query) {
  const key = placeSearchKey(query)
    .replace(/\b(?:dha|defence|defense|defance|karachi|pakistan|phase)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const match = key.match(/^(?:street\s+)?([a-hj-p])(?:\s+street)?$/)
    || key.match(/^([a-hj-p])\s+street$/)
    || key.match(/^street\s+([a-hj-p])$/);
  return match ? match[1] : null;
}

function listingHasLetteredStreet(row, letter) {
  if (!letter) return false;
  const fields = [
    row?.area, row?.vicinity, row?.location_text, row?.street_text,
    ...(Array.isArray(row?.place_tags) ? row.place_tags : [])
  ].map((part) => placeSearchKey(part)).filter(Boolean);
  const place = fields.join(' ');
  const texts = fields.length && !listingPlaceIsGeneric(row)
    ? fields
    : fields.concat([row?.listing_excerpt, row?.summary].map((part) => placeSearchKey(part)).filter(Boolean));
  const re = new RegExp(
    `(?:(?<!\\b(?:9|[1-9]\\d+)\\s)(?<!\\d(?:st|nd|rd|th)\\s)(?<!zone\\s)\\b${letter}\\s+street\\b(?!\\s*\\d)|(?<!\\d\\s)\\bstreet\\s+${letter}\\b)`
  );
  return texts.some((text) => re.test(text));
}

function phaseExtensionNumber(query) {
  const key = placeSearchKey(query);
  const match = key.match(/\bphase\s*(\d{1,2}|vii|viii|vi|iv|iii|ii|ix|xi|xii|x|v|i)\s+(?:ext|extension)\b/);
  if (!match) return null;
  const raw = match[1];
  if (/^\d+$/.test(raw)) return Number(raw);
  const roman = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
  return roman[raw] || null;
}

function listingHasPhaseExtension(row, phaseNumber) {
  if (!phaseNumber) return false;
  const text = listingAreaSearchText(row);
  const roman = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi', 7: 'vii', 8: 'viii' };
  const romanWord = roman[phaseNumber] || '';
  const phaseBit = romanWord
    ? `(?:${phaseNumber}|${romanWord})`
    : String(phaseNumber);
  return new RegExp(`\\bphase\\s*${phaseBit}\\s+(?:ext|extension)\\b`).test(text);
}

function specificAreaIntent(query) {
  const raw = String(query || '').trim();
  if (!raw) return null;
  const letter = letteredStreetLetter(raw);
  if (letter) {
    return {
      kind: 'letter-street',
      letter,
      terms: [`${letter} street`, `street ${letter}`, `${letter} st`, `st ${letter}`],
      tokens: [`${letter} street`, `street ${letter}`],
      labels: [`${letter.toUpperCase()} Street`]
    };
  }
  const extPhase = phaseExtensionNumber(raw);
  if (extPhase) {
    return {
      kind: 'phase-extension',
      phaseNumber: extPhase,
      terms: [`phase ${extPhase} extension`, `phase ${extPhase} ext`, `phase ${extPhase}extension`],
      tokens: [`phase ${extPhase} extension`, `phase ${extPhase} ext`],
      labels: [`Phase ${extPhase} Extension`]
    };
  }
  if (placeKindIntent(raw) || sabaSearchIntent(raw)) return null;
  const key = placeSearchKey(raw);
  if (!key) return null;
  if (/\b(?:khadda|khada|stadium|deltons?|daltons?)\b/.test(key)) return null;
  if (/\bsmall\s+(bukhari|nishat)\b/.test(key) || /\b(bukhari|nishat)\s+small\b/.test(key)) {
    const name = (key.match(/\b(bukhari|nishat)\b/) || [])[1];
    return {
      kind: 'small-place',
      name,
      terms: [`small ${name}`, `chota ${name}`, `chhota ${name}`, `${name} small`],
      tokens: [`small ${name}`, `chota ${name}`],
      labels: [`Small ${name[0].toUpperCase()}${name.slice(1)}`]
    };
  }
  if (/\bgolf\s+course\b/.test(key)) {
    return {
      kind: 'golf-course',
      terms: ['golf course', 'golf course road', 'golf course street'],
      tokens: ['golf course'],
      labels: ['Golf Course Road']
    };
  }
  if (/\bayobiya\b/.test(key) && /\b(?:staff|lane)\b/.test(key)) {
    return {
      kind: 'ayobiya-lane',
      terms: ['ayobiya staff', 'ayobiya lane', 'ayobia staff', 'ayobia lane', 'ayubi lane', 'ayubia lane'],
      tokens: ['ayobiya'],
      labels: ['Ayobiya Staff Lane']
    };
  }
  const words = key.split(' ').filter(Boolean);
  const distinctive = words.filter((word) => word.length >= 3 && !AREA_SEARCH_DROP.has(word) && !/^\d+$/.test(word));
  const wantsPark = /\bpark\b/.test(key);
  const wantsVilla = /\bvilla\b/.test(key);
  const wantsApartment = /\bapartments?\b/.test(key);
  if (!distinctive.length && !wantsPark && !wantsVilla) return null;
  if (distinctive.length === 1 && !wantsPark && !wantsVilla && !wantsApartment && words.length === 1) {
    if (!['gizri', 'zamzama', 'seaview', 'darakhshan', 'tanzeem'].includes(distinctive[0])) return null;
  }
  if (!distinctive.length) return null;
  const phrase = distinctive.join(' ');
  const terms = [phrase, key];
  if (wantsPark) terms.push(`${phrase} park`, `park ${phrase}`);
  if (distinctive.includes('nisar')) terms.push('nisar shaheed', 'nisar shahid', 'nisar shaheed park', 'nisar shahid park');
  if (distinctive.includes('darakhshan')) terms.push('darakhshan', 'darakshan', 'darakhshan villa', 'darakshan villa');
  if (distinctive.includes('seaview') || /\bseaview\b/.test(key)) terms.push('seaview', 'sea view', 'seaview apartments', 'sea view apartments');
  if (distinctive.includes('zamzama')) terms.push('zamzama', 'zamzama park', 'zamzama commercial');
  if (distinctive.includes('rahat') && wantsPark) terms.push('rahat park');
  return {
    kind: 'named-area',
    distinctive,
    wantsPark,
    wantsVilla,
    wantsApartment,
    terms: [...new Set(terms.filter((term) => String(term || '').trim().length >= 3))],
    tokens: distinctive,
    labels: [raw]
  };
}

function specificAreaSearch(query) {
  return specificAreaIntent(query);
}

function specificAreaSqlRegex(query) {
  const intent = specificAreaIntent(query);
  if (!intent) return '';
  if (intent.kind === 'letter-street') {
    const letter = intent.letter;
    return `(^|[^a-z0-9])${letter}[[:space:]-]+(street|st)([^a-z]|$)|(^|[^a-z0-9])(street|st)[[:space:]-]+${letter}([^a-z]|$)`;
  }
  if (intent.kind === 'phase-extension') {
    const n = intent.phaseNumber;
    const roman = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi', 7: 'vii', 8: 'viii' }[n] || '';
    const phaseBit = roman ? `(${n}|${roman})` : String(n);
    return `phase[[:space:]-]*${phaseBit}[[:space:]-]*(ext|extension)`;
  }
  if (intent.kind === 'small-place') {
    return `(small|chota|chhota)[[:space:]-]+${intent.name}|${intent.name}[[:space:]-]+(small|chota|chhota)`;
  }
  if (intent.kind === 'golf-course') return 'golf[[:space:]-]*course';
  if (intent.kind === 'ayobiya-lane') {
    return '(ayobiya|ayobia|ayubi|ayubia).{0,24}(staff|lane)|(staff|lane).{0,24}(ayobiya|ayobia|ayubi|ayubia)';
  }
  const parts = (intent.terms || []).map((term) => String(term || '').trim().toLowerCase()).filter((term) => term.length >= 3);
  if (!parts.length) return '';
  return parts.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[[:space:]-]+')).join('|');
}

function listingMatchesSpecificArea(row, intent) {
  if (!intent) return true;
  if (intent.kind === 'letter-street') return listingHasLetteredStreet(row, intent.letter);
  if (intent.kind === 'phase-extension') return listingHasPhaseExtension(row, intent.phaseNumber);
  const text = listingAreaSearchText(row);
  if (!text) return false;
  if (intent.kind === 'small-place') {
    return new RegExp(`\\b(?:small|chota|chhota)\\s+${intent.name}\\b|\\b${intent.name}\\s+(?:small|chota|chhota)\\b`).test(text);
  }
  if (intent.kind === 'golf-course') {
    if (/\bbahria\b/.test(text) || /\bdha\s+city\b/.test(text) || /\bdck\b/.test(text)) return false;
    return /\bgolf\s+course\b/.test(text);
  }
  if (intent.kind === 'ayobiya-lane') {
    if (/\bphase\s*(?:2|ii)\b/.test(text) && !/\bphase\s*(?:7|vii)\b/.test(text)) return false;
    return /\bayobiya\b/.test(text) && /\b(?:staff|lane)\b/.test(text);
  }
  if (intent.wantsPark && !/\bpark\b/.test(text)) return false;
  if (intent.wantsVilla && !/\bvilla\b/.test(text) && !(intent.distinctive || []).includes('darakhshan')) return false;
  if ((intent.distinctive || []).includes('darakhshan') && !/\bdarakhshan\b/.test(text)) return false;
  if ((intent.distinctive || []).includes('seaview') && !/\bseaview\b/.test(text)) return false;
  if ((intent.distinctive || []).includes('nisar') && !/\bnisar\b/.test(text)) return false;
  if ((intent.distinctive || []).includes('zamzama') && !/\bzamzama\b/.test(text)) return false;
  if ((intent.distinctive || []).includes('rahat') && intent.wantsPark && !/\brahat\b/.test(text)) return false;
  return (intent.distinctive || []).every((word) => new RegExp(`\\b${escapePlaceWord(word)}s?\\b`).test(text));
}

function queryAllowsOutsideDha(query, row) {
  const q = placeSearchKey(query);
  if (!OUTSIDE_DHA_QUERY.test(q)) return false;
  const text = listingAreaSearchText(row);
  if (/\bgizri\b/.test(q) && /\bgizri\b/.test(text)) return true;
  if (/\bzamzama\b/.test(q) && /\bzamzama\b/.test(text)) return true;
  if (/\bseaview\b/.test(q) && /\bseaview\b/.test(text)) return true;
  if (/\bdarakhshan\b/.test(q) && /\bdarakhshan\b/.test(text)) return true;
  if (/\btanzeem\b/.test(q) && /\btanzeem\b/.test(text)) return true;
  if (/\bmomin\b/.test(q) && /\bmomin\b/.test(text)) return true;
  if (/\b(?:gulshan|pechs|dhoraji|gulistan|johar|civil|nagan|superhighway)\b/.test(q)) return true;
  return false;
}

function sabaQueryKey(query) {
  return String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bsabah\b/g, 'saba');
}

/** Bare Saba, Saba Commercial, or Saba Avenue. Null when the query is not a Saba search. */
function sabaSearchIntent(query) {
  const key = sabaQueryKey(query);
  if (!/\bsaba\b/.test(key)) return null;
  if (/\bsaba\s+comm(?:ercial)?\b/.test(key) || /\bcomm(?:ercial)?\s+saba\b/.test(key)) return 'commercial';
  if (/\bsaba\s+ave(?:nue)?\b/.test(key) || /\bave(?:nue)?\s+saba\b/.test(key)) return 'avenue';
  return 'all';
}

function sabaSearchTerms(intent) {
  if (intent === 'commercial') {
    return {
      areas: ['saba commercial', 'saba comm', 'sabah commercial', 'sabah comm'],
      tokens: ['saba commercial', 'saba comm', 'sabah commercial', 'sabah comm'],
      labels: ['Saba Commercial']
    };
  }
  if (intent === 'avenue') {
    return {
      areas: ['saba avenue', 'saba ave', 'sabah avenue', 'sabah ave'],
      tokens: ['saba avenue', 'saba ave', 'sabah avenue', 'sabah ave'],
      labels: ['Saba Avenue']
    };
  }
  return {
    areas: ['saba'],
    tokens: ['saba'],
    labels: ['Saba Avenue', 'Saba Commercial']
  };
}

function listingSabaFields(row) {
  const fields = [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .map((part) => sabaQueryKey(part))
    .filter(Boolean);
  if (fields.length) return fields;
  return (Array.isArray(row?.place_tags) ? row.place_tags : []).map((part) => sabaQueryKey(part)).filter(Boolean);
}

function sabaSearchKeeps(row, intent) {
  if (!intent) return true;
  const fields = listingSabaFields(row);
  if (intent === 'commercial') return fields.some((text) => /\bsaba\s+comm(?:ercial)?\b/.test(text));
  if (intent === 'avenue') return fields.some((text) => /\bsaba\s+ave(?:nue)?\b/.test(text));
  return fields.some((text) => /\bsaba\b/.test(text));
}

/**
 * An area search keeps that place. A different phase's place, the khayaban
 * when the query names the commercial, and a non-DHA neighborhood stay out.
 */
function areaQueryKeeps(row, query) {
  const q = String(query || '').trim();
  if (q.length < 3) return true;
  const qLow = q.toLowerCase();
  if (isOutsideDhaNeighborhood(row) && !queryAllowsOutsideDha(q, row)) {
    return false;
  }
  const kindIntent = placeKindIntent(q);
  if (kindIntent) {
    if (isBahriaTownListing(row) || isCliftonNeighborhood(row) || isDhaCityListing(row)) return false;
    return placeKindKeeps(row, kindIntent);
  }
  const sabaIntent = sabaSearchIntent(q);
  if (sabaIntent) {
    if (isBahriaTownListing(row) || isCliftonNeighborhood(row) || isDhaCityListing(row)) return false;
    return sabaSearchKeeps(row, sabaIntent);
  }
  const specific = specificAreaIntent(q);
  if (specific) {
    if (isBahriaTownListing(row) || isCliftonNeighborhood(row) || isDhaCityListing(row)) return false;
    if (isGulshanNeighborhood(row) && !/\bgulshan\b/.test(qLow)) return false;
    return listingMatchesSpecificArea(row, specific);
  }
  const bareName = barePlaceName(q);
  if (bareName) {
    if (isBahriaTownListing(row) || isCliftonNeighborhood(row) || isDhaCityListing(row)) return false;
    return barePlaceKeeps(row, bareName);
  }
  const qPlace = namedPlace({ is_property: true, area: q });
  if (qPlace) {
    if (isBahriaTownListing(row) || isCliftonNeighborhood(row) || isDhaCityListing(row)) return false;
    if (isGulshanNeighborhood(row) && !/\bgulshan\b/.test(qLow)) return false;
    return listingMentionsPlace(row, qPlace);
  }
  const qPhase = areaOnlyPhases({ is_property: true, area: q });
  const rPhase = areaOnlyPhases(row);
  if (qPhase.length === 1 && rPhase.length === 1 && qPhase[0] !== rPhase[0]) return false;
  const rowText = `${row?.area || ''} ${row?.vicinity || ''}`;
  if (/\bcommercial\b/i.test(q) && /\bkhayaban\b/i.test(rowText) && !/\bcommercial\b/i.test(rowText)) return false;
  if (/\bkhayaban\b/i.test(q) && /\bcommercial\b/i.test(rowText) && !/\bkhayaban\b/i.test(rowText)) return false;
  return true;
}

/** Keep a card in a society search. A DHA Karachi phase listing belongs in that phase. */
function societySearchKeeps(row, kind) {
  if (!kind) return true;
  if (kind === 'dha-city') return isDhaCityListing(row) || !isDhaKarachiPhaseListing(row);
  if (isDhaKarachiPhaseListing(row)) return false;
  return true;
}

module.exports = {
  parseSmartLocationQuery,
  buildSmartLocationSql,
  likeOr,
  buildPhaseRegex,
  buildStreetRegex,
  textHasPhase,
  textHasStreet,
  extractStreetNumber,
  buildOtherPhaseRegex,
  locationNamesOtherPhase,
  phaseSearchKeeps,
  phaseAreaList,
  phaseAreaLabels,
  streetMatchText,
  scoreLocationMatch,
  khayabanForms,
  correctPhaseTypos,
  interpretDhaSearch,
  areaSearchTarget,
  listingCoversPhase,
  isDefenceViewPlace,
  isCliftonOnlyPlace,
  parseScrapedMessageId,
  societySearchKind,
  societySearchKeeps,
  areaQueryKeeps,
  sabaSearchIntent,
  sabaSearchTerms,
  sabaSearchKeeps,
  placeKindIntent,
  placeKindTerms,
  placeKindKeeps,
  placeKindSpellings,
  isCommercialUnit,
  specificAreaIntent,
  specificAreaSearch,
  specificAreaSqlRegex,
  listingMatchesSpecificArea
};
