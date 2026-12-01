import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const extension = fileURLToPath(new URL('../gh-csv-compare', import.meta.url));
const csvPath = 'order data/订单.csv';
const decomposedPath = 'order data/cafe\u0301.csv';
const format = 'hanziva-csv-compare/v1';
const keyColumn = 'order_id';
const counts = { added: 1, removed: 1, modified: 1, unchanged: 1 };

let repo;
let base;
let reordered;
let changed;
let malformed;
let symlink;
let decomposed;

function git(...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function commit(message) {
  git(
    '-c', 'user.name=CSV Fixture',
    '-c', 'user.email=csv-fixture@example.test',
    '-c', 'commit.gpgsign=false',
    '-c', `core.hooksPath=${join(repo, 'no-hooks')}`,
    'commit', '--quiet', '-m', message,
  );
  return git('rev-parse', 'HEAD');
}

function commitCsv(text, message) {
  writeFileSync(join(repo, csvPath), text);
  git('-c', 'core.autocrlf=false', 'add', '--', csvPath);
  return commit(message);
}

function run(...args) {
  const result = spawnSync(process.execPath, [extension, ...args], {
    cwd: join(repo, 'order data'),
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'gh-csv-compare-test-'));
  git('init', '--quiet');
  mkdirSync(join(repo, 'order data'));
  base = commitCsv('order_id,amount\n00042,removed-secret\n00987,009.50\n00007,stable-secret\n', 'base');
  reordered = commitCsv('amount,order_id\nstable-secret,00007\n009.50,00987\nremoved-secret,00042\n', 'reordered');
  changed = commitCsv('amount,order_id\nstable-secret,00007\n9.50,00987\nadded-secret,987\n', 'changed');
  malformed = commitCsv('order_id,amount\n00123,"unfinished-secret\n', 'malformed');
  const link = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo,
    encoding: 'utf8',
    input: 'target.csv',
  }).trim();
  git('update-index', '--cacheinfo', `120000,${link},${csvPath}`);
  symlink = commit('symlink');
  git('config', 'core.precomposeUnicode', 'true');
  const csvBlob = git('rev-parse', `${base}:${csvPath}`);
  git('-c', 'core.precomposeUnicode=false', 'update-index', '--add', '--cacheinfo', `100644,${csvBlob},${decomposedPath}`);
  decomposed = commit('store exact decomposed path');
});

after(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

test('compares committed CSV by key from a nested directory and hides row data by default', () => {
  const summary = run('--key', keyColumn, '--path', csvPath, base, changed);
  assert.equal(summary.status, 1, summary.stderr);
  assert.equal(summary.stderr, '');
  assert.deepEqual(JSON.parse(summary.stdout), { format, counts });
});

test('preserves text keys and changed values in the opt-in detail report', () => {
  const detail = run(base, '--path', csvPath, changed, '--include-rows', '--key', keyColumn);
  assert.equal(detail.status, 1, detail.stderr);
  assert.equal(detail.stderr, '');
  assert.deepEqual(JSON.parse(detail.stdout), {
    format,
    key_column: keyColumn,
    counts,
    rows: [
      { key: '00007', status: 'unchanged', changes: [] },
      { key: '00987', status: 'modified', changes: [{ column: 'amount', before: '009.50', after: '9.50' }] },
      { key: '987', status: 'added', changes: [] },
      { key: '00042', status: 'removed', changes: [] },
    ],
  });
});

test('matches data with changed row and column order', () => {
  const same = run('--key', keyColumn, '--path', csvPath, base, reordered);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stderr, '');
  assert.deepEqual(JSON.parse(same.stdout), {
    format,
    counts: { added: 0, removed: 0, modified: 0, unchanged: 3 },
  });
});

test('reads an exact decomposed Git path in a repository configured to precompose Unicode', () => {
  const paths = git('ls-tree', '-r', '-z', '--name-only', decomposed).split('\0');
  assert.ok(paths.includes(decomposedPath));
  const same = run('--key', keyColumn, '--path', decomposedPath, decomposed, decomposed);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stderr, '');
  assert.deepEqual(JSON.parse(same.stdout), {
    format,
    counts: { added: 0, removed: 0, modified: 0, unchanged: 3 },
  });
});

test('rejects a Git symlink even when its link text could be a CSV header', () => {
  const result = run('--key', 'target.csv', '--path', csvPath, symlink, symlink);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /file/i);
  assert.doesNotMatch(result.stderr, /target\.csv|订单\.csv/);
});

test('fails with exit 2 and a data-free diagnostic when a path is missing or CSV is malformed', () => {
  for (const [path, head] of [['order data/private-missing.csv', changed], [csvPath, malformed]]) {
    const result = run('--key', keyColumn, '--path', path, base, head);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
    assert.doesNotMatch(result.stderr, /private-missing|unfinished-secret|订单\.csv/);
  }
});
