#!/usr/bin/env node
// One-time local setup: creates .env from .env.example and replaces every placeholder secret
// with a fresh random value. Safe to run again: existing values are kept, and no secret is printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const envPath = path.join(root, '.env');
const examplePath = path.join(root, '.env.example');

const PLACEHOLDER = /^(replace-with-random|change-me)/;

const created = !fs.existsSync(envPath);
const source = fs.readFileSync(created ? examplePath : envPath, 'utf8');
const filled = [];

const output = source
  .split('\n')
  .map((line) => {
    const match = /^([A-Z0-9_]+)=(\S*)(.*)$/.exec(line);
    if (!match) return line;
    const [, key, value, rest] = match;
    if (!PLACEHOLDER.test(value)) return line;
    filled.push(key);
    return `${key}=${crypto.randomBytes(32).toString('hex')}${rest}`;
  })
  .join('\n');

if (created || filled.length > 0) {
  fs.writeFileSync(envPath, output, { mode: 0o600 });
}

console.log(created ? 'Created .env from .env.example.' : '.env already exists; kept its values.');
console.log(filled.length > 0 ? `Generated new secrets for: ${filled.join(', ')}.` : 'No placeholder secrets left to fill.');
console.log('Next: docker compose up --build   (add --profile ci for a Forgejo Actions runner)');
