import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readMigrations } from '../scripts/migration-engine.mjs';

const backend = resolve(import.meta.dirname, '..');
function install(...args) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/install-empty.ts', ...args], {
    cwd: backend, encoding: 'utf8', timeout: 15000,
  });
}

test('the ordered migration manifest matches every SQL file', () => {
  const migrations = readMigrations();
  assert.ok(migrations.length > 0);
  assert.equal(new Set(migrations.map(m => m.name)).size, migrations.length);
  assert.ok(migrations.every(m => m.statements.length > 0 && /^[a-f0-9]{64}$/.test(m.checksum)));
});

test('help does not require credentials', () => {
  const result = install('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /install:empty/);
});

test('write mode requires explicit configuration and confirmation', () => {
  for (const args of [[], ['--initialize-empty'], ['--check', '--initialize-empty'],
    ['--check', '--check'], ['--force']]) {
    assert.notEqual(install(...args).status, 0);
  }
});

test('private configuration cannot be read from the repository', () => {
  const result = install('--check', '--config', resolve(backend, 'package.json'), '--confirm-database', 'test_db');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fuera del repositorio/);
});
