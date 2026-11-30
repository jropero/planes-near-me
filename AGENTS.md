# Planes Near Me

Text-only nearby-aircraft PWA. React 19 + TypeScript on Vite+ (`vp`), installable, Windows Phone “Metro” look (copied shell from `basel-transit`). Sibling of `basel-transit` and `madrid-transit`. For setup and deployment, see [README.md](README.md).

## Commands

- `vp dev`: dev server at http://localhost:5173/p/ (base is `/p/`).
- `vp run build`: `tsc` + production build. Run after every change; there is no test runner.
- `pnpm typecheck`: `tsc --noEmit`. `vp lint`: Oxlint with type-aware checks and SonarJS rules (cognitive complexity max 6, no nested ternaries, duplicate strings threshold 10) configured in `vite.config.ts`. `pnpm lint:css`: stylelint. `vp fmt` / `vp fmt --check`: Oxfmt, single quotes, 96 columns.
- Pre-commit hook runs `vp staged` (lint/format staged TS, stylelint staged CSS). Node ≥ 22.22 (`.node-version` pins 26.12.1). Package manager: pnpm. No new runtime dependencies for things a few lines can do.

## Layout

- `src/planes.ts`: everything shared. `Coords` / `Plane` / `PlaneMeta` / `Snapshot` types, radius and preference parsers, great-circle `distanceKm` and `bearing`, `parsePlanes` (adsb.lol JSON), `sortPlanes`, metric/aviation formatters, adsbdb and hexdb metadata attempts (combined, callsign, hex/reg, hex aircraft, hexdb routes and current-operator-code fallback), cached metadata map, last-known snapshot (`loadSnapshot` / `saveSnapshot`), list headline fallback (`headlineFor`), and the text-only FlightRadar24 / adsb.lol / Swiss register / registration-search link builders. New maths or parsing logic gets an inline `console.assert` self-check.
- `src/usePlanes.ts`: the data hook. Auto-geolocation on mount, `locate(true)` for the near-me button, 60 s refresh while visible (`REFRESH_MS` in `RefreshBar.tsx`), immediate refresh on visibility/online events, stale snapshot fallback with `withCoords` (distances recomputed for the current position), and background metadata enrichment of 16 uncached planes per refresh (the queue rotates) plus immediate lookup for a tapped row. `checked` marks a finished lookup even when neither source has a record; cached rows are retried when a callsign appears or changes.
- `src/Planes.tsx`: planes pane. Refresh countdown, app bar (refresh + near me), by-distance / by-altitude / by-callsign switch, offline banner, expandable rows and details with external links (Swiss register for `4B0000`-`4B7FFF` or `HB-` airframes, registration web search otherwise). Interactive elements are real `<button>`s with `aria-*` state; don't put `<div>`s inside buttons.
- `src/Settings.tsx`: position, radius, units, theme, accent and attribution.
- `src/App.tsx`: two-view swipe pivot (`planes | settings`) with looping headers via `usePivot` / `PivotHeader`, one history entry for the pivot and system back returning to planes. `App` owns `usePlanes(true)` so both panes share the same data.
- `src/AppBar.tsx` (bottom app bar), `src/RefreshBar.tsx` (countdown/dots), `src/accent.ts` (20 Windows Phone colours), `src/theme.ts` (auto / light / dark), `src/motion.ts` (tilt), `src/icons.tsx` (vendored Fluent UI icons, MIT, see `src/icons.LICENSE.txt`): from `basel-transit`; don't add an icon package.
- `src/storage.ts`: `loadJson` / `saveJson` with the `planes:` prefix and try/catch (private mode and quota failures are not fatal). All localStorage access goes through them.
- `src/index.css`: only stylesheet, plain CSS, no framework. Same Metro tokens/layout as `basel-transit`, with plane-specific rules at the end. Fonts are `/p/fonts/...`.
- `public/sw.js`: production-only offline shell for `/p/`; ignores `rt.php` and cross-origin requests. The last-known list is cached in `localStorage`, not in the service worker.
- `public/manifest.webmanifest`, `public/icon.svg`, `public/icon-*.png`, `public/apple-touch-icon.png`: PWA assets, absolute `/p/...` paths.
- `.github/workflows/deploy.yml`: builds, runs `php -l dist/rt.php`, checks `/p/` paths, then rsyncs `dist/` to `DEPLOY_PATH` (must end in `/p`) over SSH with a pinned host key. No secrets are injected into the bundle.

## Data sources and proxy

- `api.adsb.lol/v2/lat/<lat>/lon/<lon>/dist/<nm>`: keyless positions (JSON `ac` array with `hex`, `flight`, `r`, `t`, `alt_baro`, `gs`, `track`, `baro_rate`, `squawk`, `lat`, `lon`, `seen`). No CORS header, so the browser always calls our `rt.php`. Anonymous quota: 500 requests/day/IP, so the client asks for a 60 s refresh but the proxy caches 5 minutes. Licence: ODbL 1.0; the exact attribution notice is in `Planes.tsx`, `Settings.tsx` and README. Requests are rounded to ~1 km and carry no key or identifier; adsb.lol says keyless logs are deleted after a year.
- `api.adsbdb.com/v0/aircraft/<hex-or-reg>?callsign=<callsign>` and `/v0/callsign/<callsign>`: hexdb's route comes first (fresher in a 100 km comparison), then the combined lookup and the standalone callsign lookup; a route is only accepted if the aircraft's position and track fit its airports (`routeFits`), and the adsbdb airline is kept even when its route is rejected. After that the standalone callsign lookup (some flights have a route but an unknown airframe), then hex/registration without a callsign. `hexdb.io/api/v2/aircraft/<HEX>` and `/v2/routes/<CALLSIGN>` fill what adsbdb misses, including its operator flag when adsbdb only knows a leasing trust; hexdb has no key and covers some hexes adsbdb does not, but coverage is incomplete. If a route is still missing, rebuild the flight number with the airframe's flag code (`registered_owner_operator_flag_code` or `operator_flag_code`) and retry. Each row stops once it has both aircraft and route. 404 JSON is a completed lookup, cached 24 h; `PlaneMeta.version` bumps when this strategy changes so old empty client caches are retried. The details show the route's source (`PlaneMeta.routeSource`), tile colours in the list by route source (hexdb blue, adsbdb amber, no route grey, lookup pending dark outline; `routeState`), a `data from` row (`PlaneMeta.sources`) and `no scheduled route` when a finished lookup found none (ambulance/charter callsigns such as `AMB…` are in no keyless database). Best effort: a failed lookup must never break the plane list.
- `public/rt.php`: whitelist proxy (`f=planes` and `f=meta` with `kind=call|hex|aircraft|hexdb|route`). Validates lat/lon/dist and metadata query patterns; no arbitrary URL is reachable. Stale-while-revalidate (`X-Data-Age`, `fastcgi_finish_request` / `litespeed_finish_request`, one lock per cache file), state in `__DIR__/../../cache/planes` (outside the webroot, 0700, system temp as fallback), atomic writes, per-IP rate limit (hash of IP+minute), per-minute budgets (12 positions, 90 metadata), a 420/day positions budget, and a 5-minute negative cache for metadata failures. Both sources' 404 JSON answers are cached as completed lookups. The metadata attribution header names adsbdb, hexdb and its data suppliers. No API key or credentials anywhere.
- Dev: `vite.config.ts` proxies `/p/rt.php?f=planes&...` to adsb.lol, `f=meta&kind=call|hex|aircraft` to adsbdb.com and `f=meta&kind=hexdb|route` to hexdb.io with the same validation. The PHP file is not executed by the dev server.

## Rules

- Keep it small and text-only: no map library, no charts, no new framework, no API key.
- Wrap localStorage access in try/catch with `loadJson` / `saveJson`. Keys are prefixed `planes:`.
- New parsing or maths logic gets an inline `console.assert` self-check (see `planes.ts`).
- Interactive elements are real `<button>`s with `aria-*` state.
- Keep `/p/` absolute in HTML, CSS, manifest and service worker; check the paths after any shell change.
- Never send precise GPS coordinates upstream: `rt.php` and the dev proxy round to 2 decimals (~1 km) before calling adsb.lol. No key, account or personal identifier is sent.
- Keep the ODbL 4.3 notice visible in the planes footer and Settings, and reuse `ADSB_HOME` / `ODBL_LICENSE` / `ADSBDB_HOME` / `HEXDB_HOME` from `planes.ts` rather than duplicating the URLs.
