'use client';

import { useEffect, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { sortedBars } from '@/lib/analytics';

export type FxPoint = { date: string; mayorista: number | null; mep: number | null; ccl: number | null; gapMep: number | null; gapCcl: number | null; gapCclMep: number | null };
export type FxState = {
  status: 'loading' | 'ok' | 'error';
  message?: string;
  mayorista: { date: string; value: number } | null;
  mayoristaSeries: { date: string; value: number }[];
  points: FxPoint[];
  proxyNote?: string;
};

const empty: FxState = { status: 'loading', mayorista: null, mayoristaSeries: [], points: [] };

async function json(url: string) {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(`${data?.error ?? `HTTP ${res.status}`}${Array.isArray(data?.detail) ? ` (${data.detail.join('; ')})` : ''}`);
  return data;
}
const hist = (symbol: string) => json(`/api/data?path=${encodeURIComponent(`/historical/bonds/${symbol}`)}`).then((d) => {
  const m = new Map<string, number>();
  for (const b of sortedBars(d)) { const c = Number(b.c); if (b.date && Number.isFinite(c) && c > 0) m.set(String(b.date).slice(0, 10), c); }
  return m;
}).catch(() => new Map<string, number>());

/** TC mayorista (BCRA, variable 5) y MEP / CCL históricos implícitos en AL30 (AL30/AL30D y AL30/AL30C, Data912). */
export function useFxData(): FxState {
  const [state, setState] = useState<FxState>(empty);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [bcra, ars, d, c] = await Promise.all([json('/api/fx').catch((e: unknown) => e as Error), hist('AL30'), hist('AL30D'), hist('AL30C')]);
      if (cancelled) return;
      const series: { fecha: string; valor: number }[] = Array.isArray((bcra as { series?: unknown }).series) ? (bcra as { series: { fecha: string; valor: number }[] }).series : [];
      const bcraError = series.length ? undefined : (bcra instanceof Error ? bcra.message : 'Sin datos del BCRA');
      const mayoristaSeries = series.map((p) => ({ date: p.fecha, value: p.valor }));
      let k = 0; let last: number | null = null;
      const may = (date: string) => { while (k < mayoristaSeries.length && mayoristaSeries[k].date <= date) { last = mayoristaSeries[k].value; k += 1; } return last; };
      const dates = Array.from(ars.keys()).filter((x) => d.has(x) || c.has(x)).sort();
      const points: FxPoint[] = dates.map((date) => {
        const m = may(date);
        const a = ars.get(date) ?? NaN;
        const mep = d.has(date) ? a / (d.get(date) as number) : null;
        const ccl = c.has(date) ? a / (c.get(date) as number) : null;
        return { date, mayorista: m, mep, ccl, gapMep: m && mep ? (mep / m - 1) * 100 : null, gapCcl: m && ccl ? (ccl / m - 1) * 100 : null, gapCclMep: mep && ccl ? (ccl / mep - 1) * 100 : null };
      });
      setState({
        status: bcraError && !points.length ? 'error' : 'ok',
        message: bcraError ?? (points.length ? undefined : 'Data912 no devolvió históricos de AL30, AL30D y AL30C.'),
        mayorista: mayoristaSeries.length ? mayoristaSeries[mayoristaSeries.length - 1] : null,
        mayoristaSeries, points,
        proxyNote: 'MEP = AL30 / AL30D y CCL = AL30 / AL30C (cierres de Data912); mayorista = Com. A 3500 del BCRA (variable 5).',
      });
    })();
    return () => { cancelled = true; };
  }, []);
  return state;
}

const fmt = (v: number | null | undefined, d = 1) => v === null || v === undefined || !Number.isFinite(v) ? '—' : new Intl.NumberFormat('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
const RANGES = [{ l: '3M', d: 92 }, { l: '6M', d: 183 }, { l: '1A', d: 365 }, { l: 'Todo', d: 0 }];

export function FxHistoryChart({ fx }: { fx: FxState }) {
  const [range, setRange] = useState(183);
  const [mode, setMode] = useState<'gaps' | 'levels'>('gaps');
  const lastDate = fx.points.length ? fx.points[fx.points.length - 1].date : '';
  const cutoff = range && lastDate ? new Date(Date.parse(`${lastDate}T00:00:00Z`) - range * 86_400_000).toISOString().slice(0, 10) : '';
  const data = fx.points.filter((p) => p.date >= cutoff);
  const d = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;
  return <section className="panel-card chart-panel fx-history">
    <div className="chart-heading"><div><span className="eyebrow">TIPOS DE CAMBIO · HISTÓRICO</span><h3>{mode === 'gaps' ? 'Brechas entre mayorista, MEP y CCL' : 'Mayorista, MEP y CCL'}</h3><p>{fx.proxyNote}</p></div>
      <div className="bx-filters">
        <div className="segmented-control"><button className={mode === 'gaps' ? 'selected' : ''} onClick={() => setMode('gaps')}>Brechas (%)</button><button className={mode === 'levels' ? 'selected' : ''} onClick={() => setMode('levels')}>Niveles ($)</button></div>
        <div className="segmented-control">{RANGES.map((r) => <button key={r.l} className={range === r.d ? 'selected' : ''} onClick={() => setRange(r.d)}>{r.l}</button>)}</div>
      </div></div>
    {fx.status === 'loading' && <div className="bond-inline-message">Cargando tipo de cambio del BCRA y cotizaciones de Data912…</div>}
    {fx.message && <div className="bond-inline-message bx-warn">{fx.message}</div>}
    {data.length > 1 ? <div className="large-chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={data} margin={{ top: 10, right: 20, bottom: 6, left: 4 }}>
      <CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis dataKey="date" tick={{ fontSize: 10 }} minTickGap={40} tickFormatter={d} />
      <YAxis tick={{ fontSize: 10 }} domain={['auto', 'auto']} tickFormatter={(v) => fmt(Number(v), mode === 'gaps' ? 0 : 0)} unit={mode === 'gaps' ? '%' : ''} />
      <Tooltip labelFormatter={(x) => d(String(x))} formatter={(v) => fmt(Number(v), 2)} /><Legend wrapperStyle={{ fontSize: 10 }} />
      {mode === 'gaps' ? <>
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Line type="monotone" dataKey="gapMep" name="MEP vs. mayorista" stroke="#2878bd" dot={false} strokeWidth={2} connectNulls />
        <Line type="monotone" dataKey="gapCcl" name="CCL vs. mayorista" stroke="#8667bd" dot={false} strokeWidth={2} connectNulls />
        <Line type="monotone" dataKey="gapCclMep" name="CCL vs. MEP" stroke="#ba8135" dot={false} strokeWidth={1.6} connectNulls />
      </> : <>
        <Line type="monotone" dataKey="mayorista" name="Mayorista (BCRA)" stroke="#159a80" dot={false} strokeWidth={2} connectNulls />
        <Line type="monotone" dataKey="mep" name="MEP" stroke="#2878bd" dot={false} strokeWidth={2} connectNulls />
        <Line type="monotone" dataKey="ccl" name="CCL" stroke="#8667bd" dot={false} strokeWidth={2} connectNulls />
      </>}
    </LineChart></ResponsiveContainer></div> : fx.status !== 'loading' && <div className="bond-empty-flows"><strong>Sin datos para graficar</strong><span>Se necesitan los históricos de AL30, AL30D y AL30C en Data912.</span></div>}
  </section>;
}
