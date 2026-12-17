// Creates or updates an admin account in D1. The password comes from ADMIN_PASSWORD, never argv.
//   ADMIN_PASSWORD=... node scripts/create-admin.mjs admin@squadattire.com --remote
//   ADMIN_PASSWORD=... node scripts/create-admin.mjs admin@squadattire.com --local [--persist-to dir]
import { execFileSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';

const [email, ...flags] = process.argv.slice(2);
const password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 8 || !(flags.includes('--remote') || flags.includes('--local'))) {
  console.error('Usage: ADMIN_PASSWORD=<8+ chars> node scripts/create-admin.mjs <email> --remote|--local [--persist-to dir]');
  process.exit(1);
}
const salt = randomBytes(16);
const hash = `pbkdf2$100000$${salt.toString('base64')}$${pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('base64')}`;
const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
const sql = `INSERT INTO users (id, email, password_hash, account_type, first_name, company_name)
  VALUES (${q(randomUUID())}, ${q(email.toLowerCase())}, ${q(hash)}, 'internal_admin', 'Admin', 'Squad Attire')
  ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash, account_type = 'internal_admin'`;
execFileSync('npx', ['wrangler', 'd1', 'execute', 'squadgear-db', ...flags, '--command', sql], { stdio: 'inherit' });
