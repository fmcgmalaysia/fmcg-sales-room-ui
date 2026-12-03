import wixData from 'wix-data';
import { createHash, randomUUID } from 'crypto';

const count = 48;
const maxRead = 50;
const options = { suppressAuth: true, consistentRead: true };
const digest = text => createHash('sha256').update(text).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
const checksum = (generation, row) => digest(JSON.stringify([generation, canonical(row)]));
function address(id, generation) {
  const hash = digest(id);
  return { id, field: 'p' + hash.slice(0, 32), blockId: 'img-' + generation.slice(0, 32) + '-' + (parseInt(hash.slice(0, 8), 16) % count) };
}
const validGeneration = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value);
const stages = new Set(['NEW', 'COPYING_ORIGINAL', 'ORIGINAL_STORED', 'COPYING_PREVIEW', 'PREVIEW_STORED', 'VERIFIED']);
function checkedEntry(generation, id, entry) {
  if (entry === undefined) return null;
  if (entry?.row?._id !== id || !stages.has(entry.row.status) || checksum(generation, entry.row) !== entry.digest) {
    throw Error('Invalid image registry entry.');
  }
  return entry;
}

export function createProjectedReader({ data, collection, generation }) {
  if (!validGeneration(generation)) throw Error('Invalid registry generation.');
  async function read(ids) {
    if (!Array.isArray(ids) || ids.length > maxRead || !ids.every(validId)) throw Error('Invalid image IDs.');
    if (!ids.length) return [];
    const keys = [...new Set(ids)].map(id => address(id, generation));
    const blocks = [...new Set(keys.map(key => key.blockId))];
    const result = await data.query(collection).hasSome('_id', blocks)
      .fields('_id', 'generation', ...keys.map(key => key.field)).limit(blocks.length).find(options);
    const returned = new Map();
    for (const row of result.items) {
      if (!blocks.includes(row._id) || row.generation !== generation || returned.has(row._id)) {
        throw Error('Wrong image registry block.');
      }
      returned.set(row._id, row);
    }
    if (returned.size !== blocks.length) throw Error('Missing image registry block.');
    return keys.flatMap(({ id, field, blockId }) => {
      const entry = checkedEntry(generation, id, returned.get(blockId)[field]);
      return entry?.row.status === 'VERIFIED' ? [entry.row] : [];
    });
  }
  return { read, async get(id) { return (await read([id]))[0] || null; } };
}

// Internal store for the unchanged migration worker. The old checkpoint is not a product.
export function createProjectedMigrationStore({ data, patch, collection, generation, newWriteId = randomUUID }) {
  if (!validGeneration(generation)) throw Error('Invalid registry generation.');
  function productAddress(id) {
    if (!validId(id) || id === 'catalogue-picture-migration-v1') throw Error('Invalid product ID.');
    return address(id, generation);
  }
  async function readBlock({ id, blockId, field }) {
    const result = await data.query(collection).hasSome('_id', [blockId])
      .fields('_id', 'generation', 'revision', field).limit(1).find(options);
    const block = result.items[0];
    if (result.items.length !== 1 || block?._id !== blockId || block.generation !== generation ||
        !Number.isSafeInteger(block.revision) || block.revision < 0) throw Error('Invalid image registry block.');
    return { revision: block.revision, entry: checkedEntry(generation, id, block[field]) };
  }
  async function write(key, expected, row) {
    const writeId = newWriteId();
    const next = { row, digest: checksum(generation, row), writeId };
    let current = await readBlock(key);
    for (let attempt = 0; attempt < 8; attempt++) {
      if ((current.entry?.digest || '') !== expected) return { saved: false, current: current.entry?.row };
      const previous = current.revision;
      let failure;
      try {
        const saved = await patch(collection, key.blockId, [
          { fieldPath: key.field, action: 'SET_FIELD', value: next },
          { fieldPath: 'revision', action: 'INCREMENT_FIELD', value: 1 }
        ], { condition: { generation: { $eq: generation }, revision: { $eq: previous } } });
        if (saved?.[key.field]?.writeId === writeId) return { saved: true, current: row };
      } catch (error) {
        failure = error;
      }
      current = await readBlock(key);
      // A matching state from another writer does not confer ownership of an upload claim.
      if (current.entry?.writeId === writeId && current.entry.digest === next.digest) {
        return { saved: true, current: row };
      }
      if (current.revision === previous) throw failure || Error('Image registry write could not be confirmed.');
    }
    throw Error('Image registry block is busy.');
  }
  return {
    async get(id) { return (await readBlock(productAddress(id))).entry?.row; },
    async create(id, sourceId) {
      const key = productAddress(id);
      const result = await write(key, '', { _id: id, title: id, sourceId, status: 'NEW', version: 1 });
      return result.current;
    },
    async move(row, status, fields) {
      const key = productAddress(row?._id);
      if (!Number.isSafeInteger(row.version) || row.version < 1 || !stages.has(status) ||
          (Object.hasOwn(fields, 'sourceId') && fields.sourceId !== row.sourceId) ||
          ['_id', 'version', 'status'].some(name => Object.hasOwn(fields, name))) {
        throw Error('Invalid migration state.');
      }
      const update = { ...row, ...fields, status, version: row.version + 1 };
      const result = await write(key, checksum(generation, row), update);
      return result.saved ? result.current : null;
    }
  };
}

const collection = 'CatalogueImageRegistry';
const generation = '0d0a1d7a0d4a6fa451f6fcd4b215e9cc4f7cc817e0555dec6edb754fa5c84b2f';
const binding = { data: wixData, collection, generation };
export const catalogueImageRegistry = createProjectedReader(binding);
export const catalogueImageMigrationStore = patch => createProjectedMigrationStore({ ...binding, patch });

// The existing admin progress endpoint is infrequent and counts exact persisted rows.
export async function countCatalogueImageRegistrations() {
  const ids = Array.from({ length: count }, (_, index) => 'img-' + generation.slice(0, 32) + '-' + index);
  const batches = [0, 12, 24, 36].map(start => ids.slice(start, start + 12));
  const parts = await Promise.all(batches.map(keys => wixData.query(collection)
    .hasSome('_id', keys).limit(keys.length).find(options)));
  const seen = new Set();
  let started = 0, verified = 0;
  for (const { items } of parts) for (const block of items) {
    if (!ids.includes(block._id) || seen.has(block._id) || block.generation !== generation) {
      throw Error('Image registry progress unavailable.');
    }
    seen.add(block._id);
    for (const [field, raw] of Object.entries(block)) {
      if (!/^p[a-f0-9]{32}$/.test(field)) continue;
      const id = raw?.row?._id;
      if (!validId(id)) throw Error('Invalid image registry product.');
      const expected = address(id, generation);
      if (expected.blockId !== block._id || expected.field !== field) throw Error('Unmatched image registry product.');
      const entry = checkedEntry(generation, id, raw);
      started++;
      if (entry.row.status === 'VERIFIED') verified++;
    }
  }
  if (seen.size !== count) throw Error('Image registry progress incomplete.');
  return { started, verified };
}
