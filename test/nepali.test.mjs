// Nepali lyrics: the romanized-Nepali transliterator, telling Nepali lines
// from English ones, and Devanagari syllables lining up with the notes the
// composer gives them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toDevanagari, toRoman, lineLanguage, looksRomanNepali, songSaysNepali, looksHindi, nepaliSpeech, hasDevanagari, normLang,
} from '../js/core/nepali.js';
import { syllables, lineSyllables, leadSyllables } from '../js/core/lyrics.js';
import { compose } from '../js/core/composer.js';
import { leadLines, leadTrack } from '../js/audio/clear-voice.js';

// Real words and lines with their usual spelling.
const WORDS = [
  ['mero desh', 'मेरो देश'],
  ['himal', 'हिमाल'],
  ['ma timilai maya garchhu', 'म तिमीलाई माया गर्छु'],
  ['ma timilai maya garchu', 'म तिमीलाई माया गर्छु'],
  ['nepal mero ghar', 'नेपाल मेरो घर'],
  ['hamro gaun ramro', 'हाम्रो गाउँ राम्रो'],
  ['aankha bhari aansu', 'आँखा भरी आँसु'],
  ['timi bina jindagi', 'तिमी बिना जिन्दगी'],
  ['chhito aau', 'छिटो आऊ'],
  ['mitho geet gaau', 'मीठो गीत गाऊ'],
  ['sagarmatha', 'सगरमाथा'],
  ['pokhara', 'पोखरा'],
  ['kathmandu', 'काठमाडौं'],
  ['phewa taal', 'फेवा ताल'],
  ['dherai maya', 'धेरै माया'],
  ['dukha sukha', 'दुःख सुख'],
  ['khushi bhayo', 'खुसी भयो'],
  ['sabailai namaste', 'सबैलाई नमस्ते'],
  ['kshitij', 'क्षितिज'],
  ['priya', 'प्रिया'],
  ['prem garchhu', 'प्रेम गर्छु'],
  ['nepalko', 'नेपालको'],
  ['gharma', 'घरमा'],
  ['aakashma', 'आकाशमा'],
  ['hamilai', 'हामीलाई'],
  ['geetharu', 'गीतहरू'],
  ['timro yaad', 'तिम्रो याद'],
  ['aaunchha', 'आउँछ'],
  ['garchan', 'गर्छन्'],
  ['huncha', 'हुन्छ'],
  ['jaanchhu', 'जान्छु'],
  ['sangeet', 'संगीत'],
  ['gyan', 'ज्ञान'],
  ['chiya', 'चिया'],
  ['phool', 'फूल'],
  ['sapana', 'सपना'],
  ['basanta', 'बसन्त'],
  ['laligurans', 'लालीगुराँस'],
  ['baTo', 'बाटो'],
  ['MERO DESH', 'मेरो देश'],
  ['Timi Mero', 'तिमी मेरो'],
];

test('romanized Nepali to Devanagari: real words and lines', () => {
  assert.ok(WORDS.length >= 30);
  for (const [roman, dev] of WORDS) assert.equal(toDevanagari(roman), dev, roman);
});

test('the spelling rules for words not in the dictionary', () => {
  // Long vowels: aa, ee or ii, oo or uu.
  assert.equal(toDevanagari('kaalo'), 'कालो');
  assert.equal(toDevanagari('meet'), 'मीत');
  assert.equal(toDevanagari('doodh'), 'दूध');
  // Aspirates and chh.
  assert.equal(toDevanagari('khola'), 'खोला');
  assert.equal(toDevanagari('ghumna'), 'घुम्ना');
  assert.equal(toDevanagari('chhoro'), 'छोरो');
  assert.equal(toDevanagari('jhari'), 'झरी');
  assert.equal(toDevanagari('thaha'), 'थहा');
  // Two consonants join with a halanta; a final consonant has none.
  assert.equal(toDevanagari('bistarai'), 'बिस्तरै');
  assert.equal(toDevanagari('shrimati'), 'श्रिमती');
  // n before k or g is an anusvara; -aun at the end a chandrabindu.
  assert.equal(toDevanagari('rangin'), 'रंगिन');
  assert.equal(toDevanagari('garaun'), 'गराउँ');
  // Marks typed on purpose: M anusvara, ~ chandrabindu, H visarga.
  assert.equal(toDevanagari('haa~so'), 'हाँसो');
  assert.equal(toDevanagari('saMsar'), 'संसर');
  assert.equal(toDevanagari('duHkha'), 'दुःखा');
  // Devanagari, numbers and punctuation pass through.
  assert.equal(toDevanagari('मेरो desh, 2025!'), 'मेरो देश, 2025!');
  assert.equal(toDevanagari(''), '');
});

test('honest about ambiguous romanization', () => {
  // A single "a" is short (अ) inside a word: "nayan" is नयन, but a word
  // spoken with आ and written with one "a" comes out short unless it is in
  // the dictionary. Writing "aa" fixes it.
  assert.equal(toDevanagari('kalam'), 'कलम');
  assert.equal(toDevanagari('jahaj'), 'जहज'); // जहाज: write "jahaaj"
  assert.equal(toDevanagari('jahaaj'), 'जहाज');
  // t is त (dental); the retroflex ट needs a capital T ("baTo" above).
  assert.equal(toDevanagari('pata'), 'पता');
  // A final a after a cluster can be either: बच्चा (long) here, बसन्त only
  // from the dictionary.
  assert.equal(toDevanagari('bachcha'), 'बच्चा');
});

test('Devanagari back to a plain romanization', () => {
  assert.equal(toRoman('मेरो देश'), 'mero desh');
  assert.equal(toRoman('हिमाल'), 'himaal');
  assert.equal(toRoman('नेपाल।'), 'nepaal.');
  assert.equal(toRoman('ज्ञान'), 'gyaan');
  assert.equal(toRoman('म'), 'ma');
  // Round trip through the transliterator for dictionary words.
  for (const w of ['mero desh', 'timro yaad', 'sapana']) assert.equal(toDevanagari(toRoman(toDevanagari(w))).replace(/ा$/, ''), toDevanagari(w).replace(/ा$/, ''));
});

test('which voice sings a line', () => {
  // Devanagari: Nepali, unless the user chose English (then the synth).
  assert.equal(lineLanguage('मेरो देश'), 'ne');
  assert.equal(lineLanguage('मेरो देश', { mode: 'en' }), null);
  assert.equal(lineLanguage('I love you मेरो माया'), 'ne', 'mixed scripts go to the Nepali voice');
  // Romanized Nepali in Auto.
  assert.equal(lineLanguage('ma timilai maya garchhu'), 'ne');
  assert.equal(lineLanguage('timro yaad aaunchha'), 'ne');
  assert.equal(lineLanguage('mero desh nepal'), 'ne');
  // English stays English.
  assert.equal(lineLanguage('Walking down the open road'), 'en');
  assert.equal(lineLanguage('I love you baby'), 'en');
  assert.equal(lineLanguage('Hold on to the light'), 'en');
  assert.equal(lineLanguage('Ma, I miss you'), 'en', 'one ambiguous word is not enough');
  // The user overrides.
  assert.equal(lineLanguage('Walking down the open road', { mode: 'ne' }), 'ne');
  assert.equal(lineLanguage('ma timilai maya garchhu', { mode: 'en' }), 'en');
  // A song that says Nepali: Latin lines are Nepali unless plainly English.
  assert.equal(lineLanguage('sathi sanga hidne', { songNepali: true }), 'ne');
  assert.equal(lineLanguage('I love you so much tonight', { songNepali: true }), 'en');
  // Other scripts and no letters.
  assert.equal(lineLanguage('Привет мир'), null);
  assert.equal(lineLanguage('123 !!'), null);
  assert.equal(lineLanguage(''), null);
  assert.equal(normLang('xx'), 'auto');
});

test('romanized Nepali detector', () => {
  for (const t of ['ma timilai maya garchhu', 'timi bina ke jindagi', 'hamro nepal ramro nepal', 'aaja ko raat sapana ma', 'mero mann timro lagi']) assert.ok(looksRomanNepali(t), t);
  for (const t of ['Walking down the open road', 'Singing every word I know', 'Take me home tonight', 'Hey ma, look at me now', 'Dance with me under the moon']) assert.ok(!looksRomanNepali(t), t);
});

test('a song that says it is Nepali', () => {
  assert.ok(songSaysNepali({ style: 'Nepali folk song about the hills' }));
  assert.ok(songSaysNepali({ style: 'lok dohori, madal and sarangi' }));
  assert.ok(songSaysNepali({ title: 'मेरो नेपाल' }));
  assert.ok(!songSaysNepali({ style: 'upbeat pop about summer' }));
  assert.ok(!songSaysNepali({ style: 'Nepalese' }) === false);
  assert.ok(!songSaysNepali(null));
});

test('Hindi in Devanagari is noticed (it is still sung with the Nepali voice)', () => {
  assert.ok(looksHindi('मेरा दिल तेरा है'));
  assert.ok(looksHindi('तेरे बिना कुछ नहीं है'));
  assert.ok(!looksHindi('म तिमीलाई माया गर्छु'));
  assert.ok(!looksHindi('मेरो देश नेपाल'));
});

test('what the Nepali voice is asked to say', () => {
  assert.equal(nepaliSpeech('ma timilai maya garchhu'), 'म तिमीलाई माया गर्छु');
  assert.equal(nepaliSpeech('मेरो देश ।'), 'मेरो देश.');
  assert.equal(nepaliSpeech('जय नेपाल ॥ जय'), 'जय नेपाल. जय');
  assert.equal(nepaliSpeech('२०८१ साल'), 'साल', 'numbers have no notes, so they are not said');
  assert.equal(nepaliSpeech('मेरो love'), 'मेरो love', 'English words in a Devanagari line are left to the voice');
  assert.ok(hasDevanagari('abc म'));
});

test('Devanagari syllables: dandas, digits and nukta signs get no note of their own', () => {
  assert.deepEqual(syllables('मेरो'), ['मे', 'रो']);
  assert.deepEqual(syllables('देश।'), ['दे', 'श']);
  assert.deepEqual(syllables('॥'), []);
  assert.deepEqual(syllables('२०८१'), []);
  assert.deepEqual(syllables('ज़िन्दगी'), ['ज़ि', 'न्', 'द', 'गी']);
  assert.deepEqual(syllables('गर्छु'), ['ग', 'र्', 'छु']);
  assert.deepEqual(syllables('आँखा'), ['आँ', 'खा']);
  assert.equal(lineSyllables('म तिमीलाई माया गर्छु ।').length, 10);
  // English is unchanged.
  assert.deepEqual(syllables('walking'), ['wal', 'king']);
});

test('the notes of a Devanagari line line up with its syllables', () => {
  const lyrics = '[Verse]\nम तिमीलाई माया गर्छु ।\nमेरो देश नेपाल ॥\n[Chorus]\nहिमाल पहाड तराई (ओहो)\nma timilai maya garchhu';
  const score = compose({ genre: 'pop', mood: 'happy', seed: 3, bpm: 96, lyrics, voice: 'female' });
  const lines = leadLines(score, 0.05, { mode: 'auto' });
  assert.ok(lines.length >= 4);
  for (const l of lines) {
    const syl = leadSyllables(l.text);
    assert.equal(l.notes.length, syl.length, `"${l.text}": ${l.notes.length} notes for ${syl.length} syllables`);
    assert.deepEqual(l.notes.map((n) => n.syl), syl.map((x) => x.text));
    assert.equal(l.lang, 'ne', l.text);
    // Word numbers count up from 0.
    assert.equal(l.notes[0].word, 0);
  }
  assert.equal(lines.reduce((n, l) => n + l.notes.length, 0), leadTrack(score).notes.length);
  const r = lines.find((l) => /^ma /.test(l.text));
  assert.equal(r.speech, 'म तिमीलाई माया गर्छु');
});

test('songs with Clear words off are made exactly as before', () => {
  // The same seed gives the same score; Devanagari without dandas or nukta
  // signs is split as it always was.
  const a = compose({ genre: 'pop', mood: 'happy', seed: 21, bpm: 100, lyrics: '[Verse]\nमेरा दिल तेरा है\nWalking down the road', voice: 'male' });
  const b = compose({ genre: 'pop', mood: 'happy', seed: 21, bpm: 100, lyrics: '[Verse]\nमेरा दिल तेरा है\nWalking down the road', voice: 'male' });
  assert.deepEqual(a, b);
  assert.deepEqual(leadTrack(a).notes.slice(0, 7).map((n) => n.syl), ['मे', 'रा', 'दि', 'ल', 'ते', 'रा', 'है']);
});
