# OilBurnTracker

[![CI](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/ci.yml)
[![Data pipeline](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/auto-update.yml/badge.svg)](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/auto-update.yml)
[![Memorial sync](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/update-memorial.yml/badge.svg)](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker/actions/workflows/update-memorial.yml)

OilBurnTracker is an open-source dashboard for exploring how conflict affects energy infrastructure and people. No login is required. Browse the event feed, explore the satellite map, or select a historical date to compare reported damage, emissions estimates, household costs and casualty figures.

## Reading the data

- **Reporting.** [Curated events](src/features/timeline/data/conflict-events.ts) and [facility records](src/features/fires/data/curated-fires.ts) link to their sources. Automated headlines have a separate review status.
- **Observations.** The map uses NASA FIRMS VIIRS detections. Check the source and refresh time. A successful observation with zero detections is different from an unavailable feed.
- **Estimates.** The [emissions model](src/features/emissions/utils/emissions-model.ts) converts fire radiative power to estimated CO₂. Capacity-based estimates are separate. [Daily telemetry](scripts/daily-stats-update.js) models gaps in casualty and market reporting.
- **Editorial indicators.** The [Peril Index](src/lib/peril-score.ts) weights nuclear risk at 40%, supply disruption at 35% and escalation at 25%. The weights and historical comparisons reflect editorial judgment.

### Casualty accounting

The [ledger](src/features/timeline/lib/casualty-ledger.ts) separates documented deaths from estimates for the selected date.

1. For Gaza, the West Bank, Lebanon and Israel, use the higher of the sourced event total and the latest eligible cumulative registry count. Never add the two. Other regions rely on reported events for documented totals.
2. Exclude undated registry records from dated totals. Exclude modeled deaths where registry coverage could overlap. Show those exclusions separately.
3. Prefer a reviewed region, then an explicit country, then a facility's country. Use [geographic fallback rules](src/features/timeline/lib/theater-attribution.ts) only where those fields are absent or unresolved. Location alone cannot establish responsibility.

The [memorial](scripts/build-memorial-data.py) covers the registry collection, which can differ from a historical ledger total. A list update date does not establish a date of death. Direct corrections to the cited registry or reporting source first.

## Quick start

Use Node 22 and npm. For the static dashboard at http://localhost:3000, run the following from the repository root.

```sh
npm ci
npm run dev
```

Static development uses bundled data and has no Pages Functions. To run the live proxy and submission endpoint locally, copy [.env.example](.env.example) to `.dev.vars` and fill in the necessary values.

```sh
npm run build
npx wrangler pages dev out
```

Get a [NASA FIRMS key](https://firms.modaps.eosdis.nasa.gov/api/area/) for live observations. Leave `GITHUB_TOKEN` empty unless intentionally testing real submissions, which can create public issues. The [automated browser tests](CONTRIBUTING.md) mock both services.

## Architecture

Next.js exports the React dashboard to `out/`. MapLibre renders the map, Recharts renders charts and Zustand manages client state. Cloudflare Pages serves the export alongside the proxy and submission handlers in `functions/api/`.

## Data Sources

| Source                         | What                                            | Frequency      | License                 |
| ------------------------------ | ----------------------------------------------- | -------------- | ----------------------- |
| NASA FIRMS                     | VIIRS satellite fire detections                 | ~3 hours       | Public domain (US Gov)  |
| ESRI World Imagery             | Satellite basemap tiles                         | Continuous     | Free for non-commercial |
| AWS Terrain Tiles              | Elevation/DEM for 3D terrain                    | Continuous     | Public domain           |
| Esri World Boundaries & Places | Map place & boundary labels                     | Continuous     | Esri Attribution        |
| OpenFreeMap                    | Map glyph fonts                                 | Continuous     | Open source             |
| Curated Database               | Facility data, attack dates, strategic analysis | Manual updates | MIT (this repo)         |
| News Sources                   | Attack confirmations, damage reports            | As reported    | Linked, not reproduced  |

## Legal & Disclaimers

### License

This software is released under the **MIT License**. See [LICENSE](LICENSE).

### Data Accuracy

- Facility data is compiled from **publicly available news reports** and **open-source intelligence**. Each confirmed strike includes a link to its source.
- Satellite fire detections come from NASA FIRMS, a US government public domain dataset.
- CO2 emissions estimates use rough FRP-to-CO2 multipliers and are **for awareness only, not scientific measurements**.
- Facility capacities and storage figures are sourced from public corporate disclosures, EIA data, and news reports.
- This tool does **not** contain classified, proprietary, or restricted information.

### Fair Use & News Sources

- News source URLs are linked (not copied) for attribution and verification.
- No copyrighted article text is reproduced in this project.
- Facility descriptions are original summaries written for this project.
- This constitutes fair use for purposes of public interest reporting and analysis.

### Not Affiliated

OilBurnTracker is **not affiliated** with NASA, any government agency, energy company, or news organization. It is an independent open-source project created and maintained by **Sujaya Nimneth**.

### Limitation of Liability

This tool is provided for **informational and educational purposes only**. It should not be used as the sole basis for investment, military, or policy decisions. The author makes no warranty about the accuracy, completeness, or timeliness of any data presented.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the local checks, editorial standards and dataset release procedure.

## Deploying to Cloudflare Pages

For the Git integration, choose framework preset **None**, build command `npm run build` and output directory `out`. Leave the deploy command empty. If Pages suggests OpenNext or `wrangler deploy`, check the preset and clear the deploy command.

Set `FIRMS_MAP_KEY` in Pages for the proxy and separately in GitHub Actions for scheduled snapshots. The submission Function uses a Pages `GITHUB_TOKEN` with permission to create repository issues.

The optional [deployment workflow](.github/workflows/deploy.yml) uses `CLOUDFLARE_API_TOKEN` with Pages edit permission and `CLOUDFLARE_ACCOUNT_ID` from GitHub Actions secrets. It deploys on pushes to main, after successful scheduled updates, or by manual dispatch.

For a static-only preview, run `npm run build` then `npx serve out`. The export needs a static server with extensionless HTML routes. Use Wrangler for `/api/*`.

## Author & Credits

Created and maintained by **[Sujaya Nimneth](https://github.com/Sujaya-Nimneth/Oil-Burn-Tracker)**.

Built with data from NASA FIRMS, ESRI, AWS Open Data, and OpenFreeMap. News sourced from Bloomberg, Reuters, Al Jazeera, Washington Post, CNBC, Axios, Euronews, Business Today, and Middle East Eye.
