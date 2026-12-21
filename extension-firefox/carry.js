// Aergia was called FotoSweep before 1.0. Anything an older version saved in this browser under
// the old name is moved to the new one, once, so no choices are lost.
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

// Opens (or makes) database `name` with `stores`. When it is new and database `old` exists,
// everything in `old` is copied in and `old` is deleted.
export async function openDb(name, stores, old) {
  let fresh = false;
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => { fresh = true; for (const s of stores) r.result.createObjectStore(s); };
  const db = await req(r);
  if (fresh && old) await carryDb(old, db, stores).catch(() => {});
  return db;
}

async function carryDb(old, db, stores) {
  if (!(await indexedDB.databases?.() || []).some(d => d.name === old)) return;
  const o = indexedDB.open(old);
  o.onupgradeneeded = () => o.transaction.abort();
  const from = await req(o);
  for (const s of stores) {
    if (!from.objectStoreNames.contains(s)) continue;
    const t = from.transaction(s).objectStore(s), [keys, values] = await Promise.all([req(t.getAllKeys()), req(t.getAll())]);
    const w = db.transaction(s, 'readwrite');
    keys.forEach((k, i) => w.objectStore(s).put(values[i], k));
    await new Promise((ok, no) => { w.oncomplete = ok; w.onerror = () => no(w.error); });
  }
  from.close();
  await req(indexedDB.deleteDatabase(old)).catch(() => {});
}
