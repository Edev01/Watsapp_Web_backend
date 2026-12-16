/**
 * Heuristic split of agent broadcast WhatsApp messages into separate property offers.
 * The live normalizer uses this only to choose a one-message OpenAI call.
 * Inventory cards are the listings array OpenAI returns, not these slices.
 */

const OFFER_HINT =
  /(?:\b(?:yard|yrd|yards|sq\.?\s*yd|sqyd|sq\.?\s*ft|sqft|marla|kanal|plot|street|st\b|road|rd\b|phase|precinct|demand|dem\b|lac|lacs|lakh|crore|for sale|for rent|bungalow|banglow|house|flat|apartment|appartment|shop|commercial|residential|villa|allotment|series|ser\b|block|lane\d*)\b|(?:^|[^A-Za-z])P[\.\-\s]?\d{1,2}[A-Za-z]?\b|\b\d{2,5}\s*s\b)/i;

// A broadcast can list more than the model's 15-card cap. 40 is only a guard
// against one pasted essay becoming hundreds of cards.
const MAX_OFFERS = 40;

const SECTION_HEADER =
  /^\s*\*{0,2}\s*(bungalows?|banglows?|houses?|villas?|portions?|apartments?|appartments?|flats?|plots?|offices?|shops?)\s*(?:for\s+)?(rent|sale)?\s*\*{0,2}\s*$/i;

const SIZE_PHRASE =
  /\b\d+(?:\.\d+)?\s*(?:sq\.?\s*)?(?:yards?|yrds?|yrdd?|marlas?|kanals?|sq\.?\s*ft|sqft)\b/i;

const PRICE_WORD = 'arab|crores?|cror|kror|kro|crs?|cr|lakhs?|lacs?|lac|lkhs?';
const DEMAND_WORD = 'demands?|demnd|dmnd|dmd|dem|price|asking|rent';
const PRICE_PHRASE = new RegExp(
  `\\b(?:${DEMAND_WORD})\\s*[:\\-]?\\s*\\d+(?:\\.\\d+)?\\s*(?:${PRICE_WORD})\\b|\\b\\d+(?:\\.\\d+)?\\s*(?:${PRICE_WORD})\\b`,
  'i'
);

const SIZE_START =
  /(?:^|\n)\s*\*??\s*(?:\d+\s*\+\s*)?\d+(?:\.\d+)?\s*(?:yard|yrd|yards|sq\.?\s*yd|marla|kanal|sq\.?\s*ft)\b/gi;

function normalizePkMobile(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('92') && digits.length >= 12) digits = `0${digits.slice(2)}`;
  if (/^3\d{9}$/.test(digits)) digits = `0${digits}`;
  if (!/^03\d{9}$/.test(digits)) {
    // Keep plausible international numbers; reject short junk
    if (digits.length >= 10 && digits.length <= 15) return digits;
    return null;
  }
  return digits;
}

function extractSharedContacts(text) {
  const t = String(text || '');
  const found = new Set();
  // Allow dashes/spaces/markdown: 0318-2427563, 0309 8196446, +92 318 2427563, `0315-3732175`
  const re = /(?:\+?92[\s\-.]*)?0?3(?:[\s\-.]*\d){9}/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const phone = normalizePkMobile(m[0]);
    if (phone) found.add(phone);
  }
  return found.size ? [...found].join(', ') : null;
}

function looksLikeOffer(chunk) {
  const t = String(chunk || '').trim();
  if (t.length < 20) return false;
  if (!OFFER_HINT.test(t)) return false;
  // Ignore pure header/footer brand blocks without a size or street
  if (!/\d/.test(t) && !/\bstreet\b|\bphase\b|\blane\b/i.test(t)) return false;
  return true;
}

function matchSectionHeader(line) {
  const m = String(line || '').trim().match(SECTION_HEADER);
  if (!m) return null;
  return {
    property_type: typeFromWord(m[1]),
    purpose: m[2] ? (m[2].toLowerCase() === 'rent' ? 'RENT' : 'SALE') : null
  };
}

function typeFromWord(word) {
  const w = String(word || '').toLowerCase();
  if (/^apart|^flat|^appartment/.test(w)) return 'APARTMENT';
  if (/^office|^shop/.test(w)) return 'COMMERCIAL';
  if (/^plot/.test(w)) return 'PLOT';
  if (/^portion/.test(w)) return 'PORTION';
  if (/^house/.test(w)) return 'HOUSE';
  if (/^bungalow|^banglow|^villa/.test(w)) return 'BUNGALOW';
  return null;
}

function typeFromText(text) {
  const t = String(text || '');
  if (/\b(?:appartments?|apartments?|flats?)\b/i.test(t)) return 'APARTMENT';
  if (/\boffices?\b/i.test(t)) return 'COMMERCIAL';
  if (/\bplots?\b/i.test(t)) return 'PLOT';
  if (/\bportions?\b/i.test(t)) return 'PORTION';
  if (/\bhouses?\b/i.test(t)) return 'HOUSE';
  if (/\b(?:bungalows?|banglows?|villas?)\b/i.test(t)) return 'BUNGALOW';
  return null;
}

function purposeFromText(text) {
  const t = String(text || '');
  const rentAt = t.search(/\brent\b/i);
  const saleAt = t.search(/\b(?:for\s+sale|demand|sale)\b/i);
  if (rentAt >= 0 && saleAt < 0) return 'RENT';
  if (saleAt >= 0 && rentAt < 0) return 'SALE';
  if (rentAt >= 0 && saleAt >= 0) return saleAt > rentAt ? 'SALE' : 'RENT';
  return null;
}

function blockHasSize(text) {
  return SIZE_PHRASE.test(String(text || ''));
}

function blockHasPrice(text) {
  return PRICE_PHRASE.test(String(text || ''));
}

function statedPricePhrase(text) {
  const m = String(text || '').match(PRICE_PHRASE);
  return m ? m[0] : null;
}

/** Agent sign-off: phones, no size and no price. Not an inventory. */
function isAgentFooter(chunk) {
  const t = String(chunk || '');
  const phones = t.match(/(?:\+?92[\s\-.]*)?0?3(?:[\s\-.]*\d){9}/g) || [];
  if (!phones.length) return false;
  if (blockHasSize(t) || blockHasPrice(t)) return false;
  if (/\b(?:phase|demand|rent|sale|bed(?:room)?s?)\b/i.test(t)) return false;
  return true;
}

/**
 * Walk blank-line blocks in order. A line that is only "*Bungalows Rent*"
 * or "*Portions*" sets the type and purpose for the offers under it.
 */
function annotateParts(parts) {
  let section = { purpose: null, property_type: null };
  let sawHeader = false;
  const offers = [];
  for (const part of parts) {
    if (!part || isAgentFooter(part)) continue;
    const lines = String(part).split('\n');
    const header = matchSectionHeader(lines[0]);
    const rest = lines.slice(1).join('\n').trim();
    if (header) {
      sawHeader = true;
      section = header;
      if (!rest) continue;
    }
    const underSection = Boolean(section.property_type) && (blockHasSize(part) || blockHasPrice(part) || /\d/.test(part));
    if (!looksLikeOffer(part) && !(underSection && part.length >= 20)) continue;
    offers.push({
      text: part,
      purpose: purposeFromText(part) || section.purpose || null,
      property_type: typeFromText(part) || section.property_type || null
    });
  }
  return { offers, sawHeader };
}

function blockHasListMarker(text) {
  return /\(\d{1,2}\)/.test(String(text || ''));
}

function isSeparateInventory(info) {
  const offers = info.offers || [];
  if (offers.length < 2) return false;
  const complete = offers.filter((o) => blockHasSize(o.text) && blockHasPrice(o.text)).length;
  if (complete >= 2) return true;
  const numbered = offers.filter((o) => blockHasSize(o.text) && blockHasListMarker(o.text)).length;
  if (numbered >= 2) return true;
  const headed = offers.filter((o) => /^\s*\*[^*\n]{3,80}\*/.test(o.text)).length;
  if (headed >= 2) return true;
  return Boolean(info.sawHeader && offers.length >= 2);
}

function looseParts(text) {
  const pickBest = (current, candidate) => {
    if (!candidate || candidate.length < 2) return current;
    const curOffers = current.filter(looksLikeOffer).length;
    const nextOffers = candidate.filter(looksLikeOffer).length;
    if (nextOffers > curOffers) return candidate;
    if (nextOffers === curOffers && candidate.length > current.length) return candidate;
    return current;
  };

  let parts = text
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  parts = pickBest(
    parts,
    text
      .split(/(?=👉|(?:^|\n)\s*\*?\s*P\d{1,2}[A-Za-z]?\b)/)
      .map((p) => p.trim())
      .filter(Boolean)
  );

  parts = pickBest(
    parts,
    text
      .split(/(?=(?:^|\n)\s*\*[^*\n]{3,80}\*\s*(?:\n|$))/)
      .map((p) => p.trim())
      .filter(Boolean)
  );

  if (parts.length < 2) {
    const idxs = [];
    let m;
    const re = new RegExp(SIZE_START.source, SIZE_START.flags);
    while ((m = re.exec(text)) !== null) {
      idxs.push(m.index === 0 ? 0 : m.index + (m[0].startsWith('\n') ? 1 : 0));
    }
    if (idxs.length >= 2) {
      parts = [];
      for (let i = 0; i < idxs.length; i += 1) {
        const start = idxs[i];
        const end = i + 1 < idxs.length ? idxs[i + 1] : text.length;
        const slice = text.slice(start, end).trim();
        if (slice) parts.push(slice);
      }
    }
  }
  return parts;
}

/**
 * One object per inventory in a broadcast. A single ad stays one object,
 * even when a blank line separates the title from the price.
 * @param {string} rawText
 * @returns {{text:string, purpose:string|null, property_type:string|null}[]}
 */
function splitBroadcastOffers(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const blankParts = text.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  const blank = annotateParts(blankParts);
  if (isSeparateInventory(blank)) return blank.offers.slice(0, MAX_OFFERS);

  const loose = annotateParts(looseParts(text).filter((p) => !isAgentFooter(p)));
  if (isSeparateInventory(loose)) return loose.offers.slice(0, MAX_OFFERS);

  return [{
    text,
    purpose: purposeFromText(text),
    property_type: typeFromText(text)
  }];
}

/**
 * @param {string} rawText
 * @returns {string[]} one slice per inventory, or the whole message when it is one ad
 */
function splitPropertyOffers(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const annotated = splitBroadcastOffers(text);
  if (annotated.length < 2) return [text];
  return annotated.map((offer) => offer.text);
}

/** True when the raw message has several offers, so it needs its own OpenAI call. */
function messageNeedsOwnExtract(rawText) {
  return splitBroadcastOffers(rawText).length >= 2;
}

module.exports = {
  splitPropertyOffers,
  splitBroadcastOffers,
  messageNeedsOwnExtract,
  extractSharedContacts,
  looksLikeOffer,
  normalizePkMobile,
  statedPricePhrase,
  MAX_OFFERS
};
