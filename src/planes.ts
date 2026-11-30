// Pure parsing, maths and formatting for the planes list, plus the small client for rt.php.
import { loadJson, saveJson } from './storage.ts';

export type Coords = { lat: number; lon: number };
export type Units = 'metric' | 'aviation';
export type SortMode = 'distance' | 'altitude' | 'callsign';

export type Plane = {
  hex: string;
  callsign: string;
  registration: string;
  type: string;
  lat: number;
  lon: number;
  distanceKm: number;
  bearing: number;
  altitudeFt: number | null;
  groundSpeedKt: number | null;
  track: number | null;
  verticalFpm: number | null;
  squawk: string;
  seen: number;
  onGround: boolean;
  alert: boolean;
};

// Bump when the lookup strategy changes so old client caches are retried.
export const META_VERSION = 16;

export type PlaneMeta = {
  at: number;
  version?: number; // bump when lookup strategy changes so empty old caches are retried
  checked?: boolean; // the lookup completed, even if adsbdb had no record
  callsign?: string;
  airline?: string;
  origin?: string;
  destination?: string;
  aircraft?: string;
  registration?: string;
  operator?: string;
  country?: string;
  routeSource?: string; // service the route came from
  unverified?: boolean; // every route failed the position check; this is the closest one
  otherRoutes?: string[]; // routes other sources gave that differ from the one shown
  sources?: string[]; // services that returned any record for this plane
};

export type Snapshot = { at: number; coords: Coords; radiusKm: number; planes: Plane[] };

export const RADII = [10, 25, 50, 100] as const;
export const parseRadius = (v: unknown): number =>
  typeof v === 'number' && RADII.some(r => r === v) ? v : 25;

export const parseUnits = (v: unknown): Units => (v === 'aviation' ? 'aviation' : 'metric');
export const parseSort = (v: unknown): SortMode =>
  v === 'altitude' || v === 'callsign' ? v : 'distance';

export const validCoords = (v: unknown): Coords | null => {
  const o = record(v);
  if (!o) return null;
  const lat = number(o.lat);
  const lon = number(o.lon);
  return lat !== null && lon !== null ? { lat, lon } : null;
};

const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const number = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const string = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const rad = (deg: number) => (deg * Math.PI) / 180;

// Great-circle distance in km; the feed gives distances in nautical miles, but we always recompute.
export function distanceKm(a: Coords, b: Coords): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Initial course from a to b, 0 = north, clockwise.
export function bearing(a: Coords, b: Coords): number {
  const dLon = rad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export const compass = (deg: number): string => COMPASS[Math.round(deg / 45) % 8];

console.assert(
  Math.abs(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111.195) < 0.1,
  'distanceKm',
);
console.assert(
  Math.abs(bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })) < 0.01 &&
    Math.abs(bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 90) < 0.01,
  'bearing',
);
console.assert(compass(350) === 'N' && compass(90) === 'E' && compass(225) === 'SW', 'compass');

export function parsePlanes(json: unknown, here: Coords): Plane[] {
  const ac = record(json)?.ac;
  if (!Array.isArray(ac)) return [];
  return ac.flatMap((raw: unknown) => {
    const a = record(raw);
    if (!a) return [];
    const lat = number(a.lat);
    const lon = number(a.lon);
    const hex = string(a.hex).toLowerCase();
    if (lat === null || lon === null || hex === '') return [];
    const pos = { lat, lon };
    const baro = a.alt_baro;
    return [
      {
        hex,
        callsign: string(a.flight).toUpperCase(),
        registration: string(a.r).toUpperCase(),
        type: string(a.t).toUpperCase(),
        lat,
        lon,
        distanceKm: distanceKm(here, pos),
        bearing: ((bearing(here, pos) % 360) + 360) % 360,
        altitudeFt: baro === 'ground' ? 0 : number(baro),
        groundSpeedKt: number(a.gs),
        track: number(a.track),
        verticalFpm: number(a.baro_rate),
        squawk: string(a.squawk),
        seen: number(a.seen) ?? 0,
        onGround: baro === 'ground',
        alert: number(a.alert) === 1,
      },
    ];
  });
}

console.assert(
  parsePlanes(
    { ac: [{ hex: '4b1a29', flight: 'EZS27KJ ', lat: 47.5, lon: 7.5, alt_baro: 'ground' }] },
    { lat: 47.5, lon: 7.6 },
  )[0]?.callsign === 'EZS27KJ',
  'parsePlanes',
);

// A cached list was measured from another position: redo the geometry for the current one.
export const withCoords = (list: Plane[], here: Coords): Plane[] =>
  list.map(p => ({
    ...p,
    distanceKm: distanceKm(here, { lat: p.lat, lon: p.lon }),
    bearing: ((bearing(here, { lat: p.lat, lon: p.lon }) % 360) + 360) % 360,
  }));

export function sortPlanes(list: Plane[], mode: SortMode): Plane[] {
  const sorted = [...list];
  if (mode === 'callsign')
    return sorted.sort((a, b) =>
      (a.callsign || a.hex).localeCompare(b.callsign || b.hex, undefined, { numeric: true }),
    );
  if (mode === 'altitude')
    return sorted.sort(
      (a, b) => (b.altitudeFt ?? -1) - (a.altitudeFt ?? -1) || a.distanceKm - b.distanceKm,
    );
  return sorted.sort((a, b) => a.distanceKm - b.distanceKm);
}

export const hhmm = (d: Date) =>
  d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', hour12: false });

const metricDistance = (km: number): string =>
  km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;

export const formatDistance = (km: number, units: Units): string =>
  units === 'aviation' ? `${Math.round(km / 1.852)} nm` : metricDistance(km);

export const formatAltitude = (ft: number | null, units: Units): string => {
  if (ft === null) return '—';
  return units === 'aviation'
    ? `${Math.round(ft).toLocaleString('en-US')} ft`
    : `${Math.round((ft * 0.3048) / 10) * 10} m`;
};

export const formatSpeed = (kt: number | null, units: Units): string => {
  if (kt === null) return '—';
  return units === 'aviation'
    ? `${Math.round(kt)} kt`
    : `${Math.round(kt * 1.852).toLocaleString('en-US')} km/h`;
};

export const formatRate = (fpm: number | null, units: Units): string => {
  if (fpm === null) return '—';
  return units === 'aviation'
    ? `${Math.round(fpm)} ft/min`
    : `${(fpm * 0.00508).toFixed(1)} m/s`;
};

export const formatTrack = (deg: number | null): string =>
  deg === null ? '—' : `${Math.round(deg)}° ${compass(deg)}`;

export const lastSeen = (seconds: number): string =>
  seconds < 2 ? 'live' : `${Math.round(seconds)} s ago`;

console.assert(
  formatAltitude(1000, 'metric') === '300 m' &&
    formatSpeed(100, 'aviation') === '100 kt' &&
    formatRate(0, 'metric') === '0.0 m/s' &&
    formatTrack(90) === '90° E',
  'formatters',
);

const API = `${import.meta.env.BASE_URL}rt.php`;

// Attribution and privacy links are shared by the list footer, settings and the external link.
export const ADSB_HOME = 'https://www.adsb.lol/';
export const ADSB_API_DOCS = 'https://www.adsb.lol/docs/open-data/api';
export const ADSB_PRIVACY = 'https://www.adsb.lol/docs/privacy-license';
export const ODBL_LICENSE = 'https://opendatacommons.org/licenses/odbl/1.0/';
export const ADSBDB_HOME = 'https://www.adsbdb.com/';
export const HEXDB_HOME = 'https://hexdb.io/';
export const REG_SEARCH = 'https://www.google.com/search?q=';
export const SWISS_AVIATION = 'https://swisscarinfo.ch/en/aviation';
export const SWISS_REGISTER = `${SWISS_AVIATION}/search`;

async function getJson(url: string, missingIsEmpty = false): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
    cache: 'no-store',
  });
  // adsbdb and hexdb answer 404 with JSON for "unknown"; that is a completed lookup.
  if (!res.ok && !(missingIsEmpty && res.status === 404)) {
    throw new Error(`proxy HTTP ${res.status}`);
  }
  return res.json();
}

// rt.php rounds the coordinates and validates dist (nautical miles, as adsb.lol expects).
export async function fetchPlanes(here: Coords, radiusKm: number): Promise<Plane[]> {
  const dist = Math.max(1, Math.ceil(radiusKm / 1.852));
  const url = `${API}?f=planes&lat=${here.lat.toFixed(4)}&lon=${here.lon.toFixed(4)}&dist=${dist}`;
  return parsePlanes(await getJson(url), here);
}

const META_KEY = 'meta';
const META_TTL = 24 * 60 * 60 * 1000;

const META_MAX = 1000;

// Drops entries older than META_TTL and keeps at most META_MAX, newest first, so a long-open
// app does not fill the localStorage quota.
export function pruneMetaMap(
  map: Record<string, unknown>,
  now: number,
): Record<string, PlaneMeta> {
  const fresh = Object.entries(map).flatMap(([hex, value]): [string, PlaneMeta][] => {
    const at = number(record(value)?.at);
    return at !== null && now - at < META_TTL ? [[hex, value as PlaneMeta]] : [];
  });
  fresh.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(fresh.slice(0, META_MAX));
}

console.assert(
  Object.keys(
    pruneMetaMap({ a: { at: 0 }, b: { at: META_TTL }, c: 'x' }, META_TTL + 1),
  ).join() === 'b' &&
    Object.keys(
      pruneMetaMap(
        Object.fromEntries(
          Array.from({ length: META_MAX + 5 }, (_, i) => [`h${i}`, { at: i }]),
        ),
        META_MAX + 5,
      ),
    ).length === META_MAX,
  'pruneMetaMap',
);

export function loadMetaMap(): Record<string, PlaneMeta> {
  const raw = record(loadJson<unknown>(META_KEY, {}));
  return raw ? pruneMetaMap(raw, Date.now()) : {};
}

export function saveMetaMap(map: Record<string, PlaneMeta>) {
  saveJson(META_KEY, map);
}

const airport = (v: unknown): string => {
  const a = record(v);
  if (!a) return '';
  const code = string(a.iata_code) || string(a.iata) || string(a.icao_code) || string(a.icao);
  return [code, string(a.municipality) || string(a.name)].filter(Boolean).join(' ');
};

function callMeta(json: unknown): PlaneMeta {
  const route = record(record(record(json)?.response)?.flightroute);
  if (!route) return { at: Date.now() };
  const airline = string(record(route.airline)?.name);
  const origin = airport(route.origin);
  const destination = airport(route.destination);
  return {
    at: Date.now(),
    ...(airline ? { airline } : {}),
    ...(origin ? { origin } : {}),
    ...(destination ? { destination } : {}),
  };
}

function hexMeta(json: unknown): PlaneMeta {
  const aircraft = record(record(record(json)?.response)?.aircraft);
  if (!aircraft) return { at: Date.now() };
  const type = string(aircraft.type);
  const manufacturer = string(aircraft.manufacturer);
  const operator =
    string(aircraft.registered_owner) || string(aircraft.registered_owner_country_name);
  const country = string(aircraft.registered_owner_country_name);
  const registration = string(aircraft.registration).toUpperCase();
  return {
    at: Date.now(),
    ...(type ? { aircraft: [manufacturer, type].filter(Boolean).join(' ') } : {}),
    ...(registration ? { registration } : {}),
    ...(operator ? { operator } : {}),
    ...(country ? { country } : {}),
  };
}

// hexdb uses flat fields and no country name; its data fills the hexes adsbdb does not know.
function hexdbAircraftMeta(json: unknown): PlaneMeta {
  const a = record(json);
  if (!a) return { at: Date.now() };
  const type = string(a.type) || string(a.icao_type_code);
  const manufacturer = string(a.manufacturer);
  const operator = string(a.registered_owner) || string(a.operator_flag_code);
  const registration = string(a.registration).toUpperCase();
  return {
    at: Date.now(),
    ...(type ? { aircraft: [manufacturer, type].filter(Boolean).join(' ') } : {}),
    ...(registration ? { registration } : {}),
    ...(operator ? { operator } : {}),
  };
}

function hexdbRouteMeta(json: unknown): PlaneMeta {
  const route = record(json);
  if (!route) return { at: Date.now() };
  const origin = airport(route.origin);
  const destination = airport(route.destination);
  return {
    at: Date.now(),
    ...(origin ? { origin } : {}),
    ...(destination ? { destination } : {}),
  };
}

type MetaKind = 'aircraft' | 'call' | 'hexdb' | 'route';

async function fetchMeta(kind: MetaKind, q: string, call = ''): Promise<unknown> {
  const extra = call ? `&call=${encodeURIComponent(call)}` : '';
  try {
    return await getJson(`${API}?f=meta&kind=${kind}&q=${encodeURIComponent(q)}${extra}`, true);
  } catch {
    return null;
  }
}

const responseObject = (json: unknown) => record(record(json)?.response);
const hasAdsAircraft = (json: unknown) => record(responseObject(json)?.aircraft) !== null;
const hasAdsRoute = (json: unknown) => record(responseObject(json)?.flightroute) !== null;
const hasAircraft = (json: unknown) =>
  hasAdsAircraft(json) || typeof record(json)?.registration === 'string';
const hasRoute = (json: unknown): boolean =>
  hasAdsRoute(json) ||
  (record(record(json)?.origin) !== null && record(record(json)?.destination) !== null);

const routeMeta = (json: unknown): PlaneMeta =>
  hasAdsRoute(json) ? callMeta(json) : hexdbRouteMeta(json);
const aircraftMeta = (json: unknown): PlaneMeta =>
  hasAdsAircraft(json) ? hexMeta(json) : hexdbAircraftMeta(json);

type FoundMeta = {
  route: unknown;
  routeScore: number;
  seen: unknown[]; // every route answer, chosen or not
  aircraft: unknown;
  altAircraft: unknown;
  airline: unknown; // any adsbdb route answer: its airline holds even when the route is stale
  completed: boolean;
  routeFailed: boolean; // the preferred route source did not answer: retry next refresh
};

const parsed = (
  json: unknown,
  check: (v: unknown) => boolean,
  parse: (v: unknown) => PlaneMeta,
): PlaneMeta => (json !== null && check(json) ? parse(json) : { at: Date.now() });

const first = (...values: (string | undefined)[]): string => values.find(Boolean) ?? '';

type MetaAttempt = { kind: MetaKind; id: string; call: string };

// hexdb's route is tried first, then adsbdb; each fills what the other misses. Each row stops once it has both
// halves and an operator flag, so a complete combined answer costs one request.
const attemptsFor = (p: Plane): MetaAttempt[] => {
  const attempts: MetaAttempt[] = [];
  if (p.callsign) {
    // hexdb's route is asked first and wins ties; routeScore decides when the sources differ.
    attempts.push({ kind: 'route', id: p.callsign, call: '' });
    attempts.push({ kind: 'aircraft', id: p.hex, call: p.callsign });
    attempts.push({ kind: 'call', id: p.callsign, call: '' });
  }
  attempts.push({ kind: 'aircraft', id: p.hex, call: '' });
  if (p.registration && p.registration.toLowerCase() !== p.hex.toLowerCase()) {
    attempts.push({ kind: 'aircraft', id: p.registration, call: '' });
  }
  attempts.push({ kind: 'hexdb', id: p.hex, call: '' });
  return attempts;
};

// A callsign may carry an old operator prefix while the route database uses the current flag.
// Rebuild the same flight number with any known flag; no flight-specific cases are involved.
const alternativeCall = (callsign: string, flag: string): string => {
  const number = /^([a-z]{2,3})(\d{1,4})$/i.exec(callsign)?.[2] ?? '';
  const call = (flag + number).toUpperCase();
  return flag && number && call !== callsign.toUpperCase() ? call : '';
};

const operatorFlag = (aircraft: unknown): string =>
  string(record(responseObject(aircraft)?.aircraft)?.registered_owner_operator_flag_code) ||
  string(record(aircraft)?.operator_flag_code);

const derivedAttempts = (
  callsign: string,
  aircraft: unknown,
  altAircraft: unknown,
): MetaAttempt[] => {
  const flag = operatorFlag(aircraft) || operatorFlag(altAircraft);
  const call = alternativeCall(callsign, flag);
  return call ? [{ kind: 'call', id: call, call: '' }] : [];
};

const storeAircraft = (found: FoundMeta, json: unknown): void => {
  if (!hasAircraft(json)) return;
  if (found.aircraft === null) {
    found.aircraft = json;
  } else if (found.altAircraft === null || operatorFlag(json) !== '') {
    found.altAircraft = json;
  }
};

const isComplete = (found: FoundMeta, needRoute: boolean): boolean => {
  const flag = first(operatorFlag(found.aircraft), operatorFlag(found.altAircraft));
  return found.aircraft !== null && (!needRoute || found.route !== null) && flag !== '';
};

// Route databases can keep an old schedule for a callsign. A route only fits if the aircraft is
// roughly on the way between its airports; unknown airport positions get the benefit of the doubt.
const airportCoords = (v: unknown): Coords | null => {
  const a = record(v);
  return a ? validCoords({ lat: a.latitude, lon: a.longitude }) : null;
};

type Fix = {
  at: Coords;
  track: number | null;
  onGround: boolean;
  altitudeFt?: number | null;
  verticalFpm?: number | null;
};

const NEAR_KM = 60;
const TIE_KM = 25;
const GROUND_KM = 20;
const LOW_FT = 10_000;
const LOW_KM = 100;
const RATE_FPM = 500;
const UNKNOWN_SCORE = 1e6; // route without airport positions: accepted, but only as a last resort

// Far from both airports, an aircraft in flight must be heading broadly towards the destination.
// Close to either one it may be departing, circling or approaching, so any track is allowed.
const headsTowards = (fix: Fix, o: Coords, d: Coords): boolean => {
  const near = Math.min(distanceKm(fix.at, o), distanceKm(fix.at, d)) < NEAR_KM;
  if (fix.track === null || fix.onGround || near) return true;
  const diff = Math.abs(((((bearing(fix.at, d) - fix.track) % 360) + 540) % 360) - 180);
  return diff <= 100;
};

// On the ground or low, an aircraft is departing or arriving, so one of its airports is close.
// The detour score alone cannot tell: a wrong airport can lie almost on the line behind the
// real one (hexdb's Mollis for Basel).
const nearAirport = (fix: Fix, o: Coords, d: Coords): boolean => {
  const closest = Math.min(distanceKm(o, fix.at), distanceKm(d, fix.at));
  if (fix.onGround) return closest <= GROUND_KM;
  const low = fix.altitudeFt != null && fix.altitudeFt < LOW_FT;
  return !low || closest <= LOW_KM;
};

// The end of the route the aircraft is clearly at: within NEAR_KM of one airport and farther
// than NEAR_KM from the other (null for short hops, where it is near both, or far from both).
const endAtHand = (at: Coords, o: Coords, d: Coords): 'origin' | 'destination' | null => {
  const [dist_o, dist_d] = [distanceKm(at, o), distanceKm(at, d)];
  if (Math.min(dist_o, dist_d) >= NEAR_KM || Math.max(dist_o, dist_d) <= NEAR_KM) return null;
  return dist_o < dist_d ? 'origin' : 'destination';
};

// Low and near one airport, the aircraft climbs if that airport is its origin and descends if it
// is its destination. Level, high, grounded or unknown vertical rate: no evidence, so it passes.
const phaseFits = (fix: Fix, o: Coords, d: Coords): boolean => {
  const { altitudeFt, verticalFpm } = fix;
  if (fix.onGround || altitudeFt == null || verticalFpm == null) return true;
  if (altitudeFt >= LOW_FT || Math.abs(verticalFpm) < RATE_FPM) return true;
  const end = endAtHand(fix.at, o, d);
  return end === null || end === (verticalFpm > 0 ? 'origin' : 'destination');
};

// Extra distance flown via the aircraft's position compared with the direct leg (0 = on the
// great circle), or null when the route cannot be this flight. Lower is a better fit.
const routeEnds = (json: unknown): { o: Coords | null; d: Coords | null } => {
  const route = record(hasAdsRoute(json) ? responseObject(json)?.flightroute : json);
  return { o: airportCoords(route?.origin), d: airportCoords(route?.destination) };
};

const detourKm = (o: Coords, d: Coords, at: Coords): number =>
  distanceKm(o, at) + distanceKm(at, d) - distanceKm(o, d);

export function routeScore(json: unknown, fix: Fix | null): number | null {
  const { o, d } = routeEnds(json);
  if (!fix) return 0;
  if (!o || !d) return UNKNOWN_SCORE;
  if (!nearAirport(fix, o, d) || !phaseFits(fix, o, d)) return null;
  const detour = detourKm(o, d, fix.at);
  return detour <= distanceKm(o, d) * 0.3 + 100 && headsTowards(fix, o, d) ? detour : null;
}

// When every route failed the position check, the one with the smallest detour is still worth
// showing, marked unverified, so it can be checked by hand.
const closestRoute = (seen: unknown[], fix: Fix | null): unknown => {
  const cost = (json: unknown): number => {
    const { o, d } = routeEnds(json);
    return fix && o && d ? detourKm(o, d, fix.at) : Infinity;
  };
  return seen.reduce<unknown>(
    (best, json) => (best === null || cost(json) < cost(best) ? json : best),
    null,
  );
};

const icaoOf = (v: unknown): string => {
  const a = record(v);
  return (string(a?.icao_code) || string(a?.icao)).toUpperCase();
};

const routeAirports = (json: unknown): [unknown, unknown] => {
  const route = record(hasAdsRoute(json) ? responseObject(json)?.flightroute : json);
  return [route?.origin, route?.destination];
};

const hasIata = (v: unknown): boolean => {
  const a = record(v);
  return !!(string(a?.iata_code) || string(a?.iata));
};

const sameAirport = (a: unknown, b: unknown): boolean =>
  icaoOf(a) !== '' && icaoOf(a) === icaoOf(b);

// When two routes share one airport, the pair of airports where they differ.
const differingEnds = (a: unknown, b: unknown): [unknown, unknown] | null => {
  const [ao, ad] = routeAirports(a);
  const [bo, bd] = routeAirports(b);
  if (sameAirport(ao, bo) && !sameAirport(ad, bd)) return [ad, bd];
  if (sameAirport(ad, bd) && !sameAirport(ao, bo)) return [ao, bo];
  return null;
};

// Sources agree on one end but not the other, and the current route's other end is a small
// field (no IATA code, e.g. hexdb's Mollis where adsbdb has Basel): the commercial airport wins.
const replacesSmallField = (current: unknown, next: unknown): boolean => {
  const ends = differingEnds(current, next);
  return ends !== null && !hasIata(ends[0]) && hasIata(ends[1]);
};

// The first fitting route (hexdb) stays unless a later one fits clearly better or replaces a
// small airfield.
const betterRoute = (found: FoundMeta, score: number | null, json: unknown): score is number =>
  score !== null &&
  (found.route === null ||
    score + TIE_KM < found.routeScore ||
    replacesSmallField(found.route, json));

const absorb = (
  found: FoundMeta,
  json: unknown,
  needRoute: boolean,
  at: Fix | null,
): boolean => {
  if (hasAdsRoute(json) && found.airline === null) found.airline = json;
  if (hasRoute(json)) found.seen.push(json);
  const score = hasRoute(json) ? routeScore(json, at) : null;
  if (betterRoute(found, score, json)) {
    found.route = json;
    found.routeScore = score;
  }
  storeAircraft(found, json);
  return isComplete(found, needRoute);
};

const needsRoute = (attempt: MetaAttempt): boolean =>
  attempt.call !== '' || attempt.kind === 'call' || attempt.kind === 'route';

const runAttempts = async (
  found: FoundMeta,
  attempts: MetaAttempt[],
  at: Fix | null,
): Promise<void> => {
  for (const attempt of attempts) {
    const json = await fetchMeta(attempt.kind, attempt.id, attempt.call);
    if (json === null) {
      found.routeFailed ||= attempt.kind === 'route';
      continue;
    }
    found.completed = true;
    if (absorb(found, json, needsRoute(attempt), at)) break;
  }
};

const chooseOperator = (found: FoundMeta, primary: PlaneMeta, extra: PlaneMeta): string => {
  // adsbdb can name only the leasing trust; hexdb's flagged operator is more useful then.
  return operatorFlag(found.altAircraft) && !operatorFlag(found.aircraft)
    ? first(extra.operator, primary.operator)
    : first(primary.operator, extra.operator);
};

const sourceOf = (json: unknown): string =>
  hasAdsRoute(json) || hasAdsAircraft(json) ? 'adsbdb' : 'hexdb';

const sourcesOf = (found: FoundMeta): string[] =>
  [found.route, found.aircraft, found.altAircraft, found.airline]
    .filter(json => json !== null)
    .map(sourceOf)
    .filter((name, i, all) => all.indexOf(name) === i);

// ICAO codes from the raw answer: hexdb lacks some IATA codes, so display codes can differ
// (BSL vs LFSB) for the same airport.
const routeIcaoKey = (json: unknown): string => {
  const route = record(hasAdsRoute(json) ? responseObject(json)?.flightroute : json);
  return `${icaoOf(route?.origin)}>${icaoOf(route?.destination)}`;
};

// One airport per line: long airport names wrap badly in a narrow column.
const routeText = (m: PlaneMeta, source: string): string =>
  `${m.origin}\n→ ${m.destination}${source ? `\n(${source})` : ''}`;

// Routes the other sources gave for the same flight when they differ from the one shown,
// so they can be checked by hand.
const otherRoutesOf = (found: FoundMeta): string[] => {
  const shown = found.route === null ? '' : routeIcaoKey(found.route);
  const texts = found.seen.flatMap(json => {
    const m = routeMeta(json);
    return m.origin && m.destination && routeIcaoKey(json) !== shown
      ? [routeText(m, sourceOf(json))]
      : [];
  });
  return texts.filter((t, i) => texts.indexOf(t) === i);
};

const otherRoutesField = (found: FoundMeta): Pick<PlaneMeta, 'otherRoutes'> => {
  const otherRoutes = otherRoutesOf(found);
  return otherRoutes.length > 0 ? { otherRoutes } : {};
};

const airlineOf = (found: FoundMeta): Pick<PlaneMeta, 'airline'> => {
  const airline = parsed(found.airline, hasAdsRoute, callMeta).airline;
  return airline ? { airline } : {};
};

const fixOf = (p: Plane): Fix | null =>
  validCoords(p) && {
    at: { lat: p.lat, lon: p.lon },
    track: p.track,
    onGround: p.onGround,
    altitudeFt: p.altitudeFt,
    verticalFpm: p.verticalFpm,
  };

const metaFrom = (original: FoundMeta, p: Plane): PlaneMeta => {
  const unverified = original.route === null && original.seen.length > 0;
  const found = unverified
    ? { ...original, route: closestRoute(original.seen, fixOf(p)) }
    : original;
  const primary = parsed(found.aircraft, hasAircraft, aircraftMeta);
  const extra = parsed(found.altAircraft, hasAircraft, aircraftMeta);
  return {
    version: META_VERSION,
    ...(found.routeFailed ? {} : { checked: true }),
    ...parsed(found.route, hasRoute, routeMeta),
    ...airlineOf(found),
    ...(found.route === null ? {} : { routeSource: sourceOf(found.route) }),
    ...(unverified ? { unverified } : {}),
    sources: sourcesOf(found),
    ...otherRoutesField(found),
    aircraft: first(primary.aircraft, extra.aircraft),
    registration: first(primary.registration, extra.registration),
    operator: chooseOperator(found, primary, extra),
    country: first(primary.country, extra.country),
    ...(p.callsign ? { callsign: p.callsign } : {}),
  };
};

// hexdb's route, then the combined adsbdb answer; the best-fitting route wins (routeScore).
// Standalone callsign, hex/registration and hexdb aircraft fill the gaps; hexdb also supplies a
// flag when adsbdb only knows a leasing owner.
// A last callsign retry with that flag catches stale operator prefixes generically.
export async function loadPlaneMeta(
  p: Plane,
): Promise<{ hex: string; meta: PlaneMeta } | null> {
  const found: FoundMeta = {
    route: null,
    routeScore: 0,
    seen: [],
    aircraft: null,
    altAircraft: null,
    airline: null,
    completed: false,
    routeFailed: false,
  };
  const at = fixOf(p);
  await runAttempts(found, attemptsFor(p), at);
  if (found.route === null) {
    await runAttempts(
      found,
      derivedAttempts(p.callsign, found.aircraft, found.altAircraft),
      at,
    );
  }
  if (!found.completed) return null;
  return { hex: p.hex, meta: metaFrom(found, p) };
}

console.assert(
  callMeta({
    response: { flightroute: { airline: { name: 'Easyjet' }, origin: { iata_code: 'ATH' } } },
  }).airline === 'Easyjet' &&
    hexMeta({ response: { aircraft: { type: 'A320', manufacturer: 'Airbus' } } }).aircraft ===
      'Airbus A320' &&
    hexdbAircraftMeta({
      registration: 'G-EZUR',
      manufacturer: 'Airbus',
      type: 'A320 214',
    }).aircraft === 'Airbus A320 214' &&
    hexdbRouteMeta({ origin: { iata: 'ZRH' }, destination: { iata: 'CDG' } }).origin ===
      'ZRH' &&
    hasAdsRoute({ response: { flightroute: {} } }) &&
    hasRoute({ origin: { iata: 'ZRH' }, destination: { iata: 'CDG' } }) &&
    hasAircraft({ registration: 'G-EZUR' }) &&
    !hasAircraft({ response: 'unknown aircraft' }) &&
    routeScore(
      {
        origin: { latitude: 51.1, longitude: 16.9 },
        destination: { latitude: 50, longitude: 8.6 },
      },
      { at: { lat: 45.5, lon: 8.2 }, track: 217, onGround: false },
    ) === null &&
    routeScore(
      {
        origin: { latitude: 50, longitude: 8.6 },
        destination: { latitude: 45.2, longitude: 7.6 },
      },
      { at: { lat: 45.5, lon: 8.2 }, track: 217, onGround: false },
    ) !== null &&
    routeScore(
      {
        origin: { latitude: 49, longitude: 2.5 },
        destination: { latitude: 23, longitude: -82.4 },
      },
      { at: { lat: 47.65, lon: 7.5 }, track: 123, onGround: false },
    ) === null &&
    // Departing: close to the origin any track is fine, and a nearer origin scores better.
    routeScore(
      {
        origin: { latitude: 47.59, longitude: 7.53 },
        destination: { latitude: 48.11, longitude: 16.57 },
      },
      { at: { lat: 47.67, lon: 7.52 }, track: 330, onGround: false },
    ) !== null &&
    (routeScore(
      {
        origin: { latitude: 47.59, longitude: 7.53 },
        destination: { latitude: 48.11, longitude: 16.57 },
      },
      { at: { lat: 47.67, lon: 7.52 }, track: 77, onGround: false },
    ) ?? 1e9) +
      TIE_KM <
      (routeScore(
        {
          origin: { latitude: 47.08, longitude: 9.06 },
          destination: { latitude: 48.11, longitude: 16.57 },
        },
        { at: { lat: 47.67, lon: 7.52 }, track: 77, onGround: false },
      ) ?? 0) &&
    // On the ground at Basel: a route ending at a far airport is rejected, one ending here is not.
    routeScore(
      {
        origin: { latitude: 51.15, longitude: -0.19 },
        destination: { latitude: 47.08, longitude: 9.06 },
      },
      { at: { lat: 47.6, lon: 7.52 }, track: null, onGround: true },
    ) === null &&
    routeScore(
      {
        origin: { latitude: 51.15, longitude: -0.19 },
        destination: { latitude: 47.59, longitude: 7.53 },
      },
      { at: { lat: 47.6, lon: 7.52 }, track: null, onGround: true },
    ) !== null &&
    routeScore({ origin: { iata: 'ZRH' }, destination: { iata: 'CDG' } }, null) === 0 &&
    routeScore(
      { origin: { iata: 'ZRH' }, destination: { iata: 'CDG' } },
      { at: { lat: 47.6, lon: 7.5 }, track: null, onGround: false },
    ) === UNKNOWN_SCORE &&
    // Climbing out of Basel at 8,000 ft: a route from Mollis is rejected, one from Basel is not.
    routeScore(
      {
        origin: { latitude: 47.08, longitude: 9.06 },
        destination: { latitude: 47.6, longitude: 16.57 },
      },
      { at: { lat: 47.67, lon: 7.52 }, track: 77, onGround: false, altitudeFt: 8000 },
    ) === null &&
    routeScore(
      {
        origin: { latitude: 47.59, longitude: 7.53 },
        destination: { latitude: 48.11, longitude: 16.57 },
      },
      { at: { lat: 47.67, lon: 7.52 }, track: 77, onGround: false, altitudeFt: 8000 },
    ) !== null &&
    // Phase of flight: descending near Zurich the route must end there, climbing it must start there.
    routeScore(
      {
        origin: { latitude: 47.46, longitude: 8.55 },
        destination: { latitude: 51.47, longitude: -0.45 },
      },
      {
        at: { lat: 47.57, lon: 8.42 },
        track: 137,
        onGround: false,
        altitudeFt: 3325,
        verticalFpm: -1088,
      },
    ) === null &&
    routeScore(
      {
        origin: { latitude: 51.47, longitude: -0.45 },
        destination: { latitude: 47.46, longitude: 8.55 },
      },
      {
        at: { lat: 47.57, lon: 8.42 },
        track: 137,
        onGround: false,
        altitudeFt: 3325,
        verticalFpm: -1088,
      },
    ) !== null &&
    routeScore(
      {
        origin: { latitude: 47.46, longitude: 8.55 },
        destination: { latitude: 51.47, longitude: -0.45 },
      },
      {
        at: { lat: 47.57, lon: 8.42 },
        track: 137,
        onGround: false,
        altitudeFt: 3325,
        verticalFpm: 1500,
      },
    ) !== null &&
    [200, -200].every(
      verticalFpm =>
        routeScore(
          {
            origin: { latitude: 47.46, longitude: 8.55 },
            destination: { latitude: 51.47, longitude: -0.45 },
          },
          {
            at: { lat: 47.57, lon: 8.42 },
            track: 137,
            onGround: false,
            altitudeFt: 3325,
            verticalFpm,
          },
        ) !== null &&
        routeScore(
          {
            origin: { latitude: 51.47, longitude: -0.45 },
            destination: { latitude: 47.46, longitude: 8.55 },
          },
          {
            at: { lat: 47.57, lon: 8.42 },
            track: 137,
            onGround: false,
            altitudeFt: 3325,
            verticalFpm,
          },
        ) !== null,
    ) &&
    // Climbing out of Brussels: Entebbe to Brussels is the reverse leg, Brussels to Kigali is not.
    routeScore(
      {
        origin: { latitude: 0.04, longitude: 32.44 },
        destination: { latitude: 50.9, longitude: 4.48 },
      },
      {
        at: { lat: 50.9, lon: 4.48 },
        track: 100,
        onGround: false,
        altitudeFt: 3000,
        verticalFpm: 512,
      },
    ) === null &&
    routeScore(
      {
        origin: { latitude: 50.9, longitude: 4.48 },
        destination: { latitude: -1.97, longitude: 30.14 },
      },
      {
        at: { lat: 50.9, lon: 4.48 },
        track: 100,
        onGround: false,
        altitudeFt: 3000,
        verticalFpm: 512,
      },
    ) !== null &&
    routeIcaoKey({ origin: { iata: null, icao: 'LFSB' }, destination: { icao: 'LOWW' } }) ===
      routeIcaoKey({
        response: {
          flightroute: {
            origin: { iata_code: 'BSL', icao_code: 'LFSB' },
            destination: { icao_code: 'LOWW' },
          },
        },
      }) &&
    first('', 'XYZ') === 'XYZ' &&
    first(undefined, '') === '' &&
    alternativeCall('ABC123', 'XYZ') === 'XYZ123' &&
    alternativeCall('ABC123', 'ABC') === '' &&
    alternativeCall('ABC12X', 'XYZ') === '' &&
    derivedAttempts(
      'ABC123',
      { response: { aircraft: { registered_owner_operator_flag_code: 'XYZ' } } },
      null,
    )[0]?.id === 'XYZ123' &&
    derivedAttempts('ABC123', null, { operator_flag_code: 'XYZ' })[0]?.id === 'XYZ123' &&
    !operatorFlag({ response: { aircraft: { registered_owner_operator_flag_code: null } } }) &&
    metaFrom(
      {
        route: null,
        routeScore: 0,
        seen: [],
        aircraft: {
          response: {
            aircraft: { registration: 'REG-123', registered_owner: 'Leasing trust' },
          },
        },
        altAircraft: {
          registration: 'REG-123',
          registered_owner: 'Operator',
          operator_flag_code: 'XYZ',
        },
        airline: null,
        completed: true,
        routeFailed: false,
      },
      {} as Plane,
    ).operator === 'Operator',
  'meta parsers',
);

const SNAPSHOT_KEY = 'cache:planes';

export function loadSnapshot(): Snapshot | null {
  const snap = record(loadJson<unknown>(SNAPSHOT_KEY, null));
  const coords = validCoords(snap?.coords);
  const at = snap && number(snap.at);
  if (!snap || !coords || at === null || !Array.isArray(snap.planes)) return null;
  const planes = snap.planes.flatMap((v: unknown) => {
    const p = record(v);
    return p && typeof p.hex === 'string' && validCoords(p) ? [v as Plane] : [];
  });
  return {
    at,
    coords,
    radiusKm: parseRadius(snap.radiusKm),
    planes: withCoords(planes, coords),
  };
}

export function saveSnapshot(snap: Snapshot) {
  saveJson(SNAPSHOT_KEY, snap);
}

// Text-only shortcuts; no map or chart is rendered in the app itself.
export const fr24Url = (p: Plane, registration = p.registration): string => {
  const reg = registration.toLowerCase();
  if (/^[a-z0-9-]{2,12}$/.test(reg))
    return `https://www.flightradar24.com/data/aircraft/${reg}`;
  const call = p.callsign.toLowerCase();
  return /^[a-z0-9]{2,10}$/.test(call)
    ? `https://www.flightradar24.com/data/flights/${call}`
    : 'https://www.flightradar24.com/';
};

export const adsbUrl = (p: Plane): string =>
  /^[0-9a-f]{6}$/.test(p.hex) ? `${ADSB_HOME}?hex=${p.hex}` : ADSB_HOME;

// A route is judged against the aircraft's position at lookup time. A row without a verified
// route is looked up again after a while, because the aircraft has moved since (the answer is
// cached by the proxy, so this costs no upstream request within a day).
const RETRY_MS = 10 * 60 * 1000;
export const routeSettled = (meta: PlaneMeta, now: number): boolean =>
  (!!meta.origin && !!meta.destination && !meta.unverified) || now - meta.at < RETRY_MS;

// Prefer an identified airline, route or registration over a bare ICAO type code in the list.
// Where a row's route came from, for the tile colour and label: 'pending' until a lookup ends.
export type RouteState = 'hexdb' | 'adsbdb' | 'unverified' | 'none' | 'pending';
const routeSourceState = (meta: PlaneMeta): RouteState => {
  if (meta.unverified) return 'unverified';
  return meta.routeSource === 'adsbdb' ? 'adsbdb' : 'hexdb';
};

export const routeState = (meta?: PlaneMeta): RouteState => {
  if (meta?.origin && meta.destination) return routeSourceState(meta);
  return meta?.checked ? 'none' : 'pending';
};

// Shown in the details when a finished lookup found no route in any source.
export const routeLabel = (meta?: PlaneMeta): string => {
  if (!meta?.origin || !meta.destination) return meta?.checked ? 'no scheduled route' : '';
  const source = meta.routeSource ?? '';
  return routeText(meta, meta.unverified ? `${source}, unverified` : source);
};

// Prefer an identified airline, route or registration over a bare ICAO type code in the list.
export const headlineFor = (p: Plane, meta?: PlaneMeta): string => {
  if (meta?.origin && meta?.destination) return `${meta.origin} → ${meta.destination}`;
  return (
    meta?.airline ||
    meta?.registration ||
    meta?.operator ||
    p.registration ||
    p.type ||
    'unknown aircraft'
  );
};

// Swiss addresses are 4B0000-4B7FFF; HB registrations can be opened directly on the register.
// An unknown airframe still gets the search form, where a type or operator can be looked up.
export const isSwissPlane = (p: Plane, registration = p.registration): boolean =>
  /^HB-/i.test(registration ?? '') || /^4B[0-7][0-9A-F]{3}$/i.test(p.hex ?? '');

export const swissRegisterUrl = (p: Plane, registration = p.registration): string => {
  const reg = (registration ?? '').toUpperCase();
  return /^HB-[A-Z]{2,4}$/.test(reg) ? `${SWISS_AVIATION}/${reg}` : SWISS_REGISTER;
};

// Other registrations get a plain web search: most aircraft databases have no keyless API.
export const registrationSearchUrl = (registration: string): string =>
  `${REG_SEARCH}${encodeURIComponent(`${registration.toUpperCase()} aircraft`)}`;

export type RegistryLink = { label: string; href: string };

export const registryLink = (p: Plane, registration = p.registration): RegistryLink | null => {
  const reg = registration ?? '';
  if (isSwissPlane(p, reg)) {
    return { label: 'swiss register', href: swissRegisterUrl(p, reg) };
  }
  return /^[a-z0-9-]{2,12}$/i.test(reg)
    ? { label: 'registration search', href: registrationSearchUrl(reg) }
    : null;
};

console.assert(
  isSwissPlane({ hex: '4b0001' } as Plane) &&
    isSwissPlane({ hex: '800001' } as Plane, 'HB-ABC') &&
    !isSwissPlane({ hex: '800001' } as Plane) &&
    swissRegisterUrl({ hex: '4b0001' } as Plane) === SWISS_REGISTER &&
    swissRegisterUrl({ hex: '4b0001' } as Plane, 'HB-ABC') === `${SWISS_AVIATION}/HB-ABC` &&
    registryLink({ hex: '440001' } as Plane, 'REG-123')?.label === 'registration search' &&
    registryLink({ hex: '800001' } as Plane, '') === null &&
    registrationSearchUrl('REG-123') ===
      `${REG_SEARCH}${encodeURIComponent('REG-123 aircraft')}` &&
    routeState({ at: 0, origin: 'A', destination: 'B', unverified: true }) === 'unverified' &&
    routeLabel({
      at: 0,
      origin: 'A',
      destination: 'B',
      routeSource: 'hexdb',
      unverified: true,
    }) === 'A\n→ B\n(hexdb, unverified)' &&
    closestRoute(
      [
        {
          origin: { latitude: 47.08, longitude: 9.06 },
          destination: { latitude: 50, longitude: 8.6 },
        },
        {
          origin: { latitude: 47.59, longitude: 7.53 },
          destination: { latitude: 50, longitude: 8.6 },
        },
      ],
      { at: { lat: 47.6, lon: 7.5 }, track: null, onGround: false },
    ) !== null &&
    routeSettled({ at: 0, origin: 'A', destination: 'B' }, RETRY_MS * 2) &&
    !routeSettled({ at: 0, origin: 'A', destination: 'B', unverified: true }, RETRY_MS * 2) &&
    !routeSettled({ at: 0 }, RETRY_MS * 2) &&
    routeSettled({ at: 0 }, 1000) &&
    // hexdb's Mollis (no IATA code) where adsbdb has Basel for the same Vienna flight.
    replacesSmallField(
      { origin: { icao: 'LSZM', iata: null }, destination: { icao: 'LOWW', iata: 'VIE' } },
      {
        response: {
          flightroute: {
            origin: { icao_code: 'LFSB', iata_code: 'BSL' },
            destination: { icao_code: 'LOWW', iata_code: 'VIE' },
          },
        },
      },
    ) &&
    !replacesSmallField(
      { origin: { icao: 'LFPG', iata: 'CDG' }, destination: { icao: 'LLBG', iata: 'TLV' } },
      {
        response: {
          flightroute: {
            origin: { icao_code: 'LFPG', iata_code: 'CDG' },
            destination: { icao_code: 'MUHA', iata_code: 'HAV' },
          },
        },
      },
    ) &&
    routeState({ at: 0, checked: true }) === 'none' &&
    routeState() === 'pending' &&
    routeState({ at: 0, origin: 'A', destination: 'B', routeSource: 'adsbdb' }) === 'adsbdb' &&
    otherRoutesOf({
      route: { origin: { iata: 'AAA', icao: 'XAAA' }, destination: { icao: 'XBBB' } },
      routeScore: 0,
      seen: [
        { origin: { iata: 'AAA', icao: 'XAAA' }, destination: { icao: 'XBBB' } },
        {
          response: {
            flightroute: {
              origin: { iata_code: 'AAA', icao_code: 'XAAA' },
              destination: { icao_code: 'XCCC' },
            },
          },
        },
      ],
      aircraft: null,
      altAircraft: null,
      airline: null,
      completed: true,
      routeFailed: false,
    }).join() === 'AAA\n→ XCCC\n(adsbdb)' &&
    routeLabel({ at: 0, checked: true }) === 'no scheduled route' &&
    routeLabel({ at: 0 }) === '' &&
    routeLabel({ at: 0, origin: 'AAA', destination: 'BBB', routeSource: 'hexdb' }) ===
      'AAA\n→ BBB\n(hexdb)' &&
    headlineFor({ hex: '123456', type: 'T999' } as Plane, {
      at: 0,
      registration: 'REG-123',
    }) === 'REG-123' &&
    headlineFor({ hex: '123456', type: 'T999' } as Plane, {
      at: 0,
      airline: 'Airline',
      origin: 'AAA',
      destination: 'BBB',
    }) === 'AAA → BBB',
  'registry links',
);
