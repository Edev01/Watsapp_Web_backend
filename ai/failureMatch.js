/** Numeric ids the model put on a batch reply, wherever the id field sits. */
function idsNamedByResponse(payload) {
  const ids = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, depth + 1));
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (/id$/i.test(key) && (typeof value === 'number' || typeof value === 'string')) {
        const n = Number(String(value).trim());
        if (Number.isFinite(n) && n > 0) ids.add(n);
      } else if (value && typeof value === 'object') {
        walk(value, depth + 1);
      }
    }
  };
  walk(payload, 0);
  return ids;
}

/**
 * Sent message ids that the reply did not name.
 * A reply that names every id is not a failure, even if an earlier pass said they were missing.
 * A reply we cannot read (no ids at all) keeps the original sent list.
 */
function unresolvedIds(messageIds, payload) {
  const sent = (messageIds || []).map(Number).filter((id) => id > 0);
  const found = idsNamedByResponse(payload);
  if (!payload || !found.size) return sent;
  return sent.filter((id) => !found.has(id));
}

function resultArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.results)) return payload.results;
  if (payload && payload.results && typeof payload.results === 'object') {
    return Object.entries(payload.results).map(([key, item]) => {
      if (item && typeof item === 'object' && item.id == null && /^\d+$/.test(String(key))) {
        return { ...item, id: Number(key) };
      }
      return item;
    });
  }
  return [];
}

function withResults(payload, results) {
  if (Array.isArray(payload)) return results;
  if (payload && Array.isArray(payload.results)) return { ...payload, results };
  if (payload && payload.results && typeof payload.results === 'object') {
    const next = {};
    results.forEach((item, index) => {
      const id = item && item.id != null ? item.id : index;
      next[id] = item;
    });
    return { ...payload, results: next };
  }
  return payload ? { ...payload, results } : { results };
}

const STOP_WORDS = new Set([
  'rent', 'sale', 'phase', 'karachi', 'plot', 'size', 'lakh', 'crore', 'house', 'flat',
  'area', 'with', 'from', 'this', 'that', 'have', 'available', 'contact', 'price',
  'commercial', 'residential', 'kanal', 'marla', 'yard', 'sqyd', 'apartment', 'portion',
  'floor', 'required', 'requirement', 'property', 'listing'
]);

function words(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3 && !STOP_WORDS.has(word))
  );
}

function overlap(left, right) {
  let count = 0;
  for (const word of left) if (right.has(word)) count += 1;
  return count;
}

function resultBlob(item) {
  const bits = [];
  const walk = (node, depth) => {
    if (node == null || depth > 4) return;
    if (typeof node === 'string' || typeof node === 'number') {
      bits.push(String(node));
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((entry) => walk(entry, depth + 1));
      return;
    }
    if (typeof node === 'object') {
      Object.entries(node).forEach(([key, value]) => {
        if (key !== 'id') walk(value, depth + 1);
      });
    }
  };
  walk(item, 0);
  return bits.join(' ');
}

/**
 * The model often returns one full listing per message and leaves the id off.
 * When the reply has one object per message, the object keeps that message's place.
 * Otherwise a result is attached only when its wording matches one message and no other.
 */
function attachMissingIds(messages, payload) {
  const sent = (messages || [])
    .map((message) => ({
      id: Number(message && message.id),
      words: words(message && (message.text || message.message))
    }))
    .filter((message) => message.id > 0);
  const results = resultArray(payload).map((item) => (
    item && typeof item === 'object' ? { ...item } : item
  ));
  if (!results.length || !sent.length) return payload;
  const sentIds = new Set(sent.map((message) => message.id));
  const claimed = new Set();
  results.forEach((item) => {
    const id = Number(item && item.id);
    if (sentIds.has(id)) claimed.add(id);
  });
  const noneNamed = claimed.size === 0;
  if (noneNamed && results.length === sent.length) {
    results.forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const slot = sent[index].id;
      if (claimed.has(slot)) return;
      item.id = slot;
      claimed.add(slot);
    });
    return withResults(payload, results);
  }
  results.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const id = Number(item.id);
    if (sentIds.has(id)) return;
    const blob = words(resultBlob(item));
    if (blob.size < 3) return;
    let best = null;
    let bestScore = 0;
    let second = 0;
    sent.forEach((message) => {
      if (claimed.has(message.id) || message.words.size < 3) return;
      const score = overlap(blob, message.words);
      if (score > bestScore) {
        second = bestScore;
        bestScore = score;
        best = message;
      } else if (score > second) {
        second = score;
      }
    });
    if (best && bestScore >= 3 && bestScore >= second + 2) {
      item.id = best.id;
      claimed.add(best.id);
    }
  });
  return withResults(payload, results);
}

module.exports = {
  idsNamedByResponse,
  unresolvedIds,
  attachMissingIds
};
