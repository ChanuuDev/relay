(() => {
  const database = "relay-desktop",
    table = "wallpaper";
  const check = (ok) => {
    if (!ok) throw Error("invalid wallpaper");
  };
  const request = (req) =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(Error("blocked"));
    });
  async function open(create) {
    const req = indexedDB.open(database, 1);
    req.onupgradeneeded = () => {
      if (create) req.result.createObjectStore(table);
      else req.transaction.abort();
    };
    const db = await request(req);
    if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(table)) {
      db.close();
      throw Error("schema");
    }
    return db;
  }
  async function read() {
    const entries = await indexedDB.databases();
    check(entries.every((e) => e.name === database && e.version === 1));
    if (!entries.length) return [];
    const db = await open(false);
    try {
      const store = db.transaction(table).objectStore(table);
      const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
      check(keys.length === values.length && keys.length <= 20);
      const images = [];
      for (const [i, id] of keys.entries()) {
        const value = values[i],
          legacy = value instanceof Blob;
        const blob = legacy ? value : value.blob;
        check(typeof id === "string" && id && blob instanceof Blob && blob.size > 0 && blob.size <= 25 * 1024 * 1024);
        check(legacy || (typeof value.name === "string" && Number.isFinite(value.addedAt)));
        const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
        const hash = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
        const meta = { id, legacy, type: blob.type, size: blob.size, hash };
        if (!legacy) Object.assign(meta, { name: value.name, addedAt: value.addedAt });
        images.push({ blob, meta });
      }
      return images;
    } finally {
      db.close();
    }
  }
  const manifest = (images) => images.map((i) => i.meta);
  const same = (a, b) =>
    a.length === b.length &&
    a.every(
      (row, i) =>
        Object.keys(row).length === Object.keys(b[i]).length && Object.keys(row).every((key) => row[key] === b[i][key]),
    );
  let source = [],
    written = [],
    parts = [],
    incoming = [];
  async function commit(remove, replacing = false) {
    if (remove && !written.length) return;
    const db = await open(!remove);
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(table, "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(Error("aborted"));
        const store = tx.objectStore(table);
        const count = store.count();
        count.onsuccess = () => {
          if (count.result !== (remove ? written.length : replacing ? source.length : 0)) return tx.abort();
          if (replacing) for (const { meta } of source) store.delete(meta.id);
          if (remove) for (const meta of written) store.delete(meta.id);
          else
            for (const { blob, meta } of incoming) {
              store.add(meta.legacy ? blob : { blob, name: meta.name, addedAt: meta.addedAt }, meta.id);
            }
        };
      });
      if (!remove) written = manifest(incoming);
    } finally {
      db.close();
    }
  }
  const api = {
    async inspect() {
      source = await read();
      return manifest(source);
    },
    async verify() {
      return same(manifest(source), manifest(await read()));
    },
    async chunk(index, offset, length) {
      const blob = source[index].blob.slice(offset, offset + length);
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    },
    append(text) {
      parts.push(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
      return true;
    },
    finish(meta) {
      const blob = new Blob(parts, { type: meta.type });
      parts = [];
      check(blob.size === meta.size);
      incoming.push({ blob, meta });
      return true;
    },
    async save() {
      if (incoming.length) await commit(false);
      incoming = [];
      const valid = same(written, manifest(await read()));
      source = written.map((meta) => ({ meta }));
      return valid;
    },
    async replace() {
      check(await api.verify());
      await commit(false, true);
      incoming = [];
      source = await read();
      return same(written, manifest(source));
    },
    async rollback() {
      if (written.length && same(written, manifest(await read()))) await commit(true);
      return true;
    },
    run(method, ...args) {
      api.status = "checking";
      api.result = null;
      api[method](...args).then(
        (value) => {
          api.result = value;
          api.status = "ready";
        },
        () => {
          api.status = "blocked";
        },
      );
      return true;
    },
  };
  window.__relayWallpapers = api;
  return true;
})();
