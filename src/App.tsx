import { useEffect, useLayoutEffect, useRef } from 'react';
import Planes from './Planes.tsx';
import Settings from './Settings.tsx';
import { SETTLE_MS, usePivot, wrap, type PivotDrag } from './pivot.ts';
import { usePlanes } from './usePlanes.ts';

const VIEWS = ['planes', 'settings'] as const;
type View = (typeof VIEWS)[number];

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type PivotState = { pivot: true; view: View };

const pivotState = (): PivotState | null => {
  const st = history.state as Partial<PivotState> | null;
  return st?.pivot ? (st as PivotState) : null;
};

// One history entry for the pivot: leaving planes pushes it, switching replaces it,
// coming back pops it. System back then returns to planes.
function syncHistory(next: View) {
  const entry = pivotState();
  if (next === 'planes') {
    if (entry) history.back();
  } else if (entry) {
    history.replaceState({ pivot: true, view: next }, '');
  } else {
    history.pushState({ pivot: true, view: next }, '');
  }
}

// Endless pointer-driven pivot (src/pivot.ts, the same file as madrid-transit's and
// basel-transit's); its history entry follows syncHistory.
const usePivotViews = () =>
  usePivot<View>(VIEWS, syncHistory, () => pivotState()?.view ?? 'planes');

// The pivot headers are one endless strip with a copy on each side. The strip is translated so
// the active title sits at the left edge; a drag moves it by one title span (the native Pivot's
// rate, not half the screen) and a selection animates the remaining distance. The incoming
// pane then plays a short second-beat entrance (paneBody in pivot.ts).
type HeaderMetrics = {
  middleStart: number;
  offsets: number[];
  cycle: number;
  spans: number[];
};

function titleSpans(offsets: readonly number[], cycle: number): number[] {
  return offsets.map((x, i) => (i + 1 < offsets.length ? offsets[i + 1] : cycle) - x);
}
console.assert(titleSpans([0, 100, 250], 400).join() === '100,150,150', 'titleSpans');

// The copy of a title on the side the strip travels to: forward (dir 1) the strip moves left,
// so the target sits at or left of where it is now; backwards, at or right of it. With two
// views the nearest copy is often the wrong way round (the other one is a single span away).
function towardCopy(base: number, cycle: number, current: number, dir: 1 | -1): number {
  const k = (current - base) / cycle;
  return base + (dir === 1 ? Math.floor(k) : Math.ceil(k)) * cycle;
}
console.assert(
  towardCopy(-500, 400, -450, 1) === -500 &&
    towardCopy(-500, 400, -450, -1) === -100 &&
    towardCopy(-500, 400, -520, -1) === -500 &&
    towardCopy(-500, 400, -520, 1) === -900,
  'towardCopy',
);

// A skipped-to title starts one span before its resting place and slides in.
function jumpStart(base: number, span: number, dir: 1 | -1): number {
  return dir === 1 ? base + span : base - span;
}
console.assert(
  jumpStart(-500, 100, 1) === -400 && jumpStart(-500, 100, -1) === -600,
  'jumpStart',
);

function readMetrics(row: HTMLElement | null): HeaderMetrics | null {
  if (!row) return null;
  const copies = row.querySelectorAll<HTMLDivElement>('.views-copy');
  if (copies.length !== 3) return null;
  const main = Array.from(copies[1].children) as HTMLElement[];
  const next = copies[2].children[0];
  if (main.length !== VIEWS.length || !(next instanceof HTMLElement)) return null;
  const middleStart = main[0].offsetLeft;
  const offsets = main.map(b => b.offsetLeft - middleStart);
  const cycle = next.offsetLeft - middleStart;
  if (cycle <= 0) return null;
  return { middleStart, offsets, cycle, spans: titleSpans(offsets, cycle) };
}

const paneWidthOf = (row: HTMLElement | null) =>
  row?.closest('.app')?.querySelector<HTMLElement>('.panes')?.clientWidth ||
  window.innerWidth ||
  1;

function applyFactors(row: HTMLElement, m: HeaderMetrics, index: number): void {
  const width = paneWidthOf(row);
  const prev = wrap(index - 1, VIEWS.length);
  row.style.setProperty('--head-k-next', String(m.spans[index] / width));
  row.style.setProperty('--head-k-prev', String(m.spans[prev] / width));
}

function setHead(row: HTMLElement, x: number, dur: number): void {
  row.style.setProperty('--head-dur', `${dur}ms`);
  row.style.setProperty('--head-x', `${x}px`);
}

// The pivot's custom properties on `.app` (src/pivot.ts sets them).
const appVar = (row: HTMLElement | null, name: string) => {
  const app = row?.closest('.app');
  return app ? getComputedStyle(app).getPropertyValue(name).trim() : '';
};
const dragOf = (row: HTMLElement | null) => parseFloat(appVar(row, '--drag')) || 0;
// Which way the pivot is heading: 1 = to the next view, -1 = to the previous one.
const sideOf = (row: HTMLElement | null): 1 | -1 => (appVar(row, '--side') === '-1' ? -1 : 1);

// Animate from where the drag left the strip to the target title's copy in the travel direction.
function settleHeader(
  row: HTMLElement | null,
  m: HeaderMetrics | null,
  view: View,
  target: View,
): void {
  if (!row || !m) return;
  const active = VIEWS.indexOf(view);
  const prev = wrap(active - 1, VIEWS.length);
  const drag = dragOf(row);
  applyFactors(row, m, active);
  row.style.setProperty('--head-dur', '0ms');
  // Where the strip is now: the same terms as the `.views-row` transform.
  const span = m.spans[drag < 0 ? active : prev];
  const current = -(m.middleStart + m.offsets[active]) + (drag * span) / paneWidthOf(row);
  const rest = -(m.middleStart + m.offsets[VIEWS.indexOf(target)]);
  const to = towardCopy(rest, m.cycle, current, sideOf(row));
  row.style.setProperty('--head-target', `${to}px`);
}

function finishHeader(row: HTMLElement | null, m: HeaderMetrics | null, view: View): void {
  if (!row || !m) return;
  const index = VIEWS.indexOf(view);
  applyFactors(row, m, index);
  setHead(row, -(m.middleStart + m.offsets[index]), 0);
}

// A skipped-to header rearranges one span away, then slides into place (with two views every
// view is a neighbour, so only a third view would use this).
function jumpHeader(
  row: HTMLElement | null,
  m: HeaderMetrics | null,
  to: number,
  dir: 1 | -1,
): void {
  if (!row || !m) return;
  const span = dir === 1 ? m.spans[wrap(to - 1, VIEWS.length)] : m.spans[to];
  const target = -(m.middleStart + m.offsets[to]);
  setHead(row, jumpStart(target, span, dir), 0);
  void row.offsetWidth;
  setHead(row, target, SETTLE_MS);
}

const KEY_STEP: Record<string, 1 | -1> = { ArrowLeft: -1, ArrowRight: 1 };

function useHeaderStrip(
  view: View,
  settlingTo: View | null,
  jumpDir: 1 | -1,
  onSelect: (v: View, dir?: 1 | -1) => void,
) {
  const row = useRef<HTMLDivElement>(null);
  const metrics = useRef<HeaderMetrics | null>(null);
  const previous = useRef(view);
  const settling = useRef(false);
  const animating = useRef(false);
  const timer = useRef(0);
  const current = useRef(view);
  const refocus = useRef(false);

  useLayoutEffect(() => {
    current.current = view;
  });

  // Measure the titles and keep the strip resting under the active one, also after font load.
  useLayoutEffect(() => {
    const measure = () => {
      const el = row.current;
      const m = readMetrics(el);
      if (!el || !m) return;
      metrics.current = m;
      const index = VIEWS.indexOf(current.current);
      applyFactors(el, m, index);
      if (!settling.current && !animating.current) {
        setHead(el, -(m.middleStart + m.offsets[index]), 0);
      }
    };
    measure();
    const observer = 'ResizeObserver' in window ? new ResizeObserver(measure) : null;
    if (row.current) observer?.observe(row.current);
    window.addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.clearTimeout(timer.current);
    };
  }, []);

  // Move the strip: settle targets keep the current drag, jumps rearrange one span first.
  useLayoutEffect(() => {
    const el = row.current;
    const m = metrics.current;
    if (settlingTo) {
      settling.current = true;
      animating.current = false;
      window.clearTimeout(timer.current);
      settleHeader(el, m, view, settlingTo);
      return;
    }
    if (settling.current) {
      settling.current = false;
      finishHeader(el, m, view);
      previous.current = view;
      return;
    }
    if (view === previous.current) return;
    previous.current = view;
    if (!el || !m) return;
    const index = VIEWS.indexOf(view);
    applyFactors(el, m, index);
    if (reducedMotion()) {
      setHead(el, -(m.middleStart + m.offsets[index]), 0);
      return;
    }
    jumpHeader(el, m, index, jumpDir);
    animating.current = true;
    timer.current = window.setTimeout(() => {
      animating.current = false;
      el.style.setProperty('--head-dur', '0ms');
      // Re-seat the strip in case the titles were measured again mid-jump (font load).
      const latest = metrics.current;
      if (latest) {
        const at = VIEWS.indexOf(current.current);
        setHead(el, -(latest.middleStart + latest.offsets[at]), 0);
      }
    }, SETTLE_MS + 40);
  }, [view, settlingTo, jumpDir]);

  // Hand keyboard focus to the active title after arrow-key navigation.
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const main = row.current?.querySelector<HTMLElement>('.views-copy.main');
    const button = main?.children[VIEWS.indexOf(view)];
    if (button instanceof HTMLElement) button.focus();
  }, [view]);

  // ← / → step to the previous / next view, in that direction (with two views both are the
  // other view: the key decides which way it slides).
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = KEY_STEP[e.key];
    if (!step) return;
    e.preventDefault();
    refocus.current = true;
    onSelect(VIEWS[wrap(VIEWS.indexOf(view) + step, VIEWS.length)], step);
  };

  return { row, onKeyDown };
}

// Big lowercase headers on one endless strip. A copy on each side lets the previous title
// show while dragging back too; only the middle copy is exposed to assistive technology.
function PivotHeader({
  view,
  settlingTo,
  jumpDir,
  onSelect,
  drag,
}: {
  view: View;
  settlingTo: View | null;
  jumpDir: 1 | -1;
  onSelect: (v: View, dir?: 1 | -1) => void;
  drag: PivotDrag; // the header swipes the panes too
}) {
  const { row, onKeyDown } = useHeaderStrip(view, settlingTo, jumpDir, onSelect);
  const onClick = (e: React.MouseEvent<HTMLButtonElement>, v: View) => {
    const win = row.current?.parentElement?.getBoundingClientRect();
    const btn = e.currentTarget.getBoundingClientRect();
    onSelect(v, win && btn.left < win.left ? -1 : 1);
  };

  return (
    <nav className="views" aria-label="Views" {...drag}>
      <div className="views-window">
        <div className="views-row" ref={row}>
          {[-1, 0, 1].map(copy => (
            <div
              key={copy}
              className={copy === 0 ? 'views-copy main' : 'views-copy'}
              aria-hidden={copy === 0 ? undefined : true}
            >
              {VIEWS.map(v => (
                <button
                  key={v}
                  type="button"
                  aria-current={view === v}
                  tabIndex={copy === 0 ? undefined : -1}
                  onClick={e => onClick(e, v)}
                  onKeyDown={onKeyDown}
                >
                  {v}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </nav>
  );
}

export default function App() {
  const api = usePlanes(true);
  const { ref, view, goTo, settlingTo, turnDir, paneStyle, paneIn, paneBody, drag } =
    usePivotViews();

  // The turnstile plays once on first load (initial pane only); pivot changes slide. All panes
  // stay mounted.
  const pane = (v: View, children: React.ReactNode) => (
    <section className="pane" aria-label={v} inert={view !== v} style={paneStyle(v)}>
      <div {...paneIn(v)}>
        <div {...paneBody(v)}>{children}</div>
      </div>
    </section>
  );

  return (
    <main className="app">
      <p className="brand">Planes Near Me</p>
      <PivotHeader
        view={view}
        settlingTo={settlingTo}
        jumpDir={turnDir}
        onSelect={goTo}
        drag={drag}
      />
      <div className="panes" ref={ref} {...drag}>
        {pane('planes', <Planes api={api} active={view === 'planes'} />)}
        {pane('settings', <Settings api={api} />)}
      </div>
    </main>
  );
}
