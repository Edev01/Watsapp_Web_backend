/**
 * Phase search keeps a listing when it belongs to one of these areas,
 * or when the listing mentions that phase. Phase 8 is added later.
 */

const PHASE_AREA_LISTS = {
  2: [
    'jami commercial', 'jamia commercial', 'jami comm',
    'a market', 'b market'
  ],
  4: [
    'gizri',
    'golf course',
    'nisar shaheed park', 'nisar shaheed'
  ],
  5: [
    'tauheed commercial', 'tauheed comm',
    'badar commercial', 'badar comm',
    'saba commercial', 'saba comm',
    'stadium commercial', 'stadium comm',
    'khadda market', 'khada market', 'khadda', 'khada',
    'delton', 'dalton', 'deltons', 'daltons',
    'zamzama commercial', 'zamzama comm', 'zamzama park',
    'seaview apartment', 'seaview apartments', 'sea view apartment', 'sea view apartments',
    'seaview', 'sea view',
    'khayaban momin',
    'khayaban tauheed',
    'khayaban tanzeem',
    'khayaban shamsheer',
    'khayaban janbaz',
    'khayaban mujahid',
    'a street', 'street a',
    'b street', 'street b'
  ],
  6: [
    'shahbaz commercial', 'shahbaz comm',
    'muslim commercial', 'muslim comm',
    'chota bukhari', 'small bukhari', 'bukhari commercial', 'bukhari comm',
    'ittehad commercial', 'ittehad comm',
    'rahat commercial', 'rahat comm',
    'nishat commercial', 'nishat comm',
    'chota nishat', 'small nishat',
    'khayaban nishat',
    'h street', 'street h',
    'f street', 'street f',
    'j street', 'street j',
    'g street', 'street g',
    'p street', 'street p',
    'popular avenue', 'popular ave',
    'darakhshan villa', 'darakshan villa', 'darakhshan', 'darakshan',
    'rahat park'
  ],
  7: [
    'seher commercial', 'seher comm',
    'khalid commercial', 'khalid comm',
    'tariq commercial', 'tariq comm',
    'ayobiya commercial', 'ayobiya comm', 'ayobia commercial', 'ayobia comm',
    'sunrise avenue', 'sunrise ave',
    'sunrise street', 'sunrise st',
    'creek lane',
    'khayaban saadi',
    'khayaban rizwan',
    'khayaban abbasi',
    'khayaban azeem',
    'khayaban anwari',
    'khayaban aziz bhatti',
    'khayaban mehfooz', 'khayaban mehfuz',
    'khayaban sarwar',
    'khayaban tufail', 'khayaban tufail shaheed',
    'khayaban shabbir', 'khayaban shabir',
    'khayaban muhammad hussain', 'khayaban mohammad hussain',
    'ayobiya staff lane', 'ayobia staff lane', 'ayobiya lane', 'ayobia lane',
    'khayaban akram hussain',
    'suffa university', 'dha suffa',
    'phase 7 extension', 'phase 7 ext', 'phase vii extension', 'phase vii ext'
  ]
};

function foldPhasePlace(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(?:bokhari|bukahri)\b/g, 'bukhari')
    .replace(/\b(?:sehar|sahar|saher)\b/g, 'seher')
    .replace(/\b(?:touheed|toheed|tuheed)\b/g, 'tauheed')
    .replace(/\b(?:bader|badr)\b/g, 'badar')
    .replace(/\b(?:itihad|ittehaad|etihad)\b/g, 'ittehad')
    .replace(/\b(?:shehbaz|shabaz)\b/g, 'shahbaz')
    .replace(/\bjamia\b/g, 'jami')
    .replace(/\bayobia\b/g, 'ayobiya')
    .replace(/\bmommin\b/g, 'momin')
    .replace(/\bshabir\b/g, 'shabbir')
    .replace(/\bmehfuz\b/g, 'mehfooz')
    .replace(/\bdarakshan\b/g, 'darakhshan')
    .replace(/\b(?:khyaban|khybn|khaybn|khayabn|khayban|khyabn|khayaben|khyban|khay|khe|khy|khu)\b/g, 'khayaban')
    .replace(/\bkh\s+e\b/g, 'khayaban')
    .replace(/\bkhayaban\s+e\b/g, 'khayaban')
    .replace(/\bcomm\b/g, 'commercial')
    .replace(/\bcom\b/g, 'commercial')
    .replace(/\bave\b/g, 'avenue')
    .replace(/\bst\b/g, 'street');
}

function phaseAreaList(phase) {
  const list = PHASE_AREA_LISTS[Number(phase)];
  return Array.isArray(list) ? list : null;
}

function phaseAreaLabels(phase) {
  const labels = {
    2: ['Jami Commercial', 'A Market', 'B Market'],
    4: ['Gizri', 'Golf Course Road', 'Nisar Shaheed Park'],
    5: ['Tauheed Commercial', 'Badar Commercial', 'Saba Commercial', 'Khadda Market', 'Zamzama'],
    6: ['Bukhari Commercial', 'Muslim Commercial', 'Rahat Commercial', 'Nishat Commercial', 'Shahbaz Commercial'],
    7: ['Seher Commercial', 'Khalid Commercial', 'Tariq Commercial', 'Phase 7 Extension']
  };
  return labels[Number(phase)] || [];
}

function textHasPhaseArea(text, phase) {
  const folded = foldPhasePlace(text);
  if (!folded) return false;
  const terms = phaseAreaList(phase);
  if (!terms) return false;
  return terms.some((term) => {
    const needle = foldPhasePlace(term);
    if (!needle) return false;
    return new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(folded);
  });
}

function listingPhasePlaceText(row) {
  return [
    row?.area,
    row?.vicinity,
    row?.location_text,
    row?.street_text
  ].map((part) => String(part || '')).join(' ');
}

function listingPhaseMentionText(row) {
  return [
    listingPhasePlaceText(row),
    row?.listing_excerpt,
    row?.summary
  ].map((part) => String(part || '')).join(' ');
}

function listingPlaceIsGenericForPhase(row) {
  const leftover = foldPhasePlace(listingPhasePlaceText(row))
    .replace(/\b(?:dha|defence|defense|defance|karachi|pakistan|phase|ph|area|street|road|lane|block|sector|extension|ext)\b/g, ' ')
    .replace(/\b(?:viii|vii|iii|xii|xi|ix|vi|iv|ii|x|v|i)\b/g, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)?\b/g, ' ')
    .replace(/\b[a-z]\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return !leftover;
}

function listingPlaceFields(row) {
  return [row?.area, row?.vicinity, row?.location_text, row?.street_text]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
}

function letteredStreetAcrossFields(left, right) {
  const a = foldPhasePlace(left);
  const b = foldPhasePlace(right);
  if (/\bstreet$/.test(a) && /^[a-z]\b/.test(b)) return true;
  if (/\b[a-z]$/.test(a) && /^street\b/.test(b)) return true;
  return false;
}

function khayabanCommercialClash(left, right, phase) {
  const terms = phaseAreaList(phase) || [];
  const names = terms
    .map((term) => foldPhasePlace(term))
    .filter((term) => term.endsWith(' commercial'))
    .map((term) => term.replace(/ commercial$/, ''))
    .filter(Boolean);
  const a = foldPhasePlace(left);
  const b = foldPhasePlace(right);
  return names.some((name) => {
    const khayaban = new RegExp(`\\bkhayaban\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const commercial = /\bcommercial\b/;
    const leftKhayaban = khayaban.test(a) && commercial.test(b) && !textHasPhaseArea(left, phase) && !textHasPhaseArea(right, phase);
    const rightKhayaban = khayaban.test(b) && commercial.test(a) && !textHasPhaseArea(left, phase) && !textHasPhaseArea(right, phase);
    return leftKhayaban || rightKhayaban;
  });
}

function joinedPhaseAreaMatch(row, phase) {
  const fields = listingPlaceFields(row);
  if (fields.some((field) => textHasPhaseArea(field, phase))) return true;
  for (let i = 0; i < fields.length - 1; i += 1) {
    const left = fields[i];
    const right = fields[i + 1];
    if (letteredStreetAcrossFields(left, right)) continue;
    if (khayabanCommercialClash(left, right, phase)) continue;
    if (textHasPhaseArea(`${left} ${right}`, phase)) return true;
  }
  return false;
}

function listingInPhaseAreas(row, phase) {
  if (!phaseAreaList(phase)) return false;
  if (joinedPhaseAreaMatch(row, phase)) return true;
  if (listingPlaceIsGenericForPhase(row)) {
    return textHasPhaseArea(`${row?.listing_excerpt || ''} ${row?.summary || ''}`, phase);
  }
  return false;
}

function sqlEscape(term) {
  return String(term || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[[:space:]-]+');
}

function sqlTermPattern(term) {
  let text = foldPhasePlace(term);
  if (!text) return '';
  text = sqlEscape(text);
  text = text.replace(/khayaban\[\[:space:\]-\]\+/g, '(khayaban|khyaban|khyban|khay|khy|khu|kh)[[:space:]-]*e?[[:space:]-]*');
  text = text.replace(/commercial/g, '(commercial|comm|com)');
  text = text.replace(/street/g, '(street|st)');
  text = text.replace(/avenue/g, '(avenue|ave)');
  text = text.replace(/tauheed/g, '(tauheed|touheed|toheed|tuheed)');
  text = text.replace(/seher/g, '(seher|sehar|sahar)');
  text = text.replace(/bukhari/g, '(bukhari|bokhari)');
  text = text.replace(/badar/g, '(badar|bader|badr)');
  text = text.replace(/ittehad/g, '(ittehad|itihad|ittehaad)');
  text = text.replace(/shahbaz/g, '(shahbaz|shehbaz|shabaz)');
  text = text.replace(/jami/g, '(jami|jamia)');
  text = text.replace(/ayobiya/g, '(ayobiya|ayobia)');
  text = text.replace(/momin/g, '(momin|mommin)');
  text = text.replace(/darakhshan/g, '(darakhshan|darakshan)');
  text = text.replace(/seaview/g, '(seaview|sea[[:space:]-]*view)');
  return text;
}

function phaseAreaSqlRegex(phase) {
  const terms = phaseAreaList(phase);
  if (!terms) return '';
  const parts = [...new Set(terms.map(sqlTermPattern).filter(Boolean))];
  return parts.length ? `\\m(${parts.join('|')})\\M` : '';
}

module.exports = {
  PHASE_AREA_LISTS,
  foldPhasePlace,
  phaseAreaList,
  phaseAreaLabels,
  textHasPhaseArea,
  listingPhasePlaceText,
  listingPhaseMentionText,
  listingInPhaseAreas,
  phaseAreaSqlRegex
};
