import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bucketPath,
  classifyChangedFiles,
  shouldForceFullSuite,
  formatGithubOutput,
  pathsFromRawDiff,
  diffChangedFiles,
} from './classify-ci.mjs';

test('bucketPath recognizes documentation paths', () => {
  assert.equal(bucketPath('docs/ci-policy.md'), 'docs');
  assert.equal(bucketPath('README.md'), 'docs');
  assert.equal(bucketPath('.github/pull_request_template.md'), 'docs');
  assert.equal(bucketPath('LICENSE'), 'docs');
});

test('markdown under database or workflow paths is not docs-only', () => {
  assert.equal(bucketPath('supabase/README.md'), 'db_security');
  assert.equal(bucketPath('supabase/migrations/notes.md'), 'db_security');
  assert.equal(bucketPath('.github/workflows/ci-notes.md'), 'deps_workflow');
});

test('bucketPath prioritizes database and security paths', () => {
  assert.equal(bucketPath('supabase/migrations/001.sql'), 'db_security');
  assert.equal(bucketPath('src/app/api/health/route.ts'), 'db_security');
  assert.equal(bucketPath('src/lib/security.ts'), 'db_security');
  assert.equal(bucketPath('src/proxy.ts'), 'db_security');
  assert.equal(bucketPath('scripts/test-concurrency.mjs'), 'db_security');
});

test('bucketPath routes workflows and dependencies to deps_workflow', () => {
  assert.equal(bucketPath('package.json'), 'deps_workflow');
  assert.equal(bucketPath('package-lock.json'), 'deps_workflow');
  assert.equal(bucketPath('.github/workflows/ci.yml'), 'deps_workflow');
  assert.equal(bucketPath('scripts/deploy.mjs'), 'deps_workflow');
});

test('bucketPath routes application paths', () => {
  assert.equal(bucketPath('src/components/Button.tsx'), 'app');
  assert.equal(bucketPath('tests/unit/foo.test.ts'), 'app');
  assert.equal(bucketPath('public/icon.svg'), 'app');

});

test('bucketPath marks unclassified infrastructure', () => {
  assert.equal(bucketPath('vercel.json'), 'unknown');
  assert.equal(bucketPath('.github/dependabot.yml'), 'deps_workflow');
});

test('classifyChangedFiles selects docs-only tier', () => {
  const result = classifyChangedFiles(['docs/foo.md', 'README.md']);
  assert.equal(result.qualityMode, 'minimal');
  assert.equal(result.backendMode, 'skip');
  assert.equal(result.tier, 'docs-only');
});

test('classifyChangedFiles selects app-only backend tier', () => {
  const result = classifyChangedFiles(['src/app/page.tsx', 'tests/unit/a.test.ts']);
  assert.equal(result.qualityMode, 'full');
  assert.equal(result.backendMode, 'e2e');
  assert.equal(result.tier, 'app-only');
});

test('classifyChangedFiles forces full suite for database touches', () => {
  const result = classifyChangedFiles(['src/components/x.tsx', 'supabase/migrations/1.sql']);
  assert.equal(result.backendMode, 'full');
  assert.equal(result.tier, 'full');
});

test('classifyChangedFiles forces full suite for workflow edits', () => {
  const result = classifyChangedFiles(['.github/workflows/ci.yml']);
  assert.equal(result.tier, 'full');
});

test('classifyChangedFiles forces full suite for unknown paths', () => {
  const result = classifyChangedFiles(['Dockerfile']);
  assert.equal(result.tier, 'full');
});

test('shouldForceFullSuite on main, tags, and workflow_dispatch', () => {
  assert.equal(shouldForceFullSuite('push', { ref: 'refs/heads/main' }), true);
  assert.equal(shouldForceFullSuite('push', { ref: 'refs/heads/release/1.0' }), true);
  assert.equal(shouldForceFullSuite('push', { ref: 'refs/tags/v0.2.0' }), true);
  assert.equal(shouldForceFullSuite('workflow_dispatch'), true);
  assert.equal(shouldForceFullSuite('pull_request'), false);
});

test('formatGithubOutput exposes modes for workflow steps', () => {
  const text = formatGithubOutput(
    classifyChangedFiles(['docs/a.md'], { forceFullSuite: false }),
  );
  assert.match(text, /quality-mode=minimal/);
  assert.match(text, /backend-mode=skip/);
});

test('raw diff rejects unsupported statuses, modes, and malformed streams', () => {
  assert.deepEqual(pathsFromRawDiff(':000000 100644 0000000 abcd123 A\0docs/test.md\0'), ['docs/test.md']);
  for (const header of [
    ':100644 000000 abcd123 0000000 D',
    ':100644 120000 abcd123 abcd321 T',
    ':100644 100755 abcd123 abcd321 M',
    ':100644 100644 abcd123 abcd321 R100',
    ':100644 100644 abcd123 abcd321 C100',
    ':100644 100644 abcd123 abcd321 A',
    'unrecognized',
  ]) {
    assert.equal(pathsFromRawDiff(header + '\0docs/test.md\0'), null);
  }
  assert.equal(pathsFromRawDiff(':100644 100644 abcd123 abcd321 M\0docs/test.md'), null);
  assert.equal(pathsFromRawDiff(':100644 100644 abcd123 abcd321 M\0\0'), null);
});

test('unexpected paths and security or test configuration cannot narrow CI', () => {
  for (const path of [
    'docs/callback.sh', 'docs/line\nbreak.md', 'docs/unknown\uFFFD.md',
    'src/app/auth/callback/route.ts', 'src/lib/content-security-policy.ts',
    'src/lib/server/supabase.ts', 'src/components/mfa-unenroll-picker.tsx',
    'src/components/payments/property-promo-panel.tsx', 'src/app/tiles/[...path]/route.ts',
    'src/app/workspace/page.tsx', 'public/package.json', '.npmrc', '.gitattributes',
    '.github/scripts/classify-ci.mjs', 'next.config.ts', 'vitest.config.ts',
  ]) {
    assert.equal(classifyChangedFiles([path]).tier, 'full', path);
  }
});

test('selectivity requires the exact checked-out merge and expands deletions and renames', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'ci-classifier-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const runGit = (file, args, options) => execFileSync(file, args, { ...options, cwd: repo });
  const git = (...args) => runGit('git', args, { encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'synthetic@example.test');
  git('config', 'user.name', 'Synthetic');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs', 'README.md'), 'original');
  writeFileSync(join(repo, 'docs', 'delete.md'), 'original');
  git('add', '.');
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');

  git('checkout', '-b', 'pr');
  writeFileSync(join(repo, 'docs', 'README.md'), 'changed');
  git('commit', '-am', 'docs edit');
  const docsHead = git('rev-parse', 'HEAD');

  git('checkout', 'main');
  git('merge', '--no-ff', 'pr', '-m', 'synthetic PR merge');
  const merge = git('rev-parse', 'HEAD');
  const files = diffChangedFiles(runGit, base, docsHead, merge);
  assert.equal(classifyChangedFiles(files).tier, 'docs-only');
  assert.equal(diffChangedFiles(runGit, docsHead, base, merge), null);
  assert.equal(diffChangedFiles(runGit, base, docsHead, docsHead), null);
  assert.equal(diffChangedFiles(runGit, '--output=unexpected', docsHead, merge), null);

  for (const operation of ['rename', 'delete']) {
    git('checkout', '-b', operation);
    if (operation === 'rename') {
      renameSync(join(repo, 'docs', 'delete.md'), join(repo, 'docs', 'renamed.md'));
    } else {
      rmSync(join(repo, 'docs', 'README.md'));
    }
    git('add', '-A');
    git('commit', '-m', operation);
    const head = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    const parent = git('rev-parse', 'HEAD');
    git('merge', '--no-ff', operation, '-m', 'synthetic PR merge');
    const current = git('rev-parse', 'HEAD');
    assert.equal(classifyChangedFiles(diffChangedFiles(runGit, parent, head, current)).tier, 'full');
  }
});
