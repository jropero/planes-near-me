import { useState } from 'react';
import { ACCENTS, applyAccent, loadAccent, type AccentName } from './accent.ts';
import {
  ADSBDB_HOME,
  ADSB_API_DOCS,
  ADSB_HOME,
  ADSB_PRIVACY,
  HEXDB_HOME,
  ODBL_LICENSE,
  formatDistance,
  RADII,
  type Units,
} from './planes.ts';
import { applyTheme, loadTheme, THEMES, type Theme } from './theme.ts';
import type { PlanesApi } from './usePlanes.ts';

const UNIT_OPTIONS: { id: Units; label: string }[] = [
  { id: 'metric', label: 'metric · km, m, km/h' },
  { id: 'aviation', label: 'aviation · nm, ft, kt' },
];

export default function Settings({ api }: { api: PlanesApi }) {
  const [accent, setAccent] = useState<AccentName>(loadAccent);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  return (
    <>
      <h2 className="title">location</h2>
      <p className="about">
        {api.coords
          ? `${api.coords.lat.toFixed(4)}, ${api.coords.lon.toFixed(4)}`
          : 'no position yet'}
      </p>
      <div className="themes">
        <button className="btn" onClick={() => api.locate(true)}>
          near me
        </button>
      </div>
      <h2 className="title">radius</h2>
      <div className="themes">
        {RADII.map(km => (
          <button
            key={km}
            className="btn"
            aria-pressed={api.radiusKm === km}
            onClick={() => api.chooseRadius(km)}
          >
            {formatDistance(km, api.units)}
          </button>
        ))}
      </div>
      <h2 className="title">units</h2>
      <div className="themes">
        {UNIT_OPTIONS.map(u => (
          <button
            key={u.id}
            className="btn"
            aria-pressed={api.units === u.id}
            onClick={() => api.chooseUnits(u.id)}
          >
            {u.label}
          </button>
        ))}
      </div>
      <h2 className="title">theme</h2>
      <div className="themes">
        {THEMES.map(t => (
          <button
            key={t.name}
            className="btn"
            aria-pressed={theme === t.name}
            onClick={() => {
              setTheme(t.name);
              applyTheme(t.name);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <h2 className="title">accent colour</h2>
      <div className="swatches">
        {ACCENTS.map(a => (
          <button
            key={a.name}
            className="swatch tilt"
            style={{ '--swatch': a.hex } as React.CSSProperties}
            aria-pressed={accent === a.name}
            aria-label={a.name}
            onClick={() => {
              setAccent(a.name);
              applyAccent(a.name);
            }}
          />
        ))}
      </div>
      <h2 className="title">about</h2>
      <p className="about">
        Contains information from{' '}
        <a href={ADSB_HOME} target="_blank" rel="noopener noreferrer">
          adsb.lol
        </a>
        , available under the{' '}
        <a href={ODBL_LICENSE} target="_blank" rel="noopener noreferrer">
          Open Database License (ODbL)
        </a>
        . Live data may be delayed or wrong. Airline, route and aircraft details:{' '}
        <a href={ADSBDB_HOME} target="_blank" rel="noopener noreferrer">
          adsbdb.com
        </a>{' '}
        and{' '}
        <a href={HEXDB_HOME} target="_blank" rel="noopener noreferrer">
          hexdb.io
        </a>
        . Type: Selawik (SIL OFL). Icons: Fluent UI System Icons (MIT).
      </p>
      <h2 className="title">privacy</h2>
      <p className="about">
        Your position stays in this browser. A coarse location (about 1 km) is sent to adsb.lol
        with no key or account; their{' '}
        <a href={ADSB_PRIVACY} target="_blank" rel="noopener noreferrer">
          privacy policy
        </a>{' '}
        says keyless requests are deleted after a year. The{' '}
        <a href={ADSB_API_DOCS} target="_blank" rel="noopener noreferrer">
          API terms
        </a>{' '}
        give the ODbL 1.0 licence and request limits.
      </p>
    </>
  );
}
