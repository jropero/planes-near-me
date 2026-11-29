import { defineConfig } from 'vite-plus';
import react from '@vitejs/plugin-react';

// Dev stand-ins for public/rt.php: same URLs as production, straight to the upstream APIs.
// The PHP proxy is what enforces caching and quotas in production.
const coarseCoord = (value: string) => (Math.round(Number(value) * 100) / 100).toString();

const planesParams = (path: string) => {
  const q = new URL(path, 'http://x').searchParams;
  const lat = q.get('lat') ?? '';
  const lon = q.get('lon') ?? '';
  const dist = q.get('dist') ?? '';
  const valid =
    /^-?\d{1,2}(?:\.\d{1,4})?$/.test(lat) &&
    /^-?\d{1,2}(?:\.\d{1,4})?$/.test(lon) &&
    /^\d{1,3}$/.test(dist) &&
    Math.abs(+lat) <= 90 &&
    Math.abs(+lon) <= 180 &&
    +dist >= 1 &&
    +dist <= 100;
  return valid ? { lat, lon, dist } : null;
};

const validCall = (value: string) => /^[a-z0-9]{2,12}$/i.test(value);
const aircraftId = (value: string) =>
  /^[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : value.toUpperCase();

const validValue = (kind: string, value: string) => {
  if (kind === 'call' || kind === 'route') return validCall(value);
  if (kind === 'hex' || kind === 'hexdb') return /^[0-9a-f]{6}$/i.test(value);
  return /^(?:[0-9a-f]{6}|[a-z0-9-]{2,12})$/i.test(value);
};

const metaParams = (path: string) => {
  const q = new URL(path, 'http://x').searchParams;
  const kind = q.get('kind');
  const value = q.get('q') ?? '';
  const call = q.get('call') ?? '';
  if (
    kind !== 'call' &&
    kind !== 'hex' &&
    kind !== 'aircraft' &&
    kind !== 'hexdb' &&
    kind !== 'route'
  ) {
    return null;
  }
  if (!validValue(kind, value) || (call !== '' && !validCall(call))) return null;
  if (call !== '' && kind !== 'aircraft') return null;
  return { kind, value, call };
};

export default defineConfig({
  // Absolute base: relative paths break PWA manifest scope/icon resolution under /p/.
  base: '/p/',
  plugins: [react()],
  server: {
    proxy: {
      '^/p/rt\\.php\\?f=planes(&|$)': {
        target: 'https://api.adsb.lol',
        changeOrigin: true,
        bypass: req => (planesParams(req.url ?? '') ? undefined : false),
        rewrite: path => {
          const p = planesParams(path)!;
          return `/v2/lat/${coarseCoord(p.lat)}/lon/${coarseCoord(p.lon)}/dist/${p.dist}`;
        },
      },
      '^/p/rt\\.php\\?f=meta&kind=(?:hexdb|route)(&|$)': {
        target: 'https://hexdb.io',
        changeOrigin: true,
        bypass: req => (metaParams(req.url ?? '') ? undefined : false),
        rewrite: path => {
          const p = metaParams(path)!;
          return p.kind === 'hexdb'
            ? `/api/v2/aircraft/${p.value.toUpperCase()}`
            : `/api/v2/routes/${p.value.toUpperCase()}`;
        },
      },
      '^/p/rt\\.php\\?f=meta(&|$)': {
        target: 'https://api.adsbdb.com',
        changeOrigin: true,
        bypass: req => (metaParams(req.url ?? '') ? undefined : false),
        rewrite: path => {
          const p = metaParams(path)!;
          if (p.kind === 'call') return `/v0/callsign/${p.value.toUpperCase()}`;
          const suffix = p.call ? `?callsign=${p.call.toUpperCase()}` : '';
          return `/v0/aircraft/${aircraftId(p.value)}${suffix}`;
        },
      },
    },
  },
  staged: {
    '*.{ts,tsx,js,mjs,mts}': ['vp lint --fix', 'vp fmt'],
    '*.{json,md,html,php}': 'vp fmt --no-error-on-unmatched-pattern',
    '*.css': 'stylelint --fix',
  },
  fmt: {
    ignorePatterns: ['.claude/**', 'public/**'],
    singleQuote: true,
    trailingComma: 'all',
    printWidth: 96,
    tabWidth: 2,
    semi: true,
    arrowParens: 'avoid',
    bracketSpacing: true,
    bracketSameLine: false,
    endOfLine: 'lf',
  },
  lint: {
    plugins: ['react', 'jsx-a11y', 'typescript'],
    jsPlugins: [
      { name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' },
      { name: 'sonarjs', specifier: './lint/sonarjs.js' },
    ],
    ignorePatterns: ['.claude/**', 'dist/**', 'public/**'],
    env: { browser: true, es2022: true },
    options: { typeAware: true, typeCheck: true },
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
      // React 17+ JSX transform: no need to import React in every file
      'react/react-in-jsx-scope': 'off',
      // Fetch-on-mount/refresh effects call async loaders that set state; that is the pattern here
      'react/set-state-in-effect': 'off',
      'react-hooks/exhaustive-deps': 'error',
      // SonarJS quality gates (via JS plugin)
      'sonarjs/cognitive-complexity': ['error', 6],
      'sonarjs/no-nested-conditional': 'error',
      'sonarjs/no-duplicate-string': ['error', { threshold: 10 }],
      'sonarjs/no-identical-functions': 'error',
      'sonarjs/no-collapsible-if': 'error',
      'sonarjs/todo-tag': 'error',
      'sonarjs/no-globals-shadowing': 'error',
      'sonarjs/concise-regex': 'error',
      'sonarjs/slow-regex': 'error',
      'sonarjs/code-eval': 'error',
      'sonarjs/pseudo-random': 'off',
    },
  },
});
