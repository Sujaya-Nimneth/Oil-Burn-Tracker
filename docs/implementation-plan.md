# OilBurnTracker implementation plan

Reviewed 15 December 2026 on `testing-main` at `398bd7c`. The local `origin/main` reference at `b41d5dc` has 43 additional commits affecting generated data only. Examples use the checkout unless a comparison is specified. All figures below describe software outputs. The review did not verify the underlying news, registry or market reports.

**Recommendation — changes required.** Start with the fire feed and the memorial. Both can show generated details as observations. Ship the small display fixes immediately, then change how the datasets are built. Keep the existing static export, Pages Functions and virtualized lists.

## Delivery order

| Priority | Work                                                           | Dependency                                                       |
| -------- | -------------------------------------------------------------- | ---------------------------------------------------------------- |
| P0       | 1. Preserve zero detections and disclose the source            | First change, independent                                        |
| P0       | 2. Remove unsupported memorial details and unstable references | Start with the display change, coordinate the data change with 3 |
| P0       | 3. Correct regional attribution and preserve registry history  | Add fixtures before changing totals                              |
| P0       | 4. Stop failed updates from reporting success                  | Ship before publishing regenerated datasets                      |
| P1       | 5. Show partial data and support retries                       | Use the source states from 1 and 3                               |
| P1       | 6. Reconcile emissions and disruption figures                  | Use the validated records from 1                                 |
| P1       | 7. Make timeline search and totals independent of navigation   | Build on 5                                                       |
| P1       | 8. Stabilize historical estimates and label assumptions        | Coordinate with 3 and 6                                          |
| P1       | 9. Fix the alternate Pages build                               | Independent, small change                                        |
| P2       | 10. Improve keyboard access, date controls and loading cost    | Can ship separately                                              |

Each item is a proposed pull request or a short sequence of related ones. Add the regression case in the same change as the fix. Refresh the generated data baseline from the target branch before implementation so a code change cannot replace newer snapshots with the older checkout.

## P0 — Correct what readers see and what the pipeline publishes

### 1. Preserve a successful empty fire response

**Reproduced.** A mocked successful FIRMS response with zero features caused a second request and populated the store with 15 simulated points. Both reviewed snapshots have `fallback: true`. The [client](../src/features/map/hooks/use-fire-data.ts#L56) treats zero as failure and calls a saved real snapshot live. The [snapshot writer](../scripts/fetch-firms-snapshot.js#L315) also skips valid empty results. The [function](../functions/api/firms.ts#L107) can return HTTP 200 with an error in metadata.

- Accept a valid empty collection and cache it for the normal refresh interval. Check response shape and error metadata separately. Distinguish a header-only CSV from rows that all failed parsing.
- Keep simulated data in an explicit demo fixture. Refuse legacy simulated snapshots in production. On failure, show a dated last successful observation or an unavailable state. Preserve a genuine zero in the snapshot writer.
- Show source, observation period and last successful refresh on Overview, Fires and Timeline. Keep capacity estimates separate from observations. Share parser fixtures between the function and updater.

**Done when** a valid zero makes one request, no simulated point affects production totals, and tests cover missing configuration, malformed data, stale snapshots, failed refresh and recovery.

### 2. Make memorial entries traceable

**Verified.** The [builder](../scripts/build-memorial-data.py#L122) expands aggregate counts into 6,718 rows with generated demographics in this checkout. The [memorial page](../src/app/dashboard/lost/page.tsx#L197) assigns template biographies to dataset rows and displays dates without distinguishing report dates from dates of death. The [submission](../functions/api/memorial/submit.ts#L196) references the row number. Between the two snapshots, 3,993 row numbers pointed to different combinations of age, sex, region or date. Two changed region.

- First remove generated personal statements and suppress unsupported ages and dates. Keep sourced stories separate from aggregate counts. Describe the collection and the selected-date ledger separately. Update the [entry notice](../src/components/layout/site-agreement.tsx#L86) and methodology.
- Split individual records and regional aggregates in the export. Preserve unknown values. Use stable, opaque record IDs where the source allows reliable matching. Otherwise offer a general submission only.
- Use the ID and dataset version for submissions and reading progress. Treat old numbers as historical positions. Leave older submissions unassigned if their original record cannot be established.

**Done when** inserting an earlier record preserves existing links, aggregate-only records cannot receive person-specific submissions, and a mocked submission contains the intended reference. No public issue needs to be created during tests.

### 3. Correct the casualty ledger and preserve coverage history

**Reproduced.** The [regional resolver](../src/features/timeline/data/conflict-events.ts#L4605) puts seven October 7 entries totaling 1,139 under Gaza, although the repository identifies those events as attacks in Israel. The [country summary](../src/features/fires/data/curated-fires.ts#L990) puts the same Sderot entry under Saudi Arabia. Both rely on overlapping coordinate boxes.

**Reproduced.** The [West Bank importer](../scripts/build-memorial-data.py#L133) converted cumulative reports `500, 505, missing, 508` into 1,013 rows and `500, 505, 503, 508` into 510. The [anchor builder](../scripts/build-memorial-data.py#L298) dates all 72,835 Gaza records using the last known date despite 12,507 undated rows. Replacing the sole West Bank anchor with a newer one lowered the app's documented total for November 1 by 976 because the earlier anchor disappeared.

- Give curated casualty records a reviewed region independent of the map pin. Share the attribution rules across summaries. Keep ambiguous locations unassigned. Remove responsibility guesses based solely on coordinates.
- Store validated cumulative observations by region and coverage date. Sort and deduplicate reports, preserve missing values and handle revisions explicitly. Derive coverage from source metadata. Never infer it from generated dates.
- In the [ledger](../src/features/timeline/data/conflict-events.ts#L4769), select the latest eligible observation at the requested date. Backfill only from traceable historical snapshots. Preserve the documented floor policy and flag corrections for review.
- The [daily model](../scripts/daily-stats-update.js#L343) emits a single multi-region estimate. Show it separately wherever overlap with documented counts cannot be excluded. Only add estimates for demonstrably uncovered periods and regions. Show the split directly, including on mobile.

**Done when** fixtures for October 7 return 1,139 for Israel and 230 for Gaza, both cumulative sequences reconcile to 508, and adding a later observation leaves earlier dates unchanged absent an explicit revision. Test before, on and after each coverage boundary. Reconcile every changed headline total to a documented reason before release.

### 4. Make scheduled updates fail visibly and preserve prior data

**Reproduced.** In isolated directories, forcing an output write to fail made [headlines](../scripts/headline-monitor.js#L1006), [daily statistics](../scripts/daily-stats-update.js#L468) and [fire snapshots](../scripts/fetch-firms-snapshot.js#L379) log errors and exit with code 0. The [workflow alert](../.github/workflows/auto-update.yml#L126) depends on a failed step. [Unreadable headline history](../scripts/headline-monitor.js#L717) also becomes an empty array.

- Set a nonzero exit code on fatal errors. Distinguish optional feed failures, a successful run with no new items and a failed refresh. Report the last successful update per source.
- Validate existing files before modifying them. Stage outputs in temporary files, validate the complete batch, and publish related artifacts together. Advance the seen-headline list only after successful publication.
- Add offline subprocess tests, Python fixture tests and cross-file checks to CI and both update workflows before any commit. Check dates, counts, unique IDs, archive overlap and matching dataset versions.

**Done when** a failed write, corrupt history or failed required source blocks the affected publication and leaves the previous valid batch intact. A genuine no-change run succeeds. Exercise failure handling locally without pushing or sending alerts.

## P1 — Make results consistent and recoverable

### 5. Show partial loads and retry missing datasets

**Reproduced.** Returning HTTP 503 for daily estimates lowered the November 21 headline from 114,436 to 99,247. Failing only the registry request lowered it to 95,435. In both cases the [store](../src/stores/events-store.ts#L171) reported `ready`, cleared the error and skipped a second load.

Track status, version, timestamp and errors per dataset. Validate individual records at the boundary. Keep successful sources available, mark affected figures incomplete and retry failed sources on demand. Refresh long-lived sessions on a bounded interval or return to the tab. Replace the prior source on refresh so deleted or corrected records do not accumulate.

**Done when** one failed source produces a visible warning, retry restores the original result without duplicate events, and concurrent mounts share requests. Test malformed JSON, invalid rows, offline recovery and archive loading during a retry.

### 6. Use one calculation per metric

**Reproduced.** With the bundled fixture and November 28 selected, the [overview header](../src/features/overview/components/hero-pills.tsx#L29) calculated a satellite subtotal of 37,163.77 tonnes of CO₂ per day. The [detail panel](../src/features/overview/components/deep-dive-panel.tsx#L269) calculated 47,810.83. The panel and the [map](../src/features/map/components/fire-map.tsx#L1094) include expired detections whenever another detection at the same facility qualifies.

- Filter individual observations once by source and UTC date, then compute counts and subtotals from that exact set. Separate the observation freshness window from the day used for a daily rate. Exclude future observations from historical views. Label the regional chart's scope when it includes unmatched detections.
- Separate mentions, confirmed outages and recovery updates. A [partial repair entry](../src/features/timeline/data/conflict-events.ts#L4404) alone currently adds the facility's entire capacity to [offline production](../src/features/fires/data/curated-fires.ts#L741). The [damage panel](../src/features/overview/components/sections/infrastructure-section.tsx#L93) sums capacity shares across different products while the supply panel divides oil throughput by a single oil baseline. Use consistent units, show unknown losses explicitly and keep potentially affected capacity separate.

**Done when** mixed-date observations at one facility agree across all views, and a mention or repair alone adds no confirmed outage. Cover partial recovery, unavailable data and multi-day samples.

### 7. Make full-history search and counts reliable

**Reproduced.** For November 21 the event counter returned 1,131 using the initial data and 2,372 after merging the archive. The [feed](../src/features/timeline/components/event-feed.tsx#L153) filters only loaded rows. A query matching only the archive can display an empty result with nothing to scroll, so the [scroll trigger](../src/features/timeline/components/event-feed.tsx#L299) never runs.

Generate compact, deduplicated daily counts with the event files. Use them for totals and rolling windows regardless of which cards have loaded. Request the archive on a committed search or explicit full-history action. Show progress and retry before declaring no matches. Preserve the visible event by ID during a merge.

**Done when** a cold search finds an archive-only fixture, clearing it restores the feed, and returning to a date yields identical counts and scores before and after scrubbing.

### 8. Keep published history reproducible and label estimates

**Reproduced.** With November 21 fixed as the run date, changing only the simulated Brent input from 80 to 120 changed the November 20 household estimate from $99 to $116. The [generator](../scripts/daily-stats-update.js#L187) blends today's quote backward. Its [moving checkpoint window](../scripts/daily-stats-update.js#L167) also removes earlier daily observations as they age.

- Save dated inputs and daily values, then derive compact summaries separately. Record model versions and intentional revisions. Show the effective date and source on [Impact](../src/app/dashboard/impact/page.tsx#L61) and Overview.
- Present the [weighted recession score](../src/features/overview/lib/recession-score.ts#L40) and [scenario rules](../src/features/overview/lib/predictions.ts#L61) as editorial indicators unless probability calibration is documented. Label scaled role counts and generated cost entries where they appear.
- Distinguish automatically collected headlines from reviewed events. [Outlet matching](../scripts/headline-monitor.js#L653) currently accepts a missing outlet when the headline mentions a trusted name. Require a recognized publisher for automatic publication and keep uncertain matches in drafts. Require distinct shared terms for related videos and omit weak matches.

**Done when** rerunning with tomorrow's inputs leaves finalized earlier dates unchanged, a documented correction is traceable, and a headline mentioning an outlet cannot establish its own publisher.

### 9. Make both static builds ship the map worker

**Reproduced.** In clean exports, `npm run build` included the worker. [`npm run pages:build`](../package.json#L25) succeeded without it because it bypasses `prebuild`. The [map](../src/features/map/components/fire-map.tsx#L19) always requests that file. The existing deployment workflow uses the working command.

Delegate `pages:build` to `npm run build`. In CI compare the exported worker to the installed MapLibre worker. Document static-only development versus running Pages Functions locally. Correct the obsolete CARTO label references in the README and About page.

**Done when** both commands export a byte-identical worker from separate clean directories, and a Pages smoke test loads the map with no missing worker request.

## P2 — Improve usability and reduce unnecessary work

### 10. Cover first visits, navigation and mobile use

- The [content notice](../src/components/layout/site-agreement.tsx#L22) disappears when storage reads throw. Its custom modal has no focus management. Use the existing dialog primitive with session-only dismissal when storage is blocked. Add keyboard navigation to the [mobile tabs](../src/features/overview/components/mobile-tabs.tsx#L17).
- The [scrubber](../src/features/timeline/components/timeline-scrubber.tsx#L60) starts at Day 0 and [Overview](../src/features/overview/components/deep-dive-panel.tsx#L107) starts at Day 1. Share a UTC day helper and position year labels by date. Show the selected date and a return-to-today action on pages inheriting a historical selection.
- The [dashboard layout](../src/app/dashboard/layout.tsx#L28) loads all timeline files even on About. The recent headline file alone is 1.61 MB uncompressed at the newer reference. Separate date initialization from dataset loading and request only what each route uses.

**Done when** keyboard-only and storage-blocked users can dismiss the notice, focus returns predictably, both views agree on the first two days, and a direct About visit makes no timeline data requests. Verify narrow screens, reduced motion and back navigation.

## Verification and rollout

**Baseline.** A clean Node 22.24.0 install passed all 124 tests in 15 files, lint, both TypeScript projects, formatting and the standard static export. The same checks passed with the locally installed Node 24 dependencies. The additional reproductions used temporary copies, mocked network responses and local data. The live deployment, external services and browser behavior were outside this review.

1. Preserve the existing request deduplication, archive race tests, virtualized rendering and atomic file replacement in the Python builder. Extract pure selectors and injectable clock and fetch dependencies as the affected code changes. The current [ledger](../src/features/timeline/data/conflict-events.ts#L4647) combines attribution, totals and reconciliation in one function with measured cyclomatic complexity of 47.
2. Run `npm ci`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run format:check` and `npm run build`. Add Python and process-level fixture tests to CI. Add browser smoke tests with simulated services for the feed, map, filters, memorial and submission flow.
3. For data migrations, deploy a reader that understands both formats first. Generate versioned artifacts in a dry run, compare historical dates and review unexpected differences. Switch readers to the validated dataset together. Retain the previous compatible batch for rollback. If it contains simulated or unsupported details, keep those fields hidden.
