# Contributing to OilBurnTracker

Use Node 22 (22.12 or later) and Python 3.12 to match CI. Run `npm ci` then `npm run dev`. See [Quick start](README.md#quick-start) for Pages Functions and credentials.

## Local checks

| Command                                      | Coverage                                                              |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `npm run lint` and `npm run format:check`    | ESLint and Prettier                                                   |
| `npm run typecheck` and `npm run check:dead` | Application, Functions and unused code                                |
| `npm test` and `npm run test:python`         | Unit tests, pipeline failures and the Python-to-Node dataset contract |
| `npm run validate:data`                      | Published datasets and cross-file consistency                         |
| `npm run check:secrets`                      | Staged credential files and known token patterns                      |
| `npm run build && npm run verify:worker`     | Static export and MapLibre worker                                     |
| `npm run test:browser`                       | Offline Chromium tests against the latest export                      |

Install Chromium once with `npx playwright install chromium --only-shell`. Rebuild after UI changes. Use the npm build commands so the worker is copied before export. Husky checks staged credentials and formats on commit, then typechecks and builds on push.

Keep each PR focused on one change. Include a regression test for fixes. Never commit credentials, even if the pattern checks pass.

## Editorial and design review

- Follow [CuratedFire](src/features/fires/data/curated-fires.ts). Verify confirmed incidents against major reporting outlets and capacity against public disclosures, EIA or IEA data. Write original, factual, neutral summaries. Explain strategic importance, supply-chain role and uncertainty.
- Keep oil production, transit, storage and gas units separate. The oil baseline is about 100 million barrels per day. Distinguish possible disruption from confirmed outages and recovery. Cite research for emissions factors and fuel assumptions.
- Follow the [accounting policy](README.md#casualty-accounting). Review ambiguous locations and corrections. Explain changes to historical totals. Label automatic headlines, model results, effective dates and editorial scenarios so readers can judge their limits.
- Keep sourced personal accounts separate from registry counts. Preserve unknown details. Never invent identities or biographies. Only link submissions to reliable, stable identifiers. Leave ambiguous older submissions unassigned.
- Use Tailwind and the existing shadcn components. Review mobile layouts, keyboard and screen-reader use, reduced motion, back navigation and visibility of source and uncertainty labels. Preserve list virtualization and request deduplication.

## Dataset releases

Start from the latest target-branch snapshots. Standalone update scripts read the process environment and can rewrite tracked data. Run trial migrations in isolation and mock external submissions.

Deploy a reader compatible with both formats first. Generate the versioned batch, validate it and compare historical dates before publishing related artifacts together. Review unexpected differences and retain the previous compatible batch for rollback. Keep unsupported personal details and simulated observations hidden during rollback.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
