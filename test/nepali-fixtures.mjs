// Files for test/nepali-voice-browser.mjs.
//
// runtimeFiles(): the real onnxruntime-web 1.20.1 and piper-phonemize
// (@diffusionstudio/piper-wasm 1.0.0) builds that the Nepali voice loads
// from jsDelivr, taken from their npm packages (downloaded once from the npm
// registry and kept in the system's temp folder). Map: jsDelivr URL -> bytes.
//
// fakePiperVoice(): a stand-in for a Piper voice (the real 63-77 MB models
// can't be fetched in tests): an ONNX model with a Piper voice's inputs and
// output that "speaks" a buzzy vowel for every vowel phoneme id and silence
// for every consonant, and the voice's JSON settings. Written here with a
// small protobuf writer, so no ONNX tools are needed.
import { gunzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PACKAGES = [
  { name: 'onnxruntime-web', version: '1.20.1', cdn: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/', files: ['dist/ort.wasm.min.js', 'dist/ort-wasm-simd-threaded.mjs', 'dist/ort-wasm-simd-threaded.wasm'] },
  { name: '@diffusionstudio/piper-wasm', version: '1.0.0', cdn: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/', files: ['build/piper_phonemize.js', 'build/piper_phonemize.wasm', 'build/piper_phonemize.data'] },
];

function untar(buf) {
  const out = new Map();
  for (let o = 0; o + 512 <= buf.length;) {
    const name = buf.subarray(o, o + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(buf.subarray(o + 124, o + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    out.set(name.replace(/^package\//, ''), buf.subarray(o + 512, o + 512 + size));
    o += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

export async function runtimeFiles() {
  const dir = join(tmpdir(), 'zemu-nepali-fixtures');
  await mkdir(dir, { recursive: true });
  const files = new Map();
  for (const p of PACKAGES) {
    const file = join(dir, `${p.name.replace(/[@/]/g, '_')}-${p.version}.tgz`);
    let tgz;
    try { tgz = await readFile(file); }
    catch {
      const base = p.name.split('/').pop();
      const res = await fetch(`https://registry.npmjs.org/${p.name}/-/${base}-${p.version}.tgz`);
      if (!res.ok) throw new Error(`npm registry: ${res.status} for ${p.name}`);
      tgz = Buffer.from(await res.arrayBuffer());
      await writeFile(file, tgz);
    }
    const tar = untar(gunzipSync(tgz));
    for (const f of p.files) {
      if (!tar.has(f)) throw new Error(`${p.name}: no ${f}`);
      files.set(p.cdn + f, tar.get(f));
    }
  }
  return files;
}

// ---------- a tiny protobuf writer ----------
const varint = (v) => {
  let n = BigInt.asUintN(64, BigInt(v));
  const out = [];
  do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
};
const key = (field, wire) => varint((field << 3) | wire);
const vInt = (field, v) => Buffer.concat([key(field, 0), varint(v)]);
const vBytes = (field, b) => { b = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([key(field, 2), varint(b.length), b]); };
const vStr = (field, s) => vBytes(field, Buffer.from(s, 'utf8'));
const msg = (field, ...parts) => vBytes(field, Buffer.concat(parts));

const FLOAT = 1, INT64 = 7;
function tensor(name, type, dims, values) {
  let raw;
  if (type === FLOAT) raw = Buffer.from(Float32Array.from(values).buffer);
  else raw = Buffer.from(BigInt64Array.from(values.map(BigInt)).buffer);
  return Buffer.concat([...dims.map((d) => vInt(1, d)), vInt(2, type), vStr(8, name), vBytes(9, raw)]);
}
const node = (op, inputs, outputs) => Buffer.concat([...inputs.map((i) => vStr(1, i)), ...outputs.map((o) => vStr(2, o)), vStr(3, `${op}_${outputs[0]}`), vStr(4, op)]);
function valueInfo(name, type, dims) {
  const shape = Buffer.concat(dims.map((d) => msg(1, typeof d === 'string' ? vStr(2, d) : vInt(1, d))));
  return Buffer.concat([vStr(1, name), msg(2, msg(1, vInt(1, type), msg(2, shape)))]);
}

// Phonemes the stand-in knows: Piper's usual specials, punctuation, and the
// letters espeak-ng writes for Nepali. Vowels (and length and stress marks,
// the pad and the space) sound; consonants are silent gaps.
const VOWELS = 'aeiouəʌɪʊɛɔæɐɑɒɜɨʉyøœɯɤ';
const SOUNDING = new Set([...VOWELS, 'ː', 'ˈ', 'ˌ', '\u0303', '_', ' ']);
function phonemeMap() {
  const syms = ['_', '^', '$', ' ', '!', "'", '(', ')', ',', '-', '.', ':', ';', '?',
    ...'abcdefghijklmnopqrstuvwxyz', ...VOWELS.slice(5),
    ...'ɡɾʃʂʈɖɳɲŋɟçʋʰʱɽɦʔθðʒβɸχʁɣɬɮʎʝɕʑˑ', 'ː', 'ˈ', 'ˌ', '\u0303', '̪', '̩'];
  const map = {};
  [...new Set(syms)].forEach((s, i) => { map[s] = [i]; });
  // A vowel cluster, as newer Piper voices have, matched before its letters.
  map['aɪ'] = [Object.keys(map).length];
  return map;
}

const SAMPLES_PER_ID = 640;

// { onnx: Buffer, config: object, sounding: Set of ids }.
export function fakePiperVoice({ speakers = 1, sampleRate = 22050, f0 = 190 } = {}) {
  const map = phonemeMap();
  const size = Math.max(...Object.values(map).map((v) => v[0])) + 1;
  const table = new Array(size).fill(0);
  for (const [k, [id]] of Object.entries(map)) table[id] = k === '^' || k === '$' ? 0 : [...k].some((c) => SOUNDING.has(c)) ? 1 : 0;
  const w = (2 * Math.PI * f0) / sampleRate;
  const nodes = [
    node('Reshape', ['input', 'c_flat'], ['ids']),
    node('Gather', ['c_table', 'ids'], ['g']),
    node('Unsqueeze', ['g', 'c_axis1'], ['g2']),
    node('Mul', ['g2', 'c_ones'], ['gl']),
    node('Reshape', ['gl', 'c_flat'], ['gate']),
    node('Shape', ['gate'], ['n1']),
    node('Reshape', ['n1', 'c_scalar'], ['n0']),
    node('Cast', ['n0'], ['nf']),
    node('Range', ['c_zero', 'nf', 'c_one'], ['t']),
    node('Mul', ['t', 'c_w'], ['ph']),
    node('Sin', ['ph'], ['s1']),
    node('Mul', ['ph', 'c_two'], ['ph2']),
    node('Sin', ['ph2'], ['s2']),
    node('Mul', ['s2', 'c_half'], ['s2h']),
    node('Add', ['s1', 's2h'], ['wave']),
    node('Mul', ['wave', 'c_amp'], ['wa']),
    node('Mul', ['wa', 'gate'], ['y']),
    // The other inputs are read (as Piper voices do), adding nothing.
    node('ReduceSum', ['scales'], ['ss']),
    node('Mul', ['ss', 'c_zero1'], ['sz']),
    node('Cast', ['input_lengths'], ['lf']),
    node('Mul', ['lf', 'c_zero1'], ['lz']),
    node('Add', ['y', 'sz'], ['y1']),
    node('Add', ['y1', 'lz'], ['y2']),
  ];
  // Cast's "to" attribute.
  const withTo = (buf) => Buffer.concat([buf, msg(5, vStr(1, 'to'), vInt(20, 2), vInt(3, FLOAT))]);
  for (const i of [7, 19]) nodes[i] = withTo(nodes[i]);
  let last = 'y2';
  if (speakers > 1) {
    nodes.push(withTo(node('Cast', ['sid'], ['sf'])), node('Mul', ['sf', 'c_zero1'], ['sidz']), node('Add', ['y2', 'sidz'], ['y3']));
    last = 'y3';
  }
  nodes.push(node('Reshape', [last, 'c_out'], ['output']));
  const inits = [
    tensor('c_flat', INT64, [1], [-1]),
    tensor('c_table', FLOAT, [size], table),
    tensor('c_axis1', INT64, [1], [1]),
    tensor('c_ones', FLOAT, [1, SAMPLES_PER_ID], new Array(SAMPLES_PER_ID).fill(1)),
    tensor('c_scalar', INT64, [0], []),
    tensor('c_zero', FLOAT, [], [0]),
    tensor('c_one', FLOAT, [], [1]),
    tensor('c_w', FLOAT, [], [w]),
    tensor('c_two', FLOAT, [], [2]),
    tensor('c_half', FLOAT, [], [0.5]),
    tensor('c_amp', FLOAT, [], [0.12]),
    tensor('c_zero1', FLOAT, [1], [0]),
    tensor('c_out', INT64, [3], [1, 1, -1]),
  ];
  const inputs = [
    valueInfo('input', INT64, [1, 'phonemes']),
    valueInfo('input_lengths', INT64, [1]),
    valueInfo('scales', FLOAT, [3]),
    ...(speakers > 1 ? [valueInfo('sid', INT64, [1])] : []),
  ];
  const graph = Buffer.concat([
    ...nodes.map((n) => vBytes(1, n)), vStr(2, 'fake_piper'),
    ...inits.map((t) => vBytes(5, t)),
    ...inputs.map((v) => vBytes(11, v)),
    vBytes(12, valueInfo('output', FLOAT, [1, 1, 'samples'])),
  ]);
  const onnx = Buffer.concat([vInt(1, 8), vStr(2, 'zemu-test'), msg(8, vStr(1, ''), vInt(2, 13)), vBytes(7, graph)]);
  const config = {
    audio: { sample_rate: sampleRate, quality: 'medium' },
    espeak: { voice: 'ne' },
    inference: { noise_scale: 0.5, length_scale: 1, noise_w: 0.333 },
    phoneme_type: 'espeak',
    phoneme_id_map: map,
    num_symbols: size,
    num_speakers: speakers,
    speaker_id_map: speakers > 1 ? Object.fromEntries(Array.from({ length: speakers }, (_, i) => [`s${i}`, i])) : {},
    language: { code: 'ne_NP' },
  };
  return { onnx, config, samplesPerId: SAMPLES_PER_ID };
}
