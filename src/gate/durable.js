// The gate as a Cloudflare Durable Object: one object holds every visitor, so a pool
// entry is retired exactly once and a reroll count cannot be dodged. The Worker
// (src/worker.js) calls it only for the challenge flow; passes are checked without it.
// Visitors, retired entries and blocks are kept in the object's SQLite storage, since
// the object can be evicted at any time (after about 10 s idle in wrangler dev, a few
// minutes in production, and on every deploy). Visitors are also cached in memory.
// Every method is a few lookups, so one object serves about 1,000 requests a second.
import { DurableObject } from 'cloudflare:workers';
import { createGate } from './index.js';
import { poolNonce } from './pool.js';
import { createPow } from '../pow/index.js';
import { ANSWER_BYTES_PER_PLANTED, DEFAULTS } from '../pow/puzzle.js';

export const ANSWER_BYTES = DEFAULTS.plantedCount * ANSWER_BYTES_PER_PLANTED;

export class GateObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql, secret = Buffer.from(env.POW_SECRET, 'hex'), pow = createPow({ secret });
    sql.exec('CREATE TABLE IF NOT EXISTS solved (i INTEGER PRIMARY KEY)');
    sql.exec('CREATE TABLE IF NOT EXISTS blocked (ip TEXT PRIMARY KEY, until INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS visitors (ip TEXT PRIMARY KEY, start INTEGER NOT NULL, rerolls INTEGER NOT NULL, idx INTEGER, nonce TEXT, state TEXT)');
    const pool = {
      size: 0,
      nonce: index => poolNonce(secret, index),
      isSolved: index => sql.exec('SELECT 1 FROM solved WHERE i = ?', index).toArray().length > 0,
      markSolved: index => { sql.exec('INSERT OR IGNORE INTO solved (i) VALUES (?)', index); },
    };
    ctx.blockConcurrencyWhile(async () => {
      const head = await env.POOL.head(env.POOL_KEY);
      if (!head || head.size % ANSWER_BYTES) throw new Error(`R2 object ${env.POOL_KEY} is missing or not a pool file`);
      pool.size = head.size / ANSWER_BYTES;
    });
    const blocks = {
      get: ip => sql.exec('SELECT until FROM blocked WHERE ip = ?', ip).toArray()[0]?.until ?? 0,
      set: (ip, until) => { sql.exec('INSERT OR REPLACE INTO blocked (ip, until) VALUES (?, ?)', ip, until); },
      sweep: t => { sql.exec('DELETE FROM blocked WHERE until <= ?', t); },
    };
    // A visitor's challenge is stored as its nonce and the beacons received so far.
    const cache = new Map();
    const visitors = {
      get(ip) {
        if (cache.has(ip)) return cache.get(ip);
        const row = sql.exec('SELECT start, rerolls, idx, nonce, state FROM visitors WHERE ip = ?', ip).toArray()[0];
        if (!row) return undefined;
        const v = { start: row.start, rerolls: row.rerolls, index: row.idx, challenge: row.nonce ? pow.judge(row.nonce, JSON.parse(row.state)) : null };
        cache.set(ip, v);
        return v;
      },
      set(ip, v) {
        cache.set(ip, v);
        sql.exec('INSERT OR REPLACE INTO visitors (ip, start, rerolls, idx, nonce, state) VALUES (?, ?, ?, ?, ?, ?)',
          ip, v.start, v.rerolls, v.index, v.challenge?.nonce ?? null, v.challenge ? JSON.stringify(v.challenge.state) : null);
      },
      delete(ip) { cache.delete(ip); sql.exec('DELETE FROM visitors WHERE ip = ?', ip); },
      expire(before) {
        for (const [ip, v] of cache) if (v.start < before) cache.delete(ip);
        sql.exec('DELETE FROM visitors WHERE start < ?', before);
      },
    };
    // Judging beacons needs only the planted candidates, not the whole puzzle. Without a
    // timer the object can sleep when idle; expired entries are dropped on use.
    this.gate = createGate({ secret, pool, newChallenge: nonce => pow.judge(nonce), live: false, visitors, blocks, sweepEveryMs: null });
    this.swept = 0;
  }
  sweep() { if (Date.now() - this.swept > 10_000) { this.swept = Date.now(); this.gate.sweep(); } }
  blocked(ip) { const until = this.gate.blockedUntil(ip); return until > Date.now() ? until : 0; }

  // The visitor's puzzle: { nonce, index }, { blocked: until }, or { exhausted: true }.
  assign(ip) {
    this.sweep();
    const until = this.blocked(ip);
    if (until) return { blocked: until };
    const c = this.gate.challengeFor(ip);
    return c ? { nonce: c.nonce, index: this.gate.indexOf(ip) } : { exhausted: true };
  }
  // One beacon. A complete decoy blocks the IP address.
  report(ip, nonce, n, part) { return this.gate.report(ip, nonce, n, part); }
  // The page's hold and its release (see the gate). A pending hold keeps the object in
  // memory, which is where holds live.
  whenFinished(ip, nonce, page) { return this.gate.whenFinished(ip, nonce, page); }
  finished(ip, nonce, page) { this.gate.finished(ip, nonce, page); }
  // After the challenge page: { pass, index } for a solve, otherwise { blocked } or
  // { rerolled } (false once the window's rerolls are used up).
  redeem(ip, nonce) {
    const until = this.blocked(ip);
    if (until) return { blocked: until };
    const c = this.gate.current(ip, nonce);
    if (!c) return { rerolled: false };
    const index = this.gate.indexOf(ip), pass = this.gate.redeem(ip, c);
    if (pass) return { pass, index };
    return { rerolled: !c.solved && this.gate.reroll(ip) };
  }
}
