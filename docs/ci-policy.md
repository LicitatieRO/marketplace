# Selective CI policy

Version-controlled routing rules for [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). Path classification is implemented in [`.github/scripts/classify-ci.mjs`](../.github/scripts/classify-ci.mjs) (unit-tested with `node --test .github/scripts/classify-ci.test.mjs`).

## Required check compatibility

Both check names are stable for branch protection on `main`. The jobs run on standard GitHub-hosted Linux runners.

| Job name (required) | Role |
| --- | --- |
| **Quality and demo build** | Delivery checks, secret scan, dependency audit, lint, typecheck, Vitest, demo build |
| **Database and browser integration** | Local Supabase, pgTAP, concurrency script, production build, Playwright with `E2E_BACKEND=1` |

Selective CI skips steps within each job so both checks report a result. A failed verification step still fails its check.

## Path → verification matrix

On a pull request, the workflow loads the classifier and its wrapper from the exact base commit. It classifies the tree GitHub actually checks out by verifying that the merge commit has the event's base and head as its first and second parents. Missing or unexpected revisions, unusable classifier output, changes to the classifier or workflows, deletions, renames, file-type changes, and unclassified paths all select the full suite. Renames appear as a deletion plus an addition, so moving a sensitive file into a documentation path still selects full verification.

Treat CI policy changes as sensitive during review. A pull request can edit the workflow itself, so branch protection and review remain necessary controls.

### Docs-only

**Paths:** Markdown under `docs/`, root or top-level `.github/` Markdown, and root license files. Changes must be ordinary non-executable files.

| Job | What runs |
| --- | --- |
| Quality and demo build | `node scripts/scan-secrets.mjs` only (no `npm ci`, lint, typecheck, unit tests, or demo build) |
| Database and browser integration | Skip summary only (no Docker, Supabase, Playwright) |

### Application and test changes

**Paths:** Other `src/**` paths, `tests/**`, and `public/**` after the higher-risk rules below.

| Job | What runs |
| --- | --- |
| Quality and demo build | Full quality path: delivery tests, secret scan, dependency audit, lint, typecheck, Vitest, demo build |
| Database and browser integration | Local Supabase start, `db:reset`, production build, Playwright `test:e2e:backend` — **skips** `npm run test:db` (pgTAP) and `scripts/test-concurrency.mjs` because migrations/concurrency code did not change. E2E still uses local Supabase for auth and data routes. |

### Database, auth, authz, auction/reservation, concurrency

**Paths:** `supabase/**`, application routes and middleware, account/auth/login/founder/workspace pages, `src/lib/**`, `src/server/**`, account/auth/bid/founder/MFA/payment and related components, and the concurrency runner.

| Job | What runs |
| --- | --- |
| Both jobs | **Full suite** (pgTAP, concurrency, security-sensitive paths, full backend E2E) |

### Dependencies and workflows

**Paths:** Dependency manifests, lockfiles, npm configuration, `.github/` automation, `scripts/**`, and `.gitattributes`. Application and test-runner configuration also selects the full suite.

| Job | What runs |
| --- | --- |
| Both jobs | **Full suite** (delivery tests, audit, and all backend checks that might be affected) |

### Unclassified changes

Any path outside the buckets above (for example `vercel.json`, `Dockerfile`, `next.config.ts`) triggers the **full suite**.

### Release candidates (always full suite)

Unconditional full verification — classification is not used:

- Push to `main`
- Push to `release/**` branches
- Push of tags matching `v*` (including `v0.*`)
- `workflow_dispatch` (manual full run)

## Telemetry and billing accuracy

When reporting CI cost or duration:

1. **Measured workflow elapsed time** — wall-clock duration from GitHub Actions run timestamps (`created_at` → `updated_at` on the workflow run). This is what you observe in the Actions UI timeline.
2. **Billable CI runner-minutes** — per-job usage rounded per [GitHub Actions billing rules](https://docs.github.com/en/billing/managing-billing-for-github-actions/about-billing-for-github-actions) (job minutes × runner multiplier, rounded per job). This is **not** the same as elapsed wall time when jobs run in parallel or when steps are skipped inside a job.
3. **Org allowance and remaining balance** — monthly included minutes and current remaining balance are **unknown** when GitHub billing APIs return `404` or are unavailable to automation. **Never report unknown allowance or balance as zero.**

**Expected savings (qualitative):** Docs-only pull requests avoid `npm ci`, application build, Supabase/Docker startup, pgTAP, concurrency runs, and Playwright — typically the largest share of backend job time. App-only pull requests still run E2E against local Supabase but skip pgTAP and concurrency when database and security paths are untouched. **Exact billable savings** should be measured after merge by comparing runner-minute summaries for representative PR types; do not invent precise percentages before measurement.

For a docs-only pull request, read the tier in the Quality and demo build job and the skip reason in the Database and browser integration job.

## Local verification

```bash
node --test .github/scripts/classify-ci.test.mjs
node .github/scripts/classify-ci.mjs --event pull_request --files docs/foo.md
```
