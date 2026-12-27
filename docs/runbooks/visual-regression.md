# Visual regression (opt-in Playwright)

Snapshot-based UI checks for key marketplace pages in the **demo catalogue** mode (no configured Supabase). This suite is **not** part of the default required CI jobs in [ci-policy.md](../ci-policy.md).

## What it covers

`tests/e2e/visual.spec.ts` captures `#main` for:

- Catalogue home (`/`)
- Listing detail (`/listings/20000000-0000-4000-8000-000000000001`)
- Account / auth (`/account`)
- Workspace (`/workspace`)

Each page is rendered across:

| Dimension | Values |
| --- | --- |
| Language | Romanian (`ro`), English (`en`) via `licitatiero-language` |
| Theme | Light / dark via `licitatiero-theme` |
| Viewport | Desktop 1280×720, mobile 390×844 |

Animations are disabled (`reducedMotion: 'reduce'`, CSS animation freeze, Playwright `animations: 'disabled'`). Listing detail mocks `/api/listings/{id}` and installs a fixed clock so auction countdown text stays stable. Cookie consent is dismissed when shown.

## Commands

From repo root, with Chromium installed (`npx --no-install playwright install chromium`):

```sh
# Compare against committed snapshots (fails on diff)
npm run test:e2e:visual

# Regenerate snapshots after an intentional UI change
npm run test:e2e:visual:update
```

Equivalent:

```sh
npx playwright test -c playwright.visual.config.ts
npx playwright test -c playwright.visual.config.ts --update-snapshots
```

Configuration lives in `playwright.visual.config.ts` (separate from `playwright.config.ts`).

## Snapshots

PNG baselines are stored under:

`tests/e2e/__screenshots__/visual/visual.spec.ts/`

Names follow `{page}-{lang}-{theme}-{desktop|mobile}.png`. Keep commits focused: review diffs in the PR when updating baselines. Full-page captures are avoided (`#main` only) to limit file size.

## Prerequisites

- Run in **demo** mode: do not set `E2E_BACKEND=1`, and avoid a `.env.local` that configures Supabase when generating or comparing snapshots (same as `npm run test:e2e` demo suite). See [local-development.md](../local-development.md).
- Optional: `E2E_BASE_URL` to target an already-running dev server instead of the config `webServer`.

## When to run

- Before merging substantial UI, layout, or i18n/theme changes.
- Locally or in a manual/opt-in workflow — not in the default PR required checks unless explicitly added later.