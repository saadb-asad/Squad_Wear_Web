// Helpers for the throwaway local D1 database (never passes --remote).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WORKER_DIR = fileURLToPath(new URL('../backend-worker', import.meta.url));
export const STATE_DIR = fileURLToPath(new URL('./.d1-test', import.meta.url));

export function d1(...args) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'squadgear-db', '--local', '--persist-to', STATE_DIR, '--json', ...args],
    { cwd: WORKER_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.slice(out.indexOf('[')));
}
export const query = (sql) => d1('--command', sql)[0].results;
