# planes-near-me

A text-only “planes near me” PWA. React 19 + TypeScript on [Vite+](https://viteplus.dev), with a Windows Phone “Metro” look borrowed from `basel-transit`. It finds your position, lists nearby aircraft with flight details, and refreshes every 60 seconds. No map, no charts. Live positions come from [adsb.lol](https://www.adsb.lol/) (ODbL 1.0) through a tiny PHP proxy, like `madrid-transit/public/rt.php`.

## Features

- **Automatic location** on first load, plus a **near me** button in the bottom app bar (and in Settings) to retry.
- **Text list** of aircraft in a 10 / 25 / 50 / 100 km radius, ordered by distance, altitude or callsign. Each row shows callsign, airline/route or registration, distance, bearing and altitude (raw ICAO types are only a last resort).
- **Full details** on tap: airline, route, operator, country, aircraft type, registration, ICAO 24-bit hex, altitude, ground speed, track, climb rate, squawk, exact position, last seen and state. Tapping a row fetches its metadata straight away, even in a 100 km list. Links open FlightRadar24, adsb.lol, the Swiss aviation register for Swiss airframes, and a registration web search for other registrations in a new tab (nothing map-like is rendered in the app).
- **Units switch** in Settings: metric (km, m, km/h, m/s) or aviation (nm, ft, kt, ft/min), remembered across reloads.
- **Metro UI**: an endless pivot between `planes` and `settings`: swipe either way (from the list or the big titles), the titles follow your finger, and the new view's content arrives a beat after its title; bottom app bar with round Fluent icons, tilt on press, turnstile transition, 20 Windows Phone accent colours, theme auto / light / dark. Selawik font and vendored Fluent icons.
- **60 s refresh** with a thin countdown bar at the top edge; refresh runs only while the planes pane is visible, and immediately when the page becomes visible again or the network returns.
- **Offline**: the PWA shell is cached by the service worker; the last-known plane list is cached in `localStorage`, recomputed against the current position and clearly marked as stale. Settings, units and radius survive reloads.
- **Installable**: `Add to Home Screen`, dark or light mode.

Notes for coding agents are in [AGENTS.md](AGENTS.md).

## Development

No API key or `.env` is needed. Run `pnpm install` then `pnpm dev`; the app is served at http://localhost:5173/p/. The dev server proxies `/p/rt.php` to adsb.lol, adsbdb.com and hexdb.io so the client code is identical in development and production. `pnpm typecheck`, `pnpm lint`, `pnpm lint:css` and `pnpm run build` run the same checks as the other apps.

## Deployment

Deployed at https://ekult.co.uk/p/.

- `vite.config.ts` sets the absolute base `base: '/p/'`. Relative paths break the PWA manifest scope and icon resolution.
- Copy the **entire** `dist/` output — including `rt.php` — into the server's `/p/` directory. `index.html`, `manifest.webmanifest`, `sw.js` and the CSS use absolute `/p/...` paths.
- `public/rt.php` is the only server-side code. It whitelists three upstreams, validates every input, rounds coordinates to ~1 km before calling adsb.lol, caches positions for 5 minutes per cell and metadata for 24 hours, serves stale copies while refreshing (`X-Data-Age`, `X-Data-Attribution`), and limits abuse (per-IP rate limit, per-minute budgets, a daily budget of 420 positions calls). Metadata uses adsbdb's combined `aircraft/<hex-or-reg>?callsign=<call>` lookup, then its standalone callsign endpoint (some flights have a route but no aircraft record), then hex/registration without a callsign. hexdb.io fills missing aircraft details by 6-digit hex and missing routes by callsign; if the route is still missing, it rebuilds the flight number with the airframe's current operator flag and retries. A row stops as soon as it has both aircraft and route, so most lookups cost one request. Enrichment runs 16 planes per refresh and prioritises the row you tap; a metadata cache version bump clears empty entries written by older lookup strategies. Its state lives in `domains/<site>/cache/planes`, outside the webroot. Create that directory writable by the web user (mode 0700) if the parent is not writable; otherwise it falls back to the system temp directory.
- **No secrets.** adsb.lol is used on the anonymous tier (500 requests/day/IP). With a 5-minute cache, one client refreshing every 60 s needs at most ~290 upstream calls a day; the daily budget leaves headroom. Do not remove the cache or add users without revisiting the quota. If you get a key later, the free tier gives 1,000/day and a feeder key 7,200/day.
- The GitHub Actions workflow builds, lints `rt.php`, checks the `/p/` paths and deploys over SSH on every push to `main` and on demand (`gh workflow run deploy.yml`). It refuses a `DEPLOY_PATH` that does not end in `/p`. One-time setup: add the deploy key in hPanel → Advanced → SSH Access and set secrets `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `SSH_KEY`, variable `SSH_HOST_FP` (ED25519 SHA256 fingerprint) and variable `DEPLOY_PATH` (`/home/<user>/domains/ekult.co.uk/public_html/p`). The key and host values can be the same as for `basel-transit` / `madrid-transit`.

## Licence, attribution and privacy

The app publicly displays aircraft data obtained from adsb.lol, so it carries the ODbL notice in both the list footer and Settings, and here:

> Contains information from [adsb.lol](https://www.adsb.lol/), which is made available here under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1.0/).

The JSON answers are cached verbatim in `rt.php`; the app does not build or redistribute an adapted database, so ODbL share-alike does not add any licence to this source code. If that ever changes, the adapted data must stay under ODbL. The proxy also returns the notice in an `X-Data-Attribution` header.

adsb.lol data is provided “as is”, with no warranty of accuracy, timeliness, completeness or availability. We use the anonymous tier (500 requests/day/IP, no key, daily window 00:00 UTC); the proxy’s 420/day upstream budget and 5-minute cache keep us under it. We do not send data to their feed endpoints, so their CC0 contribution terms do not apply. See the [API terms](https://www.adsb.lol/docs/open-data/api) and [privacy/licence page](https://www.adsb.lol/docs/privacy-license).

The browser sends your position to our proxy, which rounds it to about 1 km before calling adsb.lol and sends no key, account or identifier. adsb.lol says keyless requests are deleted after a year; your precise position is not forwarded. Your position, last-known list and preferences are stored only in this browser’s `localStorage`.

Other sources: airline, route and aircraft details from [adsbdb.com](https://www.adsbdb.com/) and [hexdb.io](https://hexdb.io/) (data courtesy PlaneBase/PlanePlotter, Jim Mason, Steve Hibberd, ip2location and Airport-Data); Swiss airframes link to the [Swiss aviation register](https://swisscarinfo.ch/en/aviation/search); aircraft links to [FlightRadar24](https://www.flightradar24.com/); typeface Selawik (SIL OFL); icons Fluent UI System Icons (MIT), see `src/icons.LICENSE.txt`.
