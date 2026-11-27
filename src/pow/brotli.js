// A minimal brotli encoder (RFC 7932) for documents whose layout never changes, only
// some of their bytes. compileRecipe() compresses a template once: it finds the
// matches, builds the prefix codes, and writes every bit that does not depend on the
// variable bytes. realize() then fills in those bytes, which are always literals, so
// producing a document's compressed form is one pass of bit writing with no search.

// Insert and copy length codes: [first length, extra bits] (RFC 7932 section 5).
const INSERT = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 1], [8, 1], [10, 2], [14, 2], [18, 3], [26, 3], [34, 4], [50, 4],
  [66, 5], [98, 5], [130, 6], [194, 7], [322, 8], [578, 9], [1090, 10], [2114, 12], [6210, 14], [22594, 24]];
const COPY = [[2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 1], [12, 1], [14, 2], [18, 2], [22, 3], [30, 3],
  [38, 4], [54, 4], [70, 5], [102, 5], [134, 6], [198, 7], [326, 8], [582, 9], [1094, 10], [2118, 24]];
const lengthCode = (table, n) => { let c = table.length - 1; while (table[c][0] > n) c--; return c; };
// The insert-and-copy symbol for an insert code and a copy code. Symbols below 128
// reuse the last distance without coding one.
const CELL = [[128, 192, 384], [256, 320, 512], [448, 576, 640]];
function commandSymbol(ic, cc, lastDistance) {
  if (lastDistance && ic < 8 && cc < 16) return (cc < 8 ? 0 : 64) + ((ic & 7) << 3) + (cc & 7);
  return CELL[ic >> 3][cc >> 3] + ((ic & 7) << 3) + (cc & 7);
}
const ALPHABET = { literal: 256, command: 704, distance: 64 }; // distance: NPOSTFIX 0, NDIRECT 0
const CODE_LENGTH_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];
// The fixed code for code-length-code lengths 0..5: [bits, length].
const CODE_LENGTH_CODE = [[0, 2], [7, 4], [3, 3], [2, 2], [1, 2], [15, 4]];

// Huffman code lengths of at most maxLength bits. Small counts are raised until the
// tree fits, which only lengthens the codes of rare symbols.
export function codeLengths(counts, maxLength) {
  const used = counts.map((c, s) => [c, s]).filter(([c]) => c > 0);
  const lengths = new Array(counts.length).fill(0);
  if (used.length < 2) { if (used.length) lengths[used[0][1]] = 1; return lengths; }
  for (let floor = 1; ; floor *= 2) {
    const nodes = used.map(([c, s]) => ({ c: Math.max(c, floor), s })).sort((a, b) => a.c - b.c);
    // Sorted leaves and a queue of merged nodes build the tree in linear time.
    const merged = [];
    let i = 0, j = 0;
    const take = () => (j >= merged.length || (i < nodes.length && nodes[i].c <= merged[j].c)) ? nodes[i++] : merged[j++];
    while (nodes.length - i + merged.length - j > 1) { const a = take(), b = take(); merged.push({ c: a.c + b.c, kids: [a, b] }); }
    let max = 0;
    const walk = (node, depth) => { if (node.kids) node.kids.forEach(k => walk(k, depth + 1)); else { lengths[node.s] = depth; max = Math.max(max, depth); } };
    walk(merged[merged.length - 1], 0);
    if (max <= maxLength) return lengths;
  }
}
// Canonical codes, bit-reversed because brotli sends a code's first bit first.
export function canonicalCodes(lengths) {
  const codes = new Array(lengths.length).fill(0), count = new Array(16).fill(0), next = new Array(16).fill(0);
  for (const l of lengths) if (l) count[l]++;
  for (let l = 1, code = 0; l < 16; l++) { code = (code + count[l - 1]) << 1; next[l] = code; }
  lengths.forEach((l, s) => {
    if (!l) return;
    let c = next[l]++, r = 0;
    for (let k = 0; k < l; k++) { r = (r << 1) | (c & 1); c >>= 1; }
    codes[s] = r;
  });
  return codes;
}

// Bits as [value, length] runs. Neighbouring fixed runs merge into runs of up to 24
// bits; a VARIABLE run stands for the literal code of one variable byte.
const VARIABLE = 255;
class BitProgram {
  constructor() { this.values = []; this.lengths = []; this.bits = 0; }
  write(value, length) {
    if (length === 0) return;
    if (length > 24) { this.write(value & 0xffffff, 24); return this.write(Math.floor(value / 0x1000000), length - 24); }
    this.bits += length;
    const last = this.lengths.length - 1;
    if (last >= 0 && this.lengths[last] !== VARIABLE && this.lengths[last] + length <= 24) {
      this.values[last] |= value << this.lengths[last]; this.lengths[last] += length; return;
    }
    this.values.push(value); this.lengths.push(length);
  }
  variable(index) { this.values.push(index); this.lengths.push(VARIABLE); }
}

function writePrefixCode(out, lengths, alphabet) {
  const used = lengths.map((l, s) => l ? s : -1).filter(s => s >= 0);
  if (used.length <= 1) {
    // A simple prefix code with one symbol, which then takes no bits.
    out.write(1, 2); out.write(0, 2); out.write(used[0] ?? 0, Math.ceil(Math.log2(alphabet)));
    return;
  }
  const last = used[used.length - 1], histogram = new Array(18).fill(0);
  for (let s = 0; s <= last; s++) histogram[lengths[s]]++;
  // A code needs two symbols; an unused second one keeps it complete.
  if (histogram.filter(Boolean).length === 1) histogram[0] = 1;
  const clLengths = codeLengths(histogram, 5), clCodes = canonicalCodes(clLengths);
  let skip = 0;
  while (skip < 3 && clLengths[CODE_LENGTH_ORDER[skip]] === 0) skip++;
  if (skip === 1) skip = 0; // HSKIP 1 would mean a simple code
  out.write(skip, 2);
  let lastOrder = CODE_LENGTH_ORDER.length - 1;
  while (clLengths[CODE_LENGTH_ORDER[lastOrder]] === 0) lastOrder--;
  for (let k = skip; k <= lastOrder; k++) { const [bits, n] = CODE_LENGTH_CODE[clLengths[CODE_LENGTH_ORDER[k]]]; out.write(bits, n); }
  // The decoder stops once the code is complete, so trailing zero lengths are left out.
  for (let s = 0; s <= last; s++) out.write(clCodes[lengths[s]], clLengths[lengths[s]]);
}

// The LZ77 parse of the template. A copy never reads or writes a variable byte, so
// the parse is valid for every filling. The last distance is tried first, since
// reusing it costs almost nothing to code.
function parse(bytes, variable) {
  const n = bytes.length, HASH = 1 << 18, CHAIN = 32;
  const head = new Int32Array(HASH).fill(-1), prev = new Int32Array(n).fill(-1);
  const fixed = i => i + 3 < n && !variable[i] && !variable[i + 1] && !variable[i + 2] && !variable[i + 3];
  const hash = i => Math.imul((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3], 0x9e3779b1) >>> 14;
  const insert = i => { if (fixed(i)) { const h = hash(i); prev[i] = head[h]; head[h] = i; } };
  const extend = (i, d) => { let l = 0; while (i + l < n && !variable[i + l] && !variable[i + l - d] && bytes[i + l] === bytes[i + l - d]) l++; return l; };
  const commands = [];
  let literalStart = 0, i = 0, last = 4;
  while (i < n) {
    let best = 0, bestD = 0;
    if (!variable[i]) {
      if (last <= i) { const l = extend(i, last); if (l >= 2) { best = l; bestD = last; } }
      // A new distance costs about as much as three literals.
      if (fixed(i)) for (let j = head[hash(i)], k = 0; j >= 0 && k < CHAIN; j = prev[j], k++) {
        const l = extend(i, i - j);
        if (l >= 4 && l > best + (bestD === last ? 3 : 0)) { best = l; bestD = i - j; }
      }
    }
    if (best === 0) { insert(i); i++; continue; }
    commands.push({ literalStart, insert: i - literalStart, copy: best, distance: bestD });
    last = bestD;
    for (let k = 0; k < best; k++) insert(i + k);
    i += best; literalStart = i;
  }
  if (literalStart < n) commands.push({ literalStart, insert: n - literalStart, copy: 0, distance: 0 });
  return commands;
}

// variable marks the bytes that differ between documents. likely gives the expected
// count of each byte value in those places, which shapes the literal code; every
// byte value stays codable.
export function compileRecipe(bytes, variable, likely = []) {
  const n = bytes.length;
  if (n === 0 || n > (1 << 24)) throw new Error('template must be 1 byte to 16 MB');
  const commands = parse(bytes, variable);
  const literal = Array.from({ length: 256 }, (_, b) => 1 + (likely[b] ?? 0));
  const command = new Array(ALPHABET.command).fill(0), distance = new Array(ALPHABET.distance).fill(0);
  // The decoder's ring of last distances, newest last.
  const ring = [16, 15, 11, 4];
  for (const c of commands) {
    for (let k = 0; k < c.insert; k++) if (!variable[c.literalStart + k]) literal[bytes[c.literalStart + k]]++;
    c.ic = lengthCode(INSERT, c.insert);
    c.cc = c.copy ? lengthCode(COPY, c.copy) : 0;
    if (!c.copy) { c.symbol = commandSymbol(c.ic, c.cc, true); command[c.symbol]++; continue; }
    const back = [ring[3], ring[2], ring[1], ring[0]].indexOf(c.distance);
    if (back >= 0) c.dcode = back;
    else {
      const x = c.distance + 3, bits = 31 - Math.clz32(x) - 1, prefix = (x >> bits) & 1;
      c.dcode = 16 + 2 * (bits - 1) + prefix; c.dextra = x - ((2 + prefix) << bits); c.dbits = bits;
    }
    // Every distance but "the last one again" is pushed onto the ring.
    if (c.dcode !== 0) { ring.shift(); ring.push(c.distance); }
    c.symbol = commandSymbol(c.ic, c.cc, c.dcode === 0);
    command[c.symbol]++;
    if (c.symbol >= 128) distance[c.dcode]++;
  }
  const lengths = { literal: codeLengths(literal, 15), command: codeLengths(command, 15), distance: codeLengths(distance, 15) };
  const codes = Object.fromEntries(Object.entries(lengths).map(([k, l]) => [k, canonicalCodes(l)]));
  // A code with a single symbol is sent as a simple code, and that symbol takes no bits.
  const sent = Object.fromEntries(Object.entries(lengths).map(([k, l]) => [k, l.filter(Boolean).length < 2 ? l.map(() => 0) : l]));

  const out = new BitProgram();
  out.write(1, 1); out.write(7, 3); // WBITS = 24
  out.write(1, 1); out.write(0, 1); // ISLAST, not empty: the whole document is one meta-block
  const nibbles = Math.max(4, Math.ceil((32 - Math.clz32(n - 1)) / 4));
  out.write(nibbles - 4, 2); out.write(n - 1, nibbles * 4);
  out.write(0, 1); out.write(0, 1); out.write(0, 1); // one block type each for literals, commands, distances
  out.write(0, 2); out.write(0, 4); // NPOSTFIX, NDIRECT
  out.write(0, 2); // literal context mode, unused with one literal code
  out.write(0, 1); out.write(0, 1); // one literal code, one distance code
  writePrefixCode(out, lengths.literal, ALPHABET.literal);
  writePrefixCode(out, lengths.command, ALPHABET.command);
  writePrefixCode(out, lengths.distance, ALPHABET.distance);
  let slots = 0;
  const slotIndex = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (variable[i]) slotIndex[i] = slots++;
  for (const c of commands) {
    out.write(codes.command[c.symbol], sent.command[c.symbol]);
    out.write(c.insert - INSERT[c.ic][0], INSERT[c.ic][1]);
    if (c.copy) out.write(c.copy - COPY[c.cc][0], COPY[c.cc][1]);
    for (let k = 0; k < c.insert; k++) {
      const at = c.literalStart + k;
      if (variable[at]) out.variable(slotIndex[at]);
      else out.write(codes.literal[bytes[at]], sent.literal[bytes[at]]);
    }
    // The last command ends the document after its literals and codes no distance.
    if (c.copy && c.symbol >= 128) {
      out.write(codes.distance[c.dcode], sent.distance[c.dcode]);
      if (c.dcode >= 16) out.write(c.dextra, c.dbits);
    }
  }
  return {
    length: n, slots, values: Uint32Array.from(out.values), lengths: Uint8Array.from(out.lengths),
    literalCodes: Uint32Array.from(codes.literal), literalLengths: Uint8Array.from(sent.literal),
    maxBytes: Math.ceil((out.bits + slots * Math.max(...sent.literal)) / 8) + 1,
  };
}

// The brotli stream of the template with its variable bytes, in order, set to fill.
export function realize(recipe, fill) {
  if (fill.length !== recipe.slots) throw new Error(`expected ${recipe.slots} variable bytes, got ${fill.length}`);
  const out = new Uint8Array(recipe.maxBytes), { values, lengths, literalCodes, literalLengths } = recipe;
  let pos = 0, acc = 0, held = 0;
  for (let i = 0; i < values.length; i++) {
    let v = values[i], l = lengths[i];
    if (l === VARIABLE) { const b = fill[v]; v = literalCodes[b]; l = literalLengths[b]; }
    acc |= v << held; held += l;
    while (held >= 8) { out[pos++] = acc & 255; acc >>>= 8; held -= 8; }
  }
  if (held > 0) out[pos++] = acc & 255;
  return out.subarray(0, pos);
}
