// Fast page building. Every challenge with the same configuration has the same bytes
// apart from the values marked by slot() in puzzle.js, each written at a fixed width.
// So a document is built once with its values marked and split into fixed parts and
// value slots. Another challenge's document is then the fixed parts with its values
// written in: as text, one copy of the fixed bytes, or compressed, through a brotli
// recipe (brotli.js) that was compiled once for the template.
import { deriveParams, markSlots } from './puzzle.js';
import { compileRecipe, realize } from './brotli.js';

const MARK = /\x01([^\x02]*)\x02/g;
function split(marked) {
  const parts = [], values = [];
  let at = 0;
  for (const m of marked.matchAll(MARK)) { parts.push(marked.slice(at, m.index)); values.push(m[1]); at = m.index + m[0].length; }
  parts.push(marked.slice(at));
  return { parts, values };
}

// render(p) builds the document; values(p) lists the values slot() marks in it, in
// order. Two sample challenges check that the fixed parts really are fixed, that
// every value has a fixed width, and that values() agrees with the document.
export function compileTemplate(render, values, config = {}) {
  let first = null;
  const likely = new Array(256).fill(0);
  for (const nonce of ['template-aaa', 'template-bbb']) {
    const p = deriveParams('template-sample', nonce, config), got = split(markSlots(() => render(p)));
    const want = values(p);
    const bad = got.values.findIndex((v, i) => typeof want[i] === 'number' ? Number(v) !== want[i] : v !== want[i]);
    if (got.values.length !== want.length || bad >= 0) throw new Error(`the value list disagrees with the document at value ${bad}: ${got.values[bad]} vs ${want[bad]}`);
    if (first) {
      const i = got.parts.findIndex((part, k) => part !== first.parts[k] || (k < got.values.length && got.values[k].length !== first.values[k].length));
      if (i >= 0) throw new Error(`the document's layout differs between challenges after value ${i - 1}`);
    }
    for (const v of got.values) for (let k = 0; k < v.length; k++) likely[v.charCodeAt(k)] += 0.5;
    first ??= got;
  }
  const parts = first.parts.map(part => Buffer.from(part)), widths = Uint8Array.from(first.values, v => v.length);
  // The whole document as bytes, with a mask of the value bytes, for the recipe.
  const bytes = Buffer.from(first.parts.map((part, i) => part + (first.values[i] ?? '')).join(''));
  if (bytes.length !== Buffer.byteLength(first.parts.join('')) + widths.reduce((a, b) => a + b, 0)) throw new Error('values must be ASCII');
  const variable = new Uint8Array(bytes.length);
  let at = 0;
  parts.forEach((part, i) => { at += part.length; if (i < widths.length) { variable.fill(1, at, at + widths[i]); at += widths[i]; } });
  return { parts, widths, slotBytes: widths.reduce((a, b) => a + b, 0), fixedBytes: parts.reduce((sum, b) => sum + b.length, 0), recipe: compileRecipe(bytes, variable, likely) };
}

// Writes values straight into the bytes the recipe fills in, each zero-padded to its
// slot's width, so no list of values is built. Use: emit values with push(), then
// compressed().
export function valueWriter(template) {
  const { widths } = template, out = new Uint8Array(template.slotBytes);
  let i = 0, pos = 0;
  return {
    push(v) {
      const w = widths[i++];
      if (typeof v === 'number') {
        let x = v;
        for (let k = w - 1; k >= 0; k--) { const q = (x / 10) | 0; out[pos + k] = 48 + x - q * 10; x = q; }
        if (x !== 0 || v < 0 || v !== (v | 0)) throw new Error(`${v} does not fit ${w} digits`);
      } else {
        if (v.length !== w) throw new Error(`${v} is not ${w} characters long`);
        for (let k = 0; k < w; k++) out[pos + k] = v.charCodeAt(k);
      }
      pos += w;
    },
    compressed() {
      if (i !== widths.length) throw new Error(`expected ${widths.length} values, got ${i}`);
      return realize(template.recipe, out);
    },
  };
}

// The value bytes in order, each value zero-padded to its slot's width. Values are
// non-negative integers or ASCII strings (nonces).
function valueBytes(template, values) {
  const { widths } = template;
  if (values.length !== widths.length) throw new Error(`expected ${widths.length} values, got ${values.length}`);
  const out = new Uint8Array(template.slotBytes);
  let pos = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i], w = widths[i];
    if (typeof v === 'number') {
      let x = v;
      for (let k = w - 1; k >= 0; k--) { out[pos + k] = 48 + x % 10; x = Math.floor(x / 10); }
      if (x || v < 0 || !Number.isInteger(v)) throw new Error(`${v} does not fit ${w} digits`);
    } else {
      if (v.length !== w) throw new Error(`${v} is not ${w} characters long`);
      for (let k = 0; k < w; k++) out[pos + k] = v.charCodeAt(k);
    }
    pos += w;
  }
  return out;
}

// The document as brotli-compressed bytes.
export const fillCompressed = (template, values) => realize(template.recipe, valueBytes(template, values));

// The document as text, for clients that do not accept brotli.
export function fillTemplate(template, values) {
  const { parts, widths } = template;
  if (!parts) throw new Error('a prebuilt template has no text; only fillCompressed works');
  const fill = valueBytes(template, values);
  const out = Buffer.allocUnsafe(template.fixedBytes + template.slotBytes);
  let pos = 0, from = 0;
  for (let i = 0; i < widths.length; i++) { pos += parts[i].copy(out, pos); out.set(fill.subarray(from, from + widths[i]), pos); pos += widths[i]; from += widths[i]; }
  parts[parts.length - 1].copy(out, pos);
  return out;
}

// A compiled template as bytes, for shipping prebuilt (tools/build-templates.mjs). Only
// what fillCompressed needs is kept; a loaded template cannot produce text.
//   u32 header length, JSON header, padding to 4 bytes, then the recipe's bit values
//   (u32), literal codes (u32 x 256), bit lengths (u8), literal lengths (u8 x 256), and
//   value widths (u8).
export function serializeTemplate(template) {
  const r = template.recipe;
  const header = Buffer.from(JSON.stringify({ length: r.length, slots: r.slots, maxBytes: r.maxBytes, ops: r.values.length, values: template.widths.length, slotBytes: template.slotBytes }));
  const pad = (4 - (4 + header.length) % 4) % 4, size = Buffer.alloc(4);
  size.writeUInt32LE(header.length + pad);
  const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  return Buffer.concat([size, header, Buffer.alloc(pad, 32), bytes(r.values), bytes(r.literalCodes), bytes(r.lengths), bytes(r.literalLengths), bytes(template.widths)]);
}
// Views into the bytes; nothing is copied.
export function loadTemplate(data) {
  const buf = data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const headerBytes = new DataView(buf).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerBytes)));
  let at = 4 + headerBytes;
  const take = (Type, n) => { const a = new Type(buf, at, n); at += n * Type.BYTES_PER_ELEMENT; return a; };
  const values = take(Uint32Array, h.ops), literalCodes = take(Uint32Array, 256), lengths = take(Uint8Array, h.ops), literalLengths = take(Uint8Array, 256), widths = take(Uint8Array, h.values);
  return { parts: null, widths, slotBytes: h.slotBytes, recipe: { length: h.length, slots: h.slots, maxBytes: h.maxBytes, values, literalCodes, lengths, literalLengths } };
}
