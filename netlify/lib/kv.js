// A tiny key-value interface with compare-and-swap writes.
//   get(key)            -> { value, etag } | null
//   set(key, value, o)  -> { modified }   o.onlyIfNew | o.onlyIfMatch (an etag)
//   list(prefix)        -> [key]
//   delete(key)
// blobsKv() adapts a Netlify Blobs store; memoryKv() is used by the tests.

export function blobsKv(store) {
  return {
    async get(key) {
      const found = await store.getWithMetadata(key, { type: "json" });
      if (!found || found.data === null || found.data === undefined) return null;
      return { value: found.data, etag: found.etag };
    },
    async set(key, value, options = {}) {
      const conditions = options.onlyIfMatch ? { onlyIfMatch: options.onlyIfMatch } : options.onlyIfNew ? { onlyIfNew: true } : {};
      const result = await store.setJSON(key, value, conditions);
      return { modified: result === undefined ? true : result.modified !== false };
    },
    async list(prefix) {
      const listing = await store.list({ prefix });
      return (listing.blobs || []).map((blob) => blob.key);
    },
    async delete(key) {
      await store.delete(key);
    },
  };
}

export function memoryKv() {
  const items = new Map();
  let counter = 0;
  return {
    async get(key) {
      const item = items.get(key);
      return item ? { value: JSON.parse(item.json), etag: item.etag } : null;
    },
    async set(key, value, options = {}) {
      const existing = items.get(key);
      if (options.onlyIfNew && existing) return { modified: false };
      if (options.onlyIfMatch && (!existing || existing.etag !== options.onlyIfMatch)) return { modified: false };
      counter += 1;
      items.set(key, { json: JSON.stringify(value), etag: "e" + counter });
      return { modified: true };
    },
    async list(prefix) {
      return [...items.keys()].filter((k) => k.startsWith(prefix));
    },
    async delete(key) {
      items.delete(key);
    },
    size: () => items.size,
  };
}
