import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const NULL = 0xffffffffffffffffn;
const align = (n, a) => Math.ceil(n / a) * a;
const check = (ok, message) => { if (!ok) throw new Error(message); };
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const nameHash = name => (~crc32(Buffer.from(name, 'utf8'))) >>> 0;
const hex32 = n => n.toString(16).padStart(8, '0');
const headerSize = n => align(5 + Math.ceil(n / 4), 4);
const fromHex = value => {
  check(typeof value === 'string' && /^(?:[0-9a-f]{2})*$/i.test(value), 'Invalid hex bytes');
  return Buffer.from(value, 'hex');
};
function encodeText(text) {
  check(typeof text === 'string' && !text.includes('\0'), 'Text must be a string without NUL');
  check(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text), 'Unpaired UTF-16 surrogate');
  return Buffer.from(text, 'utf8');
}

/** A bounded profile of text CFG tables, not a universal CFG parser. */
export function parseTextCfg(input, sourcePath = 'unknown.cfg.bin') {
  const b = Buffer.from(input);
  check(b.length >= 48 && b.length <= 64 * 1024 * 1024, 'Invalid file size');
  const [recordCount, poolOffset, poolSize, stringCount] = [0, 4, 8, 12].map(o => b.readUInt32LE(o));
  check(poolOffset >= 16 && poolOffset % 16 === 0 && poolOffset + poolSize <= b.length, 'Invalid pool bounds/alignment');
  check(recordCount <= (poolOffset - 16) / 8 && stringCount <= poolSize, 'Invalid header counts');
  const strings = [], byOffset = new Map();
  for (let o = 0; o < poolSize;) {
    const end = b.indexOf(0, poolOffset + o);
    check(end >= poolOffset + o && end < poolOffset + poolSize, 'Missing string terminator');
    const text = decoder.decode(b.subarray(poolOffset + o, end));
    const entry = { index: strings.length, offset: o, text };
    byOffset.set(o, entry.index); strings.push(entry); o = end - poolOffset + 1;
  }
  check(strings.length === stringCount, 'String count mismatch');
  const records = []; let cursor = 16;
  for (let i = 0; i < recordCount; i++) {
    check(cursor + 8 <= poolOffset, 'Truncated record header');
    const count = b[cursor + 4], size = headerSize(count), end = cursor + size + count * 8;
    check(end <= poolOffset, 'Truncated record fields');
    const fields = [];
    for (let j = 0; j < count; j++) {
      const type = (b[cursor + 5 + Math.floor(j / 4)] >>> (2 * (j % 4))) & 3;
      check(type === 0 || type === 1, `Unsupported field type ${type}`);
      const bytes = b.subarray(cursor + size + j * 8, cursor + size + (j + 1) * 8), value = bytes.readBigUInt64LE();
      const field = { index: j, type, rawHex: bytes.toString('hex') };
      if (type === 0) {
        if (value === NULL) field.stringIndex = null;
        else {
          check(value <= BigInt(Number.MAX_SAFE_INTEGER) && byOffset.has(Number(value)), 'String reference is not a pool entry boundary');
          field.stringIndex = byOffset.get(Number(value));
        }
      } else field.value = value.toString();
      fields.push(field);
    }
    records.push({ index: i, offset: cursor, typeHash: hex32(b.readUInt32LE(cursor)), headerHex: b.subarray(cursor, cursor + size).toString('hex'), fields });
    cursor = end;
  }
  check(poolOffset === align(cursor, 16), 'Unexpected record-to-pool gap');
  const poolEnd = poolOffset + poolSize, auxiliaryOffset = align(poolEnd, 16);
  check(auxiliaryOffset + 16 <= b.length - 16, 'Missing auxiliary table');
  const auxiliarySize = b.readUInt32LE(auxiliaryOffset), nameCount = b.readUInt32LE(auxiliaryOffset + 4);
  const namesOffset = b.readUInt32LE(auxiliaryOffset + 8), namesSize = b.readUInt32LE(auxiliaryOffset + 12);
  check(auxiliarySize % 16 === 0 && auxiliaryOffset + auxiliarySize + 16 === b.length, 'Invalid auxiliary bounds');
  check(namesOffset >= 16 + nameCount * 8 && namesOffset + namesSize <= auxiliarySize, 'Invalid auxiliary names bounds');
  const namesBytes = b.subarray(auxiliaryOffset + namesOffset, auxiliaryOffset + namesOffset + namesSize);
  check(!namesBytes.length || namesBytes.at(-1) === 0, 'Unterminated schema names');
  const names = namesBytes.length ? decoder.decode(namesBytes).split('\0').slice(0, -1) : [];
  check(names.length === nameCount, 'Schema name count mismatch');
  const schema = names.map((name, i) => {
    const o = auxiliaryOffset + 16 + i * 8, hash = b.readUInt32LE(o);
    check(hash === nameHash(name), 'Schema name hash mismatch');
    return { name, hash: hex32(hash), unknownWord: b.readUInt32LE(o + 4) };
  });
  const nameMap = new Map(schema.map(s => [s.hash, s.name]));
  for (const r of records) { check(nameMap.has(r.typeHash), 'Record type not present in auxiliary schema'); r.typeName = nameMap.get(r.typeHash); }
  const footer = b.subarray(-16);
  check(footer.subarray(0, 4).equals(Buffer.from([1, 0x74, 0x32, 0x62])), 'Unknown terminal profile');
  const model = { format: 'ninokuni-text-cfg-v1', sourcePath: sourcePath.replaceAll('\\', '/'), sourceSha256: sha256(b),
    header: { recordCount, poolOffset, poolSize, stringCount }, records, strings, schema,
    recordPaddingHex: b.subarray(cursor, poolOffset).toString('hex'), poolPaddingHex: b.subarray(poolEnd, auxiliaryOffset).toString('hex'),
    auxiliaryHex: b.subarray(auxiliaryOffset, -16).toString('hex'), footerHex: footer.toString('hex') };
  validateRecordLinks(model);
  return model;
}

export function validateRecordLinks(model) {
  let links = 0;
  for (const s of model.schema) {
    if (!s.name.endsWith('_INDEX')) continue;
    const info = model.records.filter(r => r.typeName === s.name.replace(/_INDEX$/, '_INFO'));
    for (const r of model.records.filter(r => r.typeName === s.name)) {
      check(r.fields.length === 3 && r.fields.every(f => f.type === 1), 'Unsupported INDEX layout');
      const value = BigInt(r.fields[2].value); check(value < BigInt(info.length), 'Invalid INDEX target');
      const target = info[Number(value)];
      check(target.fields[0].rawHex === r.fields[0].rawHex && target.fields[1].rawHex === r.fields[1].rawHex, 'INDEX key mismatch');
      links++;
    }
  }
  for (const r of model.records.filter(r => r.typeName.endsWith('_INFO_BEGIN'))) {
    check(r.fields.length === 1 && r.fields[0].type === 1, 'Unsupported INFO_BEGIN layout');
    check(BigInt(r.fields[0].value) === BigInt(model.records.filter(x => x.typeName === r.typeName.slice(0, -6)).length), 'INFO count mismatch');
  }
  return links;
}

/** Serializes modeled records and the original physical pool, including unused entries. */
export function serializeTextCfg(model) {
  check(model?.format === 'ninokuni-text-cfg-v1', 'Unknown model format');
  const pieces = [], offsets = [], entries = []; let length = 0;
  for (const [i, s] of model.strings.entries()) {
    check(s.index === i, 'Reordered string entries');
    offsets.push(length); const bytes = Buffer.concat([encodeText(s.text), Buffer.from([0])]); entries.push(bytes); length += bytes.length;
  }
  const resized = length !== model.header.poolSize || model.strings.some((s, i) => s.offset !== offsets[i]);
  for (const [i, r] of model.records.entries()) {
    const h = fromHex(r.headerHex);
    check(r.index === i && h.length === headerSize(r.fields.length) && h[4] === r.fields.length && hex32(h.readUInt32LE()) === r.typeHash, 'Inconsistent record header');
    pieces.push(h);
    for (const [j, f] of r.fields.entries()) {
      const type = (h[5 + Math.floor(j / 4)] >>> (2 * (j % 4))) & 3;
      check(f.index === j && type === f.type && (type === 0 || type === 1), 'Inconsistent field type');
      const bytes = fromHex(f.rawHex); check(bytes.length === 8, 'Invalid field bytes');
      if (type === 0) {
        check(f.stringIndex === null || (Number.isInteger(f.stringIndex) && f.stringIndex >= 0 && f.stringIndex < offsets.length), 'Invalid string index');
        bytes.writeBigUInt64LE(f.stringIndex === null ? NULL : BigInt(offsets[f.stringIndex]));
      } else check(bytes.readBigUInt64LE().toString() === f.value, 'Changed scalar fields are not supported');
      pieces.push(bytes);
    }
  }
  const records = Buffer.concat(pieces), poolOffset = align(16 + records.length, 16);
  const recordPadding = fromHex(model.recordPaddingHex); check(recordPadding.length === poolOffset - 16 - records.length, 'Invalid record padding');
  const pool = Buffer.concat(entries), needed = align(poolOffset + pool.length, 16) - poolOffset - pool.length;
  // Unchanged tables retain every padding byte. Resizing only admits the observed FF fill.
  const oldPad = fromHex(model.poolPaddingHex);
  if (resized) check(oldPad.every(v => v === 0xff), 'Cannot resize with unknown pool padding');
  const poolPadding = resized ? Buffer.alloc(needed, 0xff) : oldPad;
  check(poolPadding.length === needed, 'Invalid pool padding');
  const h = Buffer.alloc(16);
  [model.records.length, poolOffset, pool.length, model.strings.length].forEach((v, i) => h.writeUInt32LE(v, i * 4));
  const out = Buffer.concat([h, records, recordPadding, pool, poolPadding, fromHex(model.auxiliaryHex), fromHex(model.footerHex)]);
  parseTextCfg(out, model.sourcePath); // fail closed on invalid references or opaque table corruption
  return out;
}

export function protectedTokens(text) {
  encodeText(text);
  const tags = [...text.matchAll(/<[^>\0]*>/g)].map(m => m[0]);
  const controls = [...text.matchAll(/[\x01-\x1f\x7f]|\\(?:n|r|t|[0-9A-Za-z]+)|%(?:\d+\$)?[-+0 #]*\d*(?:\.\d+)?[sdifuxX]/g)].map(m => m[0]);
  return { tags, controls };
}
export function validateProtected(original, replacement) {
  const a = protectedTokens(original), b = protectedTokens(replacement), errors = [];
  if (JSON.stringify(a.tags) !== JSON.stringify(b.tags)) errors.push('Tags/placeholders changed, reordered or duplicated');
  if (JSON.stringify(a.controls) !== JSON.stringify(b.controls)) errors.push('Control codes changed, reordered or duplicated');
  const sequence = text => [...text.matchAll(/<[^>\0]*>|[\x01-\x1f\x7f]|\\(?:n|r|t|[0-9A-Za-z]+)|%(?:\d+\$)?[-+0 #]*\d*(?:\.\d+)?[sdifuxX]/g)].map(m => m[0]);
  if (JSON.stringify(sequence(original)) !== JSON.stringify(sequence(replacement))) errors.push('Relative order of tags and controls changed');
  const leftover = text => text.replace(/<[^>\0]*>/g, '');
  if (/[<>]/.test(leftover(replacement)) && !/[<>]/.test(leftover(original))) errors.push('New malformed tag');
  return errors;
}

/** Composite identity uses type hash + leading scalar key fields; never pool position. */
export function exportUnits(model) {
  const units = [], seen = new Set(), refCounts = new Map();
  for (const r of model.records) for (const f of r.fields) if (f.type === 0 && f.stringIndex !== null) refCounts.set(f.stringIndex, (refCounts.get(f.stringIndex) ?? 0) + 1);
  for (const r of model.records) {
    const firstText = r.fields.findIndex(f => f.type === 0);
    if (firstText < 0) continue;
    const keys = r.fields.slice(0, firstText).map(f => f.value);
    const recordId = `${model.sourcePath}#${r.typeHash}:${keys.join(':') || 'singleton'}`;
    for (const f of r.fields) {
      if (f.type !== 0 || f.stringIndex === null) continue;
      const text = model.strings[f.stringIndex].text, id = `${recordId}/field-${f.index}`;
      check(!seen.has(id), 'Ambiguous composite unit identity'); seen.add(id);
      const metadata = /^LAST_UPDATE_/.test(r.typeName);
      units.push({ id, sourceFile: model.sourcePath, sourceSha256: model.sourceSha256,
        sourceField: { recordType: r.typeName, typeHash: r.typeHash, keys, field: f.index },
        original: text, translationPtBr: null, context: { family: model.sourcePath.startsWith('data/event/') ? 'event' : 'rc-text', role: metadata ? 'metadata' : 'unclassified-text', scene: null },
        ...protectedTokens(text), reviewStatus: metadata ? 'not-translatable' : 'unreviewed',
        sharedReference: refCounts.get(f.stringIndex) > 1 });
    }
  }
  return { format: 'ninokuni-localization-units-v1', sourceFile: model.sourcePath, sourceSha256: model.sourceSha256, units };
}

/** Edits are experimental, local-only. All aliases must explicitly agree. */
export function applyTranslations(model, document) {
  check(document.format === 'ninokuni-localization-units-v1' && document.sourceSha256 === model.sourceSha256 && document.sourceFile === model.sourcePath, 'Stale or wrong source document');
  const expected = exportUnits(model), supplied = new Map();
  for (const u of document.units) { check(!supplied.has(u.id), 'Duplicate unit ID'); supplied.set(u.id, u); }
  check(supplied.size === expected.units.length, 'Missing or extra units');
  const result = structuredClone(model), edits = new Map();
  for (const u of expected.units) {
    const edited = supplied.get(u.id); check(edited && edited.original === u.original && JSON.stringify(edited.sourceField) === JSON.stringify(u.sourceField), 'Changed source identity/text');
    const r = result.records.find(r => r.typeHash === u.sourceField.typeHash && r.fields.slice(0, r.fields.findIndex(f => f.type === 0)).map(f => f.value).join(':') === u.sourceField.keys.join(':'));
    const index = r.fields[u.sourceField.field].stringIndex;
    const value = edited.translationPtBr === null ? u.original : edited.translationPtBr;
    check(u.reviewStatus !== 'not-translatable' || value === u.original, 'Metadata translation is forbidden');
    const errors = validateProtected(u.original, value); check(!errors.length, errors.join('; '));
    check(!edits.has(index) || edits.get(index) === value, 'Conflicting shared references; every alias must agree'); edits.set(index, value);
  }
  for (const [index, text] of edits) result.strings[index].text = text;
  return result;
}
