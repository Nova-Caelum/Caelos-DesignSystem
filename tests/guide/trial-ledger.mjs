import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { comparePinned, digest, pinnedDigest } from './trial-plan.mjs';

function check(ok) {
  if (!ok) throw Error('trial ledger refused');
}

// The operator must retain this one private file. Never initialize or repair it on resume.
function open(file, create = false) {
  const path = resolve(file);
  const folder = dirname(path);
  const parent = lstatSync(folder);
  check(realpathSync(folder) === folder && parent.uid === process.getuid() && !(parent.mode & 0o077));
  if (create) closeSync(openSync(path, 'wx', 0o600));
  const stat = lstatSync(path);
  check(stat.isFile() && stat.uid === parent.uid && stat.nlink === 1 && !(stat.mode & 0o077));
  const db = new DatabaseSync(path, { allowExtension: false });
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
  return db;
}

function atomically(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createTrial(file, manifest) {
  const plan = structuredClone(manifest);
  const pin = pinnedDigest(plan);
  const db = open(file, true);
  try {
    atomically(db, () => {
      db.exec(`CREATE TABLE batch(pin TEXT PRIMARY KEY, ceiling INTEGER NOT NULL, attempts INTEGER NOT NULL) STRICT;
        CREATE TABLE requests(id TEXT PRIMARY KEY, reservation TEXT UNIQUE NOT NULL, maximum INTEGER NOT NULL CHECK(maximum>0),
          receipt TEXT UNIQUE, cost INTEGER CHECK(cost BETWEEN 0 AND maximum),
          CHECK((receipt IS NULL) = (cost IS NULL))) STRICT;`);
      db.prepare('INSERT INTO batch VALUES(?,?,0)').run(pin, plan.caps.spendMicros);
    });
  } finally { db.close(); }
}

function balance(db, pin, caps) {
  const row = db.prepare(`SELECT batch.*, COUNT(id) AS recorded, COALESCE(SUM(cost),0) AS spent,
    COALESCE(SUM(CASE WHEN cost IS NULL THEN maximum ELSE 0 END),0) AS held,
    MAX(CASE WHEN cost IS NULL THEN id END) AS pendingRequestId
    FROM batch LEFT JOIN requests ON true GROUP BY pin`).all();
  check(row.length === 1);
  const { pin: actual, ceiling, attempts, recorded, spent, held, pendingRequestId } = row[0];
  check(actual === pin && ceiling === caps.spendMicros && attempts === recorded &&
    attempts <= caps.attempts && spent >= 0 && held >= 0 && held <= ceiling - spent);
  return { attempts, pendingRequestId, spentMicros: spent, heldMicros: held, availableMicros: ceiling - spent - held };
}

export function trialBalance(file, manifest) {
  const plan = structuredClone(manifest);
  const pin = pinnedDigest(plan);
  const db = open(file);
  try { return balance(db, pin, plan.caps); } finally { db.close(); }
}

export async function compareDurable(file, manifest, { route, measure, transport }, score) {
  const plan = structuredClone(manifest);
  const pin = pinnedDigest(plan);
  check(route === plan.route && typeof score === 'function' && score !== transport && score !== measure);
  const db = open(file);
  try {
    const current = () => balance(db, pin, plan.caps);
    current();
    const report = await comparePinned(plan, {
      measure, transport, score,
      reserve(request, signal) {
        const { requestId, maxSpendMicros, planDigest } = request;
        const reservationDigest = digest(request);
        return atomically(db, () => {
          const { attempts, heldMicros, availableMicros } = current();
          check(!signal.aborted && !heldMicros && attempts < plan.caps.attempts &&
            planDigest === pin && request.route === route && Number.isSafeInteger(maxSpendMicros) &&
            maxSpendMicros > 0 && maxSpendMicros <= availableMicros);
          db.prepare('INSERT INTO requests(id,reservation,maximum) VALUES(?,?,?)')
            .run(requestId, reservationDigest, maxSpendMicros);
          db.exec('UPDATE batch SET attempts=attempts+1');
          return { status: 'reserved', kind: 'metered-batch', planDigest, reservationDigest,
            maxSpendMicros, expiresAt: Date.now() + 60000 };
        });
      },
      settle({ requestId, reservationDigest, receiptDigest, spendMicros }, signal) {
        return atomically(db, () => {
          check(!signal.aborted && Number.isSafeInteger(spendMicros));
          const result = db.prepare(`UPDATE requests SET receipt=?, cost=?
            WHERE id=? AND reservation=? AND cost IS NULL`).run(receiptDigest, spendMicros, requestId, reservationDigest);
          check(result.changes === 1);
          current();
          return { status: 'settled', reservationDigest, receiptDigest };
        });
      },
    });
    return { ...report, custody: 'local-rehearsal', balance: current() };
  } finally { db.close(); }
}
