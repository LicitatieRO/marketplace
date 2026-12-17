/**
 * Zero-dependency CI path classifier for selective verification.
 * See docs/ci-policy.md for routing rules.
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** @typedef {'minimal' | 'full'} QualityMode */
/** @typedef {'skip' | 'e2e' | 'full'} BackendMode */

/**
 * @param {string} file
 * @returns {'docs' | 'app' | 'db_security' | 'deps_workflow' | 'unknown'}
 */
export function bucketPath(file) {
  // Backslashes, control characters, and undecodable names are ambiguous.
  if (!file || /[\\\x00-\x1f\x7f\uFFFD]/.test(file)) return 'unknown';
  if (isDbSecurityPath(file)) return 'db_security';
  if (isDocsOnlyPath(file)) return 'docs';
  if (isDepsWorkflowPath(file)) return 'deps_workflow';
  if (isApplicationPath(file)) return 'app';
  return 'unknown';
}

function isDocsOnlyPath(file) {
  return /^LICENSE(?:\.[a-z]+)?$/i.test(file)
    || /^(?:\.github\/)?[^/]+\.md$/.test(file)
    || (file.startsWith('docs/') && file.endsWith('.md'));
}

function isDbSecurityPath(file) {
  return file.startsWith('supabase/')
    || /^src\/(?:lib|server)\//.test(file)
    || /^src\/app\/(?:api|auth|account|login|founder|workspace)(?:\/|$)/.test(file)
    || /(?:^|\/)(?:route|middleware|proxy)\.[cm]?[jt]sx?$/.test(file)
    || /^src\/components\/(?:account|auth|bid|founder|live-auction|mfa|payments|sealed-offer|social-login)/.test(file)
    || file === 'scripts/test-concurrency.mjs';
}

function isDepsWorkflowPath(file) {
  return /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|pnpm-lock\.yaml|yarn\.lock)$/.test(file)
    || file.startsWith('.github/')
    || file.startsWith('scripts/')
    || file === '.gitattributes';
}

function isApplicationPath(file) {
  if (file.startsWith('src/')) return true;
  if (file.startsWith('tests/')) return true;
  if (file.startsWith('public/')) return true;
  return false;
}

/**
 * @param {string[]} files
 * @param {{ forceFullSuite?: boolean }} [options]
 */
export function classifyChangedFiles(files, options = {}) {
  if (options.forceFullSuite) {
    return buildResult('full', 'full', 'Release candidate or forced full suite');
  }
  if (!Array.isArray(files)) {
    return buildResult('full', 'full', 'Changed file list unavailable; falling back to full suite');
  }
  if (files.length === 0) {
    return buildResult('full', 'full', 'No changed files detected; falling back to full suite');
  }

  const buckets = new Set(files.map(bucketPath));
  if (buckets.has('unknown')) {
    return buildResult('full', 'full', 'Unclassified paths changed; falling back to full suite');
  }
  if (buckets.has('db_security') || buckets.has('deps_workflow')) {
    return buildResult('full', 'full', 'Database, security, concurrency, dependency, or workflow paths changed');
  }
  const nonDocs = [...buckets].filter((b) => b !== 'docs');
  if (nonDocs.length === 0) {
    return buildResult('minimal', 'skip', 'Docs-only change set');
  }
  if (nonDocs.every((b) => b === 'app')) {
    return buildResult('full', 'e2e', 'Application paths only (no database/security/workflow changes)');
  }
  return buildResult('full', 'full', 'Mixed change categories; running full suite');
}

/**
 * @param {QualityMode} qualityMode
 * @param {BackendMode} backendMode
 * @param {string} reason
 */
function buildResult(qualityMode, backendMode, reason) {
  return {
    qualityMode,
    backendMode,
    reason,
    tier:
      qualityMode === 'minimal' && backendMode === 'skip'
        ? 'docs-only'
        : backendMode === 'e2e'
          ? 'app-only'
          : 'full',
  };
}

/**
 * @param {string} eventName
 * @param {{ ref?: string }} [context]
 */
export function shouldForceFullSuite(eventName, context = {}) {
  if (eventName === 'workflow_dispatch') return true;
  if (eventName === 'push') {
    const ref = context.ref ?? '';
    if (ref === 'refs/heads/main' || ref.startsWith('refs/heads/release/')) return true;
    if (ref.startsWith('refs/tags/v')) return true;
  }
  return false;
}

/**
 * Parse --raw -z output. Only ordinary file additions and edits can narrow CI.
 * With rename detection disabled every rename includes a deletion and runs full.
 */
export function pathsFromRawDiff(diffOutput) {
  if (!diffOutput) return [];
  const records = diffOutput.split('\0');
  if (records.pop() !== '' || records.length % 2 !== 0) return null;
  const files = [];
  for (let index = 0; index < records.length; index += 2) {
    const header = /^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ ([AM])$/.exec(records[index]);
    if (!header || (header[1] === '000000') !== (header[2] === 'A') || !records[index + 1]) {
      return null;
    }
    files.push(records[index + 1]);
  }
  return files;
}

/** Compare the exact checked-out PR merge tree with its verified first parent. */
export function diffChangedFiles(runGit, base, head, merge) {
  if (![base, head, merge].every((sha) => /^[a-f0-9]{40}$/.test(sha))) return null;
  try {
    const git = (...args) => runGit('git', args, { encoding: 'utf8' });
    if (git('rev-parse', 'HEAD').trim() !== merge) return null;
    if (git('rev-list', '--parents', '-n', '1', merge).trim() !== [merge, base, head].join(' ')) {
      return null;
    }
    const output = git('diff', '--raw', '-z', '--no-renames', '--ignore-submodules=none', base, merge, '--');
    return pathsFromRawDiff(output);
  } catch {
    return null;
  }
}

export function formatGithubOutput(result) {
  return [
    `quality-mode=${result.qualityMode}`,
    `backend-mode=${result.backendMode}`,
    `tier=${result.tier}`,
    `reason<<EOF`,
    result.reason,
    `EOF`,
  ].join('\n');
}

function parseArgs(argv) {
  const options = {
    event: process.env.GITHUB_EVENT_NAME ?? 'pull_request',
    ref: process.env.GITHUB_REF ?? '',
    base: process.env.CLASSIFY_BASE_SHA ?? '',
    head: process.env.CLASSIFY_HEAD_SHA ?? '',
    merge: process.env.GITHUB_SHA ?? '',
    files: /** @type {string[] | null} */ (null),
    forceFull: process.env.CLASSIFY_FORCE_FULL === 'true',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--event' && argv[i + 1]) {
      options.event = argv[++i];
    } else if (arg === '--ref' && argv[i + 1]) {
      options.ref = argv[++i];
    } else if (arg === '--base' && argv[i + 1]) {
      options.base = argv[++i];
    } else if (arg === '--head' && argv[i + 1]) {
      options.head = argv[++i];
    } else if (arg === '--force-full') {
      options.forceFull = true;
    } else if (arg === '--files') {
      options.files = argv[++i].split(',').filter(Boolean);
    }
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseArgs(process.argv);
  const forceFull =
    options.forceFull || shouldForceFullSuite(options.event, { ref: options.ref });

  let files = options.files;
  if (!forceFull && files === null && options.event === 'pull_request') {
    if (!options.base || !options.head || !options.merge) {
      files = null;
    } else {
      files = diffChangedFiles(execFileSync, options.base, options.head, options.merge);
    }
  }

  const result = classifyChangedFiles(files, {
    forceFullSuite: forceFull,
  });
  process.stdout.write(`${formatGithubOutput(result)}\n`);
}
