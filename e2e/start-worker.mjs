import { rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { d1, WORKER_DIR, STATE_DIR } from './d1.mjs';

rmSync(STATE_DIR, { recursive: true, force: true });
d1('--file', '../cloudflare_migration/schema_d1.sql');
d1('--file', '../cloudflare_migration/seed_products_d1.sql');
export const ADMIN_EMAIL = 'admin@squadattire.com';
export const ADMIN_PASSWORD = 'e2e-admin-password';
execFileSync('node', ['scripts/create-admin.mjs', ADMIN_EMAIL, '--local', '--persist-to', STATE_DIR],
  { cwd: WORKER_DIR, env: { ...process.env, ADMIN_PASSWORD }, stdio: 'inherit' });
spawn('npx', ['wrangler', 'dev', 'src/index.ts', '--local', '--ip', '127.0.0.1', '--port', '8787', '--persist-to', STATE_DIR,
  '--var', 'JWT_SECRET:e2e-only-jwt-secret', '--var', 'ENVIRONMENT:test'],
  { cwd: WORKER_DIR, stdio: 'inherit' });
