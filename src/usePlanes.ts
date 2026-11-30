import { useCallback, useEffect, useRef, useState } from 'react';
import { REFRESH_MS } from './RefreshBar.tsx';
import {
  fetchPlanes,
  hhmm,
  loadMetaMap,
  loadPlaneMeta,
  loadSnapshot,
  META_VERSION,
  routeSettled,
  parseRadius,
  parseSort,
  parseUnits,
  pruneMetaMap,
  saveMetaMap,
  saveSnapshot,
  validCoords,
  withCoords,
  type Coords,
  type Plane,
  type PlaneMeta,
  type SortMode,
  type Units,
} from './planes.ts';
import { loadJson, saveJson } from './storage.ts';

const META_LIMIT = 16; // lookups per refresh; cached planes are skipped, so the queue rotates.

export function usePlanes(active: boolean) {
  const [initial] = useState(loadSnapshot);
  const [coords, setCoords] = useState<Coords | null>(() =>
    validCoords(loadJson('coords', null)),
  );
  const [radiusKm, setRadius] = useState(() => parseRadius(loadJson('radius', 25)));
  const [units, setUnits] = useState<Units>(() => parseUnits(loadJson('units', 'metric')));
  const [sort, setSort] = useState<SortMode>(() => parseSort(loadJson('sort', 'distance')));
  const [planes, setPlanes] = useState<Plane[]>(() => initial?.planes ?? []);
  const [offline, setOffline] = useState<number | null>(() => initial?.at ?? null);
  const [status, setStatus] = useState(() =>
    initial ? `last known · ${hhmm(new Date(initial.at))}` : 'locating…',
  );
  const [locationError, setLocationError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [meta, setMeta] = useState(loadMetaMap);
  const metaRef = useRef(meta);
  const request = useRef('');

  // A cached entry with an old version, a different/new callsign, or no verified route after
  // RETRY_MS is stale and gets retried.
  const isFresh = useCallback((p: Plane) => {
    const cached = metaRef.current[p.hex];
    return (
      !!cached &&
      cached.version === META_VERSION &&
      cached.checked === true &&
      routeSettled(cached, Date.now()) &&
      (p.callsign ? cached.callsign === p.callsign : !cached.callsign)
    );
  }, []);

  const enrich = useCallback(
    async (list: Plane[]) => {
      const jobs = list
        .filter(p => !isFresh(p))
        .slice(0, META_LIMIT)
        .map(p => loadPlaneMeta(p));
      if (!jobs.length) return;
      const found = await Promise.all(jobs);
      const next: Record<string, PlaneMeta> = {};
      for (const item of found) if (item) next[item.hex] = item.meta;
      if (!Object.keys(next).length) return;
      metaRef.current = pruneMetaMap({ ...metaRef.current, ...next }, Date.now());
      saveMetaMap(metaRef.current);
      setMeta(metaRef.current);
    },
    [isFresh],
  );

  const succeed = useCallback(
    (list: Plane[], here: Coords) => {
      setPlanes(list);
      setOffline(null);
      saveSnapshot({ at: Date.now(), coords: here, radiusKm, planes: list });
      setStatus(`updated ${hhmm(new Date())}`);
      setLoadedAt(Date.now());
      void enrich(list);
    },
    [radiusKm, enrich],
  );

  const failed = useCallback((here: Coords) => {
    const cached = loadSnapshot();
    if (cached) {
      setPlanes(withCoords(cached.planes, here));
      setOffline(cached.at);
      setStatus(`offline · from ${hhmm(new Date(cached.at))}`);
    } else {
      setPlanes([]);
      setOffline(null);
      setStatus('offline · no cached data');
    }
    setLoadedAt(Date.now());
  }, []);

  const load = useCallback(async () => {
    if (!coords) return;
    const key = `${coords.lat.toFixed(3)}|${coords.lon.toFixed(3)}|${radiusKm}`;
    request.current = key;
    setLoading(true);
    setStatus('loading…');
    const list = await fetchPlanes(coords, radiusKm).catch(() => null);
    if (request.current !== key) return;
    if (list === null) failed(coords);
    else succeed(list, coords);
    setLoading(false);
  }, [coords, radiusKm, succeed, failed]);

  const locate = useCallback((force = false) => {
    if (!('geolocation' in navigator)) {
      setLocationError('location not supported');
      return;
    }
    setLocationError('');
    setStatus('locating…');
    navigator.geolocation.getCurrentPosition(
      pos => {
        const next = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        setCoords(next);
        saveJson('coords', next);
      },
      err => setLocationError(err.code === 1 ? 'location denied' : 'location unavailable'),
      { enableHighAccuracy: false, maximumAge: force ? 0 : 60_000, timeout: 12_000 },
    );
  }, []);

  const chooseRadius = useCallback((km: number) => {
    const next = parseRadius(km);
    setRadius(next);
    saveJson('radius', next);
  }, []);

  const chooseUnits = useCallback((next: Units) => {
    setUnits(next);
    saveJson('units', next);
  }, []);

  const chooseSort = useCallback((next: SortMode) => {
    setSort(next);
    saveJson('sort', next);
  }, []);

  // Tapping a row jumps the metadata queue: a large-radius list has far more planes than
  // META_LIMIT, so waiting for the next 60 s tick would leave that row blank.
  const toggle = useCallback(
    (hex: string) => {
      const next = open === hex ? null : hex;
      setOpen(next);
      if (!next) return;
      const plane = planes.find(p => p.hex === hex);
      if (plane && !isFresh(plane)) void enrich([plane]);
    },
    [open, planes, isFresh, enrich],
  );

  useEffect(() => {
    locate();
  }, [locate]);

  useEffect(() => {
    if (coords) void load();
    else setStatus('location needed · tap near me');
  }, [coords, load]);

  // Refresh 60 s after each load, but only in the visible pane. A hidden page just re-arms the timer.
  useEffect(() => {
    if (!active || loadedAt === null) return;
    const id = setTimeout(
      () => (document.hidden ? setLoadedAt(Date.now()) : void load()),
      REFRESH_MS,
    );
    return () => clearTimeout(id);
  }, [active, loadedAt, load]);

  // Coming back to the page or the network re-checks straight away instead of waiting for the tick.
  useEffect(() => {
    if (!active) return;
    const onVisible = () => {
      if (!document.hidden && coords) void load();
    };
    const onOnline = () => {
      if (coords) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [active, coords, load]);

  return {
    coords,
    radiusKm,
    units,
    sort,
    planes,
    meta,
    status,
    locationError,
    loading,
    offline,
    loadedAt,
    open,
    toggle,
    locate,
    refresh: load,
    chooseRadius,
    chooseUnits,
    chooseSort,
  };
}

export type PlanesApi = ReturnType<typeof usePlanes>;
