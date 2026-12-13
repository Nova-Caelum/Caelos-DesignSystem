// ae owns the checkpoints. Only the draft target owns proof of a completed write.
// Keep these in different databases to exercise and reconcile a real crash window.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function database(folder, name, fresh) {
  const file = join(folder, name + '.sqlite');
  if (!fresh && (!existsSync(file) || !lstatSync(file).isFile())) throw Error('missing ' + name);
  const db = new DatabaseSync(file, { allowExtension: false });
  db.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF');
  return db;
}

export function journal(folder, fresh) {
  const db = database(folder, 'guide', fresh);
  try {
    if (fresh) db.exec('CREATE TABLE checkpoints(seq INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT, body TEXT, hash TEXT)');
    return {
      lock() { db.exec('BEGIN IMMEDIATE'); },
      save(event, state) {
        state.seq++;
        const row = db.prepare('INSERT INTO checkpoints(event,body,hash) VALUES(?,?,?)')
          .run(event, JSON.stringify(state), digest([event, state]));
        if (row.lastInsertRowid !== state.seq) throw Error('conflicting checkpoint');
        db.exec('COMMIT');
      },
      read() {
        const row = db.prepare('SELECT * FROM checkpoints ORDER BY seq DESC LIMIT 1').get();
        const tip = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='checkpoints'").get();
        if (!row || row.seq !== tip?.seq || row.seq !== db.prepare('SELECT count(*) AS n FROM checkpoints').get().n)
          throw Error('missing checkpoint');
        const state = JSON.parse(row.body);
        if (row.seq !== state.seq || digest([row.event, state]) !== row.hash) throw Error('invalid checkpoint');
        return state;
      },
      close() { db.close(); },
    };
  } catch (error) { db.close(); throw error; }
}

export function initializeTarget(folder, identity) {
  const db = database(folder, 'draft', true);
  try {
    db.exec('CREATE TABLE target(identity TEXT PRIMARY KEY); CREATE TABLE proposals(id TEXT PRIMARY KEY, body TEXT)');
    db.prepare('INSERT INTO target VALUES(?)').run(identity);
  } finally { db.close(); }
}

// An intact, same-revision target is the independent receipt. A missing target
// or different payload under the operation key must never trigger a fresh write.
export function reconcile(folder, identity, intent, expired) {
  const db = database(folder, 'draft', false);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (db.prepare('SELECT identity FROM target').get()?.identity !== identity) throw Error('draft revision mismatch');
    const body = JSON.stringify(intent.payload);
    if (digest(intent.payload) !== intent.digest) throw Error('invalid intent');
    const existing = db.prepare('SELECT body FROM proposals WHERE id=?').get(intent.id);
    if (existing && existing.body !== body) throw Error('conflicting receipt');
    if (!existing && expired()) return null;
    if (!existing) db.prepare('INSERT INTO proposals VALUES(?,?)').run(intent.id, body);
    db.exec('COMMIT');
    return { reused: Boolean(existing), receipt: { id: intent.id, digest: intent.digest } };
  } finally { db.close(); }
}
