// Nepali lyrics: telling Nepali lines from English ones, and turning
// romanized Nepali ("ma timilai maya garchhu") into Devanagari
// ("म तिमीलाई माया गर्छु") so the Nepali voice can say it.
//
// Romanized Nepali has no fixed spelling: "a" is written for both अ and आ,
// "i" for both इ and ई, "t" for both त and ट. So common words come from a
// small dictionary of their usual spellings, and everything else follows
// simple rules: double a / i / u (aa, ii or ee, uu or oo) for the long
// vowels, a final a is आ (sapana -> सपना), a final i is ई (timi -> तिमी),
// and two consonants in a row join with a halanta (garchhu -> गर्छु).
// Uppercase T, D, N, S inside a word give the retroflex letters (baTo ->
// बाटो), M an anusvara (ं), ~ a chandrabindu (ँ) and H a visarga (ः).
// Nepali speech hardly tells long and short vowels apart, so a guess that
// spells a word "wrong" still sounds close.

const DEV_LETTER = /[\u0904-\u0939\u093D\u0950\u0958-\u0961\u0972-\u097F]/u;
const DEV_LETTERS = /[\u0904-\u0939\u093D\u0950\u0958-\u0961\u0972-\u097F]/gu;
const LATIN_LETTERS = /\p{Script=Latin}/gu;
const ALL_LETTERS = /\p{L}/gu;

export const hasDevanagari = (text) => DEV_LETTER.test(String(text || ''));

// Letters of a line by script.
export function scriptCounts(text) {
  const s = String(text || '');
  const dev = (s.match(DEV_LETTERS) || []).length;
  const latin = (s.match(LATIN_LETTERS) || []).length;
  const all = (s.match(ALL_LETTERS) || []).length;
  return { dev, latin, other: Math.max(0, all - dev - latin) };
}

// ---------- romanized Nepali -> Devanagari ----------

// Usual spellings of common words (lowercase romanization -> Devanagari).
export const LEXICON = Object.freeze(Object.assign(Object.create(null), {
  ma: 'म', mero: 'मेरो', meri: 'मेरी', mera: 'मेरा', malai: 'मलाई',
  timi: 'तिमी', timro: 'तिम्रो', timri: 'तिम्री', timra: 'तिम्रा', timilai: 'तिमीलाई',
  hami: 'हामी', hamro: 'हाम्रो', hamri: 'हाम्री', hamilai: 'हामीलाई',
  tapai: 'तपाईं', tapain: 'तपाईं', tapaai: 'तपाईं', uni: 'उनी', unko: 'उनको', usko: 'उसको',
  yo: 'यो', tyo: 'त्यो', yaha: 'यहाँ', tyaha: 'त्यहाँ', kaha: 'कहाँ', kahile: 'कहिले',
  kina: 'किन', ke: 'के', k: 'के', kasari: 'कसरी', kati: 'कति', kun: 'कुन', jun: 'जुन',
  cha: 'छ', chha: 'छ', chu: 'छु', chhu: 'छु', chau: 'छौ', chhau: 'छौ', chan: 'छन्', chhan: 'छन्',
  chaina: 'छैन', chhaina: 'छैन', chhainau: 'छैनौ', hoina: 'होइन', ho: 'हो', hos: 'होस्',
  huncha: 'हुन्छ', hunchha: 'हुन्छ', hunu: 'हुनु', bhayo: 'भयो', bhaye: 'भए', bhane: 'भने',
  bhanchu: 'भन्छु', bhanchhu: 'भन्छु', garchu: 'गर्छु', garchhu: 'गर्छु', garchau: 'गर्छौ', garchhau: 'गर्छौ',
  garcha: 'गर्छ', garchha: 'गर्छ', gara: 'गर', garne: 'गर्ने', gareko: 'गरेको', garera: 'गरेर',
  thiyo: 'थियो', thyo: 'थ्यो', thie: 'थिए',
  ra: 'र', ko: 'को', ki: 'कि', lai: 'लाई', le: 'ले', ni: 'नि', nai: 'नै', pani: 'पनि',
  sanga: 'सँग', sangai: 'सँगै', bata: 'बाट', dekhi: 'देखि', samma: 'सम्म', bina: 'बिना', jasto: 'जस्तो',
  maya: 'माया', mayalu: 'मायालु', prem: 'प्रेम', pyar: 'प्यार', man: 'मन', mann: 'मन', dil: 'दिल', mutu: 'मुटु',
  aaja: 'आज', aja: 'आज', bholi: 'भोलि', hijo: 'हिजो', raat: 'रात', rat: 'रात', din: 'दिन', bihan: 'बिहान', saanjh: 'साँझ', sanjh: 'साँझ',
  sapana: 'सपना', sapanaa: 'सपना', aankha: 'आँखा', ankha: 'आँखा', aansu: 'आँसु', ansu: 'आँसु',
  jindagi: 'जिन्दगी', jiwan: 'जीवन', jeevan: 'जीवन', jivan: 'जीवन', sansar: 'संसार', samjhana: 'सम्झना', yaad: 'याद', yad: 'याद',
  saathi: 'साथी', sathi: 'साथी', aama: 'आमा', ama: 'आमा', buwa: 'बुवा', baba: 'बाबा', didi: 'दिदी', dai: 'दाइ', bahini: 'बहिनी', bhai: 'भाइ',
  khushi: 'खुसी', khusi: 'खुसी', dukha: 'दुःख', sukha: 'सुख', ramro: 'राम्रो', ramri: 'राम्री', ramailo: 'रमाइलो',
  dherai: 'धेरै', thorai: 'थोरै', sabai: 'सबै', kohi: 'कोही', kei: 'केही', aba: 'अब', ahile: 'अहिले', pheri: 'फेरि', feri: 'फेरि', sadhai: 'सधैं',
  desh: 'देश', nepal: 'नेपाल', himal: 'हिमाल', pahad: 'पहाड', pahaad: 'पहाड', gaun: 'गाउँ', ghar: 'घर', bato: 'बाटो', baato: 'बाटो',
  aakash: 'आकाश', akash: 'आकाश', tara: 'तारा', ghaam: 'घाम', hawa: 'हावा', paani: 'पानी', phool: 'फूल', phul: 'फूल', ful: 'फूल',
  geet: 'गीत', git: 'गीत', gaau: 'गाऊ', gau: 'गाऊ', nacha: 'नाच', naach: 'नाच',
  chhito: 'छिटो', chito: 'छिटो', mitho: 'मीठो', thulo: 'ठूलो', sano: 'सानो', naya: 'नयाँ', purano: 'पुरानो',
  jau: 'जाऊ', jaau: 'जाऊ', aau: 'आऊ', aaun: 'आउँ', jaun: 'जाउँ', basa: 'बस', bas: 'बस', hasa: 'हाँस', haasa: 'हाँस',
  sagarmatha: 'सगरमाथा', kathmandu: 'काठमाडौं', pokhara: 'पोखरा', basanta: 'बसन्त', laligurans: 'लालीगुराँस', bihana: 'बिहान',
  ujyalo: 'उज्यालो', andhyaro: 'अँध्यारो', dhanyabad: 'धन्यवाद', dhanyabaad: 'धन्यवाद', gyani: 'ज्ञानी', namaste: 'नमस्ते', maaf: 'माफ', maf: 'माफ',
  haru: 'हरू', gyan: 'ज्ञान', gyaan: 'ज्ञान', bhagwan: 'भगवान', bhagawan: 'भगवान', sangeet: 'संगीत', sangit: 'संगीत', rang: 'रंग', lagi: 'लागि', laagi: 'लागि', mai: 'मै', timrai: 'तिम्रै', mayama: 'मायामा',
}));

// Endings written on to a word ("timilai", "gharma" is plain spelling).
const SUFFIXES = [['harulai', 'हरूलाई'], ['haruko', 'हरूको'], ['haru', 'हरू'], ['lai', 'लाई'], ['sangai', 'सँगै'], ['sanga', 'सँग'], ['bata', 'बाट'], ['dekhi', 'देखि'], ['samma', 'सम्म']];
// Short endings, split off only from a word in the dictionary ("nepalko"
// -> नेपाल + को, "gharma" -> घर + मा), since plenty of words end in them.
const SHORT_SUFFIXES = [['ko', 'को'], ['ki', 'की'], ['ka', 'का'], ['ma', 'मा'], ['le', 'ले'], ['bhanda', 'भन्दा'], ['jasto', 'जस्तो'], ['nai', 'नै'], ['ai', 'ै']];

// Consonants, longest first. [romanization, letter]
const CONS = [
  ['chh', 'छ'], ['ksh', 'क्ष'], ['shr', 'श्र'], ['gy', 'ज्ञ'],
  ['kh', 'ख'], ['gh', 'घ'], ['ch', 'च'], ['jh', 'झ'], ['Th', 'ठ'], ['Dh', 'ढ'], ['th', 'थ'], ['dh', 'ध'],
  ['ph', 'फ'], ['bh', 'भ'], ['sh', 'श'], ['Sh', 'ष'],
  ['k', 'क'], ['g', 'ग'], ['c', 'क'], ['j', 'ज'], ['T', 'ट'], ['D', 'ड'], ['N', 'ण'], ['t', 'त'], ['d', 'द'], ['n', 'न'],
  ['p', 'प'], ['f', 'फ'], ['b', 'ब'], ['m', 'म'], ['y', 'य'], ['r', 'र'], ['l', 'ल'], ['w', 'व'], ['v', 'व'],
  ['S', 'ष'], ['s', 'स'], ['h', 'ह'], ['z', 'ज'], ['q', 'क'], ['x', 'क्स'],
];
// Vowels, longest first: [romanization, independent letter, vowel sign]
const VOW = [
  ['aa', 'आ', 'ा'], ['ai', 'ऐ', 'ै'], ['au', 'औ', 'ौ'], ['ee', 'ई', 'ी'], ['ii', 'ई', 'ी'], ['oo', 'ऊ', 'ू'], ['uu', 'ऊ', 'ू'],
  ['a', 'अ', ''], ['i', 'इ', 'ि'], ['u', 'उ', 'ु'], ['e', 'ए', 'े'], ['o', 'ओ', 'ो'],
];
const HALANTA = '\u094D';

// One romanized word (letters only, original case) to Devanagari.
function wordToDev(word) {
  // A capital first letter ("Timi") or a word in capitals is just a
  // capital; uppercase letters inside a word mean retroflex.
  if (word === word.toUpperCase()) word = word.toLowerCase();
  else word = word[0].toLowerCase() + word.slice(1);
  const low = word.toLowerCase();
  if (LEXICON[low]) return LEXICON[low];
  for (const [end, dev] of SUFFIXES) {
    if (low.length > end.length + 1 && low.endsWith(end)) {
      const stem = word.slice(0, word.length - end.length);
      return wordToDev(stem) + dev;
    }
  }
  for (const [end, dev] of SHORT_SUFFIXES) {
    const stem = low.slice(0, low.length - end.length);
    if (low.length > end.length && low.endsWith(end) && LEXICON[stem] && stem.length > 1) return LEXICON[stem] + dev;
  }
  // Verb endings: a final -cha, -chu, -chau, -chan is छ, छु, छौ, छन्
  // (aaucha -> आउछ, garchu -> गर्छु), where ch alone is च elsewhere.
  if (/[aeiounr]ch(?:a|u|au|an)$/i.test(word) && word.length > 4) word = word.replace(/ch(a|u|au|an)$/i, 'chh$1');
  // "aaunchha": the n after au is a chandrabindu (आउँछ).
  word = word.replace(/(aa?u)n(?=chh)/i, '$1~');
  if (/.chhan$/i.test(word)) { const st = word.slice(0, -5); return wordToDev(st) + (/[^aeiou~]$/i.test(st) ? HALANTA : '') + 'छन्'; }
  // "gaun", "aaun", "garaun": a final -aun is ाउँ.
  let w = word, tail = '';
  if (/[^aeiou]aa?un$/i.test(w) || /^aa?un$/i.test(w)) { tail = 'ाउँ'; w = w.replace(/aa?un$/i, ''); if (!w) return 'आउँ'; }
  let out = '';
  let afterCons = false; // the last thing written was a consonant (with its inherent a)
  let i = 0;
  const src = w;
  while (i < w.length) {
    const ch = src[i];
    if (ch === 'M') { out += 'ं'; afterCons = false; i++; continue; }
    if (ch === 'H') { out += 'ः'; afterCons = false; i++; continue; }
    if (ch === '~') { out += 'ँ'; afterCons = false; i++; continue; }
    // Vowels: exact case first, then lowercase.
    let v = VOW.find(([r]) => src.startsWith(r, i)) || VOW.find(([r]) => src.toLowerCase().startsWith(r, i));
    if (v) {
      let [r, ind, sign] = v;
      const end = i + r.length >= w.length;
      // A final a is आ (sapana -> सपना); after chh it stays short (garchha -> गर्छ).
      if (r === 'a' && end && afterCons && !/chha$/i.test(w)) sign = 'ा';
      // A final i is ई (timi -> तिमी); a final u stays short.
      if (r === 'i' && end && afterCons) sign = 'ी';
      if (r === 'i' && end && !afterCons && out) ind = 'ई';
      out += afterCons ? sign : ind;
      afterCons = false;
      i += r.length;
      continue;
    }
    const c = CONS.find(([r]) => src.startsWith(r, i)) || CONS.find(([r]) => src.toLowerCase().startsWith(r, i));
    if (c) {
      // n before k, kh, g or gh is an anusvara (sangeet -> संगीत).
      if (c[0] === 'n' && /^(?:k|g)/.test(src.slice(i + 1)) && !afterCons && out) { out += 'ं'; i += 1; continue; }
      if (afterCons) out += HALANTA; // two consonants in a row join
      out += c[1];
      afterCons = true;
      i += c[0].length;
      continue;
    }
    i++; // anything else (an apostrophe) is dropped
  }
  return out + tail;
}

// A romanized line (or word) to Devanagari. Words already in Devanagari,
// numbers and punctuation pass through.
export function toDevanagari(text) {
  return String(text || '').replace(/[A-Za-z~'’]+/g, (m) => {
    const word = m.replace(/['’]/g, '');
    return /[A-Za-z]/.test(word) ? wordToDev(word) : word;
  });
}

// Devanagari back to a plain romanization (for display and tests). Not the
// inverse of toDevanagari: it writes aa, ee, oo for the long vowels.
const ROM_CONS = { 'क्ष': 'ksh', 'ज्ञ': 'gy', 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'w', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ज़': 'z', 'फ़': 'f', 'ड़': 'r', 'ढ़': 'rh' };
const ROM_SIGN = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri' };
const ROM_IND = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri' };
export function toRoman(text) {
  const s = String(text || '').normalize('NFC');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    let ch = s[i];
    if (s[i + 1] === '\u093C' && ROM_CONS[ch + '\u093C']) { ch += '\u093C'; i++; }
    else if (s[i + 1] === HALANTA && ROM_CONS[s.slice(i, i + 3)]) { ch = s.slice(i, i + 3); i += 2; }
    if (ROM_CONS[ch]) {
      const wordStart = i === 0 || !/[\u0900-\u0963]/.test(s[i - 1]);
      out += ROM_CONS[ch];
      const next = s[i + 1];
      if (next === HALANTA) { i++; continue; }
      if (ROM_SIGN[next]) { out += ROM_SIGN[next]; i++; continue; }
      // The inherent a, left out at the end of a longer word (देश -> desh).
      const lastInWord = !next || !/[\u0900-\u0963]/.test(next);
      if (!lastInWord || wordStart) out += 'a';
      continue;
    }
    if (ROM_IND[ch]) { out += ROM_IND[ch]; continue; }
    if (ch === 'ं' || ch === 'ँ') { out += 'n'; continue; }
    if (ch === 'ः' || ch === HALANTA || ch === '\u093C') continue;
    if (ch === '।' || ch === '॥') { out += '.'; continue; }
    out += ch;
  }
  return out;
}

// ---------- which language a line is in ----------

// Common romanized Nepali words, and common English words. A word in both
// lists (like "man") counts for neither.
const NE_WORDS = new Set(Object.keys(LEXICON).filter((w) => !w.endsWith('_')).concat([
  'garnu', 'jaane', 'jane', 'aaune', 'aune', 'hera', 'herera', 'bolau', 'bolaa', 'sunau', 'sunaau', 'basna', 'khojna', 'paauna', 'pauna',
  'mayaa', 'timile', 'maile', 'hamile', 'uslai', 'unlai', 'mailai', 'timisanga', 'masanga', 'birsi', 'birsana', 'parkhi', 'parkhanchu',
  'dhadkan', 'dhadkanchha', 'roi', 'runa', 'ruwai', 'hasi', 'haasi', 'khola', 'nadi', 'jhari', 'sirjana', 'lekh', 'mayalu',
]));
const EN_WORDS = new Set(('the a an and or but you your yours i im i\'m me my mine we our us they them their he she him her his it its is are was were be been am '
  + 'do does did dont don\'t to of in on at for with from by this that these those all so no not yes love heart night light baby oh yeah feel know go '
  + 'come can will just like when what where why how there here now never ever every time way down up out into over through life world dream '
  + 'tonight again still let take make hold want need see say sing dance run fire rain sky sun moon star stars home road day away gonna wanna '
  + 'girl boy one more some say said only back good bad right wrong gone free fly high low tell give got get been lost found until without '
  + 'cause because if then than too very really always forever together alone hand hands eyes face smile tears inside outside under above').split(/\s+/));
['man', 'ma', 'ho', 'ke', 'ni', 'ki', 'ko', 'le', 'ra', 'k', 'bas', 'din', 'dil', 'mai', 'jun', 'dai', 'bhai', 'hos', 'tara', 'rat', 'raat', 'chu', 'cha', 'mera', 'aja'].forEach((w) => EN_WORDS.delete(w));
const NE_AMBIGUOUS = new Set(['man', 'ho', 'ma', 'bas', 'din', 'mai', 'tara', 'rat', 'jun', 'ki', 'le', 'k', 'ke', 'ni', 'ra', 'ko']);
// Spellings English hardly uses.
const NE_PATTERN = /chh|aa|bh|dh|kh|jh|ph(?=[aeiou])|(?:^|[^aeiou])(?:chu|cha|nu|eko|era|dai|lai)$/;

// A word with a Nepali ending on a Nepali word ("nepalko", "timisanga").
function nepaliStem(w) {
  for (const [end] of [...SUFFIXES, ...SHORT_SUFFIXES]) {
    if (w.length > end.length + 1 && w.endsWith(end) && NE_WORDS.has(w.slice(0, -end.length))) return true;
  }
  return false;
}

function wordsOf(text) {
  return String(text || '').toLowerCase().replace(/[’']/g, '').match(/[a-z]+/g) || [];
}

// How Nepali or English a Latin line looks: { ne, en, words }.
export function romanScore(text) {
  const words = wordsOf(text);
  let ne = 0, en = 0;
  for (const w of words) {
    const isNe = NE_WORDS.has(w) || (!EN_WORDS.has(w) && nepaliStem(w)), isEn = EN_WORDS.has(w);
    if (isNe && !isEn) ne += NE_AMBIGUOUS.has(w) ? 0.5 : 1;
    else if (isEn && !isNe) en += 1;
    else if (!isNe && !isEn && NE_PATTERN.test(w)) ne += 0.75;
  }
  return { ne, en, words: words.length };
}

// Is this Latin line romanized Nepali? Kept simple on purpose: the user
// can always set Lyrics language to Nepali or English instead of Auto.
export function looksRomanNepali(text, { leaning = false } = {}) {
  const { ne, en, words } = romanScore(text);
  if (!words) return false;
  // The song says it is Nepali: Nepali unless the line is plainly English.
  if (leaning) return !(en >= Math.max(1, 0.34 * words) && en > ne);
  return ne >= Math.max(1.5, 0.3 * words) && ne > en * 1.5;
}

// The song's own words (its style, prompt, title, topic) say Nepali.
const NE_SONG = /\b(?:nepal|nepali|nepalese|dohori|lok\s*geet|lok\s*git|adhunik|deuda|selo|tamang\s*selo|newari|nepali\s*folk)\b|नेपाल|नेपाली|दोहोरी|लोकगीत/i;
export function songSaysNepali(spec) {
  if (!spec) return false;
  return [spec.style, spec.prompt, spec.title, spec.topic, spec.genreText].some((t) => typeof t === 'string' && NE_SONG.test(t));
}

// Hindi in Devanagari: words Hindi uses and Nepali doesn't. Such lines are
// still sung with the Nepali voice (the closest one), with a note.
const HI_WORDS = new Set(['है', 'हैं', 'मैं', 'मुझे', 'मुझको', 'तुझे', 'तुम्हें', 'तुम्हारा', 'नहीं', 'क्या', 'और', 'का', 'की', 'के', 'मेरा', 'मेरी', 'तेरा', 'तेरी', 'तेरे', 'हूँ', 'हूं', 'था', 'थी', 'थे', 'रहा', 'रही', 'गया', 'करता', 'करती', 'सकता', 'यह', 'वह', 'ये', 'वो', 'में', 'से', 'पर', 'भी', 'कुछ', 'बिना', 'हम', 'तुम', 'आप']);
const NE_DEV_WORDS = new Set(['छ', 'छु', 'छौ', 'छन्', 'छैन', 'हो', 'होइन', 'म', 'मेरो', 'तिमी', 'तिम्रो', 'हामी', 'हाम्रो', 'लाई', 'मलाई', 'तिमीलाई', 'पनि', 'यो', 'त्यो', 'भयो', 'गर्छु', 'माया', 'को', 'मा', 'नै', 'सँग', 'सँगै']);
export function looksHindi(text) {
  const words = String(text || '').replace(/[।॥,.!?;:"“”'‘’()\-–—]/g, ' ').split(/\s+/).filter(Boolean);
  let hi = 0, ne = 0;
  for (const w of words) {
    if (HI_WORDS.has(w)) hi++;
    if (NE_DEV_WORDS.has(w) || /(?:छ|छु|छौ|छन्|लाई|को|मा)$/.test(w) && !HI_WORDS.has(w)) ne++;
  }
  return hi >= 2 && hi > ne;
}

export const LYRICS_LANGS = [['auto', 'Auto'], ['en', 'English'], ['ne', 'Nepali']];
export const normLang = (v) => (v === 'en' || v === 'ne' ? v : 'auto');

// The voice a lyric line is sung with: 'en' (the English voice), 'ne' (the
// Nepali voice) or null (no voice can say it: the built-in synth sings it).
// mode: 'auto' | 'en' | 'ne'; songNepali: the song says it is Nepali.
export function lineLanguage(text, { mode = 'auto', songNepali = false } = {}) {
  const { dev, latin, other } = scriptCounts(text);
  if (!dev && !latin) return null;
  if (other > dev + latin) return null;
  mode = normLang(mode);
  if (dev) return mode === 'en' ? null : 'ne';
  if (other) return null;
  if (mode === 'en') return 'en';
  if (mode === 'ne') return 'ne';
  return looksRomanNepali(text, { leaning: songNepali }) ? 'ne' : 'en';
}

// What the Nepali voice is asked to say for a line: romanized words in
// Devanagari (in a line that is mostly Devanagari, English words are left
// as they are: the voice reads them close to English), dandas as full
// stops, numbers left out (they have no notes of their own).
export function nepaliSpeech(text) {
  let s = String(text || '');
  const words = s.split(/\s+/);
  const latin = words.filter((w) => /[A-Za-z]/.test(w)).length;
  const dev = words.filter((w) => hasDevanagari(w)).length;
  if (latin && latin > dev) s = toDevanagari(s);
  return s
    .replace(/[0-9\u0966-\u096F]+([.,:][0-9\u0966-\u096F]+)*/g, ' ')
    .replace(/[।॥]+/g, '.')
    .replace(/\u0970/g, '.')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/^[\s.,!?]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}
