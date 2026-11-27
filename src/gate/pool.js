// A pool is a list of puzzles solved ahead of time (tools/generate-pool.mjs), so the
// server never has to solve one while a visitor waits. Puzzle i has the nonce
// poolNonce(secret, i); only its answer is stored, as fixed-size records in index
// order. A puzzle is used until someone solves it, and is then retired for good:
// <file>.solved lists retired indices, so they stay retired across restarts.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const poolNonce = (secret, index) => crypto.createHmac('sha256', secret).update(`pool:${index}`).digest('base64url').slice(0, 12);

// answers: an array of Uint8Array answers, or a Buffer of answerBytes records.
export function createPool(secret, answers, answerBytes, { solved = [], onSolved = () => {} } = {}) {
  const records = Buffer.isBuffer(answers) ? answers : Buffer.concat(answers.map(a => Buffer.from(a)));
  if (records.length % answerBytes) throw new Error(`pool size ${records.length} is not a multiple of ${answerBytes} bytes per answer`);
  const retired = new Set(solved);
  return {
    size: records.length / answerBytes,
    nonce: index => poolNonce(secret, index),
    answer: index => records.subarray(index * answerBytes, (index + 1) * answerBytes),
    isSolved: index => retired.has(index),
    markSolved(index) { if (!retired.has(index)) { retired.add(index); onSolved(index); } },
    get unsolved() { return this.size - retired.size; },
  };
}

export function openPool(secret, file, answerBytes) {
  const solvedFile = file + '.solved';
  const solved = fs.existsSync(solvedFile) ? fs.readFileSync(solvedFile, 'utf8').split('\n').filter(Boolean).map(Number) : [];
  return createPool(secret, fs.readFileSync(file), answerBytes, { solved, onSolved: index => fs.appendFileSync(solvedFile, `${index}\n`) });
}
