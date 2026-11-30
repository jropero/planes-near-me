import { useId } from 'react';
import AppBar from './AppBar.tsx';
import RefreshBar from './RefreshBar.tsx';
import {
  ADSBDB_HOME,
  ADSB_HOME,
  HEXDB_HOME,
  ODBL_LICENSE,
  adsbUrl,
  formatAltitude,
  formatDistance,
  formatRate,
  formatSpeed,
  formatTrack,
  fr24Url,
  headlineFor,
  routeLabel,
  routeState,
  type RouteState,
  hhmm,
  lastSeen,
  registryLink,
  sortPlanes,
  type Plane,
  type PlaneMeta,
  type SortMode,
} from './planes.ts';
import type { PlanesApi } from './usePlanes.ts';

const SORTS: { id: SortMode; label: string }[] = [
  { id: 'distance', label: 'by distance' },
  { id: 'altitude', label: 'by altitude' },
  { id: 'callsign', label: 'by callsign' },
];

function SortSwitch({ sort, onSort }: { sort: SortMode; onSort: (s: SortMode) => void }) {
  return (
    <fieldset className="board-mode" aria-label="List order">
      {SORTS.map(s => (
        <button
          key={s.id}
          className="btn tilt"
          aria-pressed={sort === s.id}
          onClick={() => onSort(s.id)}
        >
          {s.label}
        </button>
      ))}
    </fieldset>
  );
}

const stateLabel = (p: Plane): string => {
  if (p.onGround) return 'on ground';
  if (p.alert) return 'alert';
  return 'airborne';
};

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="facts">
      {rows
        .filter(([, value]) => value)
        .map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function PlaneDetails({
  p,
  meta,
  units,
}: {
  p: Plane;
  meta?: PlaneMeta;
  units: PlanesApi['units'];
}) {
  const registration = meta?.registration || p.registration;
  const registry = registryLink(p, registration);
  return (
    <section className="plane-details" aria-label={`Details for ${p.callsign || p.hex}`}>
      <Facts
        rows={[
          ['flight', p.callsign || 'unknown'],
          ['airline', meta?.airline ?? '—'],
          ['route', routeLabel(meta)],
          ['other route', meta?.otherRoutes?.join('\n\n') ?? ''],
          ['operator', meta?.operator ?? '—'],
          ['country', meta?.country ?? '—'],
          ['aircraft', meta?.aircraft || p.type || '—'],
          ['registration', registration || '—'],
          ['icao 24-bit', p.hex.toUpperCase()],
          ['altitude', formatAltitude(p.altitudeFt, units)],
          ['speed', formatSpeed(p.groundSpeedKt, units)],
          ['track', formatTrack(p.track)],
          ['climb', formatRate(p.verticalFpm, units)],
          ['squawk', p.squawk || '—'],
          ['distance', formatDistance(p.distanceKm, units)],
          ['bearing', formatTrack(p.bearing)],
          ['position', `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`],
          ['data from', meta?.sources?.join(', ') ?? ''],
          ['last seen', lastSeen(p.seen)],
          ['state', stateLabel(p)],
        ]}
      />
      <p className="links">
        <a href={fr24Url(p, registration)} target="_blank" rel="noopener noreferrer">
          flightradar24
        </a>
        {' · '}
        <a href={adsbUrl(p)} target="_blank" rel="noopener noreferrer">
          adsb.lol
        </a>
        {registry && (
          <>
            {' · '}
            <a href={registry.href} target="_blank" rel="noopener noreferrer">
              {registry.label}
            </a>
          </>
        )}
      </p>
    </section>
  );
}

const STATE_LABEL: Record<RouteState, string> = {
  hexdb: 'hexdb',
  adsbdb: 'adsbdb',
  unverified: 'unverified',
  none: 'no route',
  pending: 'flight',
};

function PlaneRow({
  p,
  meta,
  units,
  open,
  onToggle,
}: {
  p: Plane;
  meta?: PlaneMeta;
  units: PlanesApi['units'];
  open: boolean;
  onToggle: () => void;
}) {
  const panelId = useId();
  const headline = headlineFor(p, meta);
  const state = routeState(meta);
  // Another source gave a different route: the tile gets a corner in that source's colour.
  const disputed = (state === 'hexdb' || state === 'adsbdb') && !!meta?.otherRoutes?.length;
  const detail = [
    p.callsign || 'no callsign',
    meta?.aircraft || p.type,
    meta?.registration || p.registration,
    p.onGround ? 'on ground' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className="plane">
      <button
        className="group plane-row tilt"
        aria-label={`Details for ${p.callsign || p.hex}${disputed ? ', sources disagree on the route' : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span className={`tile plane src-${state}${disputed ? ' disputed' : ''}`}>
          <b>{p.callsign || p.hex.toUpperCase().slice(0, 6)}</b>
          <small>{STATE_LABEL[state]}</small>
        </span>
        <span className="deps">
          <span className="dest">{headline}</span>
          <span className="headway">{detail}</span>
          <span className="dep">
            <span className="via">
              {formatDistance(p.distanceKm, units)} · {formatTrack(p.bearing)} ·{' '}
              {formatSpeed(p.groundSpeedKt, units)}
            </span>
            <span className="left">{formatAltitude(p.altitudeFt, units)}</span>
          </span>
        </span>
      </button>
      {open && (
        <div id={panelId}>
          <PlaneDetails p={p} meta={meta} units={units} />
        </div>
      )}
    </section>
  );
}

export default function Planes({ api, active }: { api: PlanesApi; active: boolean }) {
  const list = sortPlanes(api.planes, api.sort);
  const count = `${list.length} ${list.length === 1 ? 'plane' : 'planes'}`;
  return (
    <>
      {active && <RefreshBar at={api.loadedAt} loading={api.loading} />}
      {active && (
        <AppBar
          actions={[
            { icon: 'refresh', label: 'Refresh', onClick: () => void api.refresh() },
            { icon: 'nearMe', label: 'Near me', onClick: () => api.locate(true) },
          ]}
        />
      )}
      <h2 className="title">
        planes <span className="title-town">near you</span>
      </h2>
      <p className="headline">{`${count} within ${formatDistance(api.radiusKm, api.units)}`}</p>
      <SortSwitch sort={api.sort} onSort={api.chooseSort} />
      {api.offline !== null && (
        <p className="offline">{`showing last known planes from ${hhmm(new Date(api.offline))}`}</p>
      )}
      {api.locationError && (
        <p className="status">
          {api.locationError}
          {api.coords ? ' · using last known position' : ''}
        </p>
      )}
      {list.length === 0 ? (
        <p className="status">
          {api.loading
            ? 'loading…'
            : `no planes within ${formatDistance(api.radiusKm, api.units)}`}
        </p>
      ) : (
        list.map(p => (
          <PlaneRow
            key={p.hex}
            p={p}
            meta={api.meta[p.hex]}
            units={api.units}
            open={api.open === p.hex}
            onToggle={() => api.toggle(p.hex)}
          />
        ))
      )}
      <output className="status">{api.status}</output>
      <p className="credit">
        Contains information from{' '}
        <a href={ADSB_HOME} target="_blank" rel="noopener noreferrer">
          adsb.lol
        </a>
        , available under the{' '}
        <a href={ODBL_LICENSE} target="_blank" rel="noopener noreferrer">
          Open Database License (ODbL)
        </a>
        . Airline, route and aircraft details:{' '}
        <a href={ADSBDB_HOME} target="_blank" rel="noopener noreferrer">
          adsbdb.com
        </a>{' '}
        and{' '}
        <a href={HEXDB_HOME} target="_blank" rel="noopener noreferrer">
          hexdb.io
        </a>
        . Data is provided as is and may be delayed or wrong.
      </p>
    </>
  );
}
