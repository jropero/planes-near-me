import { useEffect, useRef, useState } from 'react';
import Planes from './Planes.tsx';
import Settings from './Settings.tsx';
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

// Native scroll-snap drives the view; header taps scroll to a pane.
function usePivot() {
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const viewRef = useRef<View>('planes');
  const [view, setView] = useState<View>('planes');

  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = scroller.current;
      const next = el && VIEWS[Math.round(el.scrollLeft / el.clientWidth)];
      if (!next || next === viewRef.current) return;
      viewRef.current = next;
      syncHistory(next);
      setView(next);
    });
  };

  const goTo = (v: View) => {
    const el = scroller.current;
    el?.scrollTo({
      left: VIEWS.indexOf(v) * el.clientWidth,
      behavior: reducedMotion() ? 'auto' : 'smooth',
    });
  };

  useEffect(() => {
    const onPop = () => goTo(pivotState()?.view ?? 'planes');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return { scroller, view, onScroll, goTo };
}

// Big lowercase headers, looping like a Windows Phone pivot.
function PivotHeader({ view, onSelect }: { view: View; onSelect: (v: View) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const i = VIEWS.indexOf(view);
  const order = [...VIEWS.slice(i), ...VIEWS.slice(0, i)];

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    row.current?.querySelector('button')?.focus();
  }, [view]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    refocus.current = true;
    onSelect(VIEWS[(i + step + VIEWS.length) % VIEWS.length]);
  };

  return (
    <nav className="views" aria-label="Views">
      <div className="views-row" key={view} ref={row}>
        {order.map(v => (
          <button
            key={v}
            aria-current={view === v}
            onClick={() => onSelect(v)}
            onKeyDown={onKeyDown}
          >
            {v}
          </button>
        ))}
      </div>
    </nav>
  );
}

export default function App() {
  const api = usePlanes(true);
  const { scroller, view, onScroll, goTo } = usePivot();

  // Turnstile plays once on first load; pivot changes just slide.
  const pane = (v: View, children: React.ReactNode) => (
    <section className="pane" aria-label={v} inert={view !== v}>
      <div className={v === 'planes' ? 'pane-in turn' : 'pane-in'}>{children}</div>
    </section>
  );

  return (
    <main className="app">
      <p className="brand">Planes Near Me</p>
      <PivotHeader view={view} onSelect={goTo} />
      <div className="panes" ref={scroller} onScroll={onScroll}>
        {pane('planes', <Planes api={api} active={view === 'planes'} />)}
        {pane('settings', <Settings api={api} />)}
      </div>
    </main>
  );
}
