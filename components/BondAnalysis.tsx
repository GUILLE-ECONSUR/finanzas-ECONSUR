'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, Info, RefreshCw, Search, TrendingUp } from 'lucide-react';
import {
  Bar as RBar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, LabelList,
} from 'recharts';
import { num, sortedBars, type Bar } from '@/lib/analytics';
import {
  analyzeBond, historicalIndicators, nextBusinessDay, priceAtYield, valueFromPeriods, type DayCountConvention, type Flow,
} from '@/lib/fixed-income';
import {
  buildPeriods, catalogAsOf, categoryLabels, instrumentById, instruments, type Category, type Instrument,
} from '@/lib/bond-catalog';

type Row = Record<string, unknown>;
type PriceField = 'c' | 'px_bid' | 'px_ask' | 'manual';
type Metric = 'ytm' | 'price' | 'parity' | 'duration';
type HistState = { status: 'loading' | 'ok' | 'error'; bars: Bar[]; message?: string };

const COLORS = ['#2878bd', '#159a80', '#c95b65', '#ba8135', '#8667bd', '#4a5568'];
const metricLabels: Record<Metric, string> = { ytm: 'TIR (% efectiva anual)', price: 'Precio limpio', parity: 'Paridad (%)', duration: 'Duration modificada (años)' };
const ranges = [{ label: '3M', months: 3 }, { label: '6M', months: 6 }, { label: '1A', months: 12 }, { label: '2A', months: 24 }, { label: 'Todo', months: 0 }];

function fmt(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
const fmtPct = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${fmt(v * 100, d)}%`);
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
function csvDownload(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const body = [cols.map(esc).join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', body], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
function Metric({ label, value, detail, highlight = false }: { label: string; value: string; detail: string; highlight?: boolean }) {
  return <div className={`bond-metric ${highlight ? 'highlight' : ''}`}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}
function quotePrice(row: Row | undefined, field: PriceField): number | null {
  if (!row || field === 'manual') return null;
  const v = num(row[field]);
  return v !== null && v > 0 ? v : null;
}
const badge = (v: Instrument['verification']) => v === 'verificado' ? 'Verificado' : v === 'parcial' ? 'Parcial' : 'Sin verificar';

export default function BondAnalysis({ quotes, onRefresh }: { quotes: Row[]; onRefresh: () => void }) {
  const [selectedId, setSelectedId] = useState('AL30');
  const [priceField, setPriceField] = useState<PriceField>('c');
  const [quoteSymbol, setQuoteSymbol] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  const [payoff, setPayoff] = useState('');
  const [settlementDate, setSettlementDate] = useState(() => nextBusinessDay(today()));
  const [dayCount, setDayCount] = useState<DayCountConvention>('ACT/365');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [search, setSearch] = useState('');
  const [metric, setMetric] = useState<Metric>('ytm');
  const [rangeMonths, setRangeMonths] = useState(12);
  const [compare, setCompare] = useState<string[]>([]);
  const [hist, setHist] = useState<Record<string, HistState>>({});
  const requested = useRef<Set<string>>(new Set());

  const inst = instrumentById(selectedId) ?? instruments[0];
  const quoteMap = useMemo(() => {
    const m = new Map<string, Row>();
    for (const r of quotes) m.set(String(r.symbol ?? '').toUpperCase(), r);
    return m;
  }, [quotes]);

  const availableSymbols = useMemo(() => inst.quoteSymbols.filter((s) => quoteMap.has(s.toUpperCase())), [inst, quoteMap]);
  const activeSymbol = availableSymbols.includes(quoteSymbol) ? quoteSymbol : availableSymbols[0] ?? '';
  const quote = activeSymbol ? quoteMap.get(activeSymbol.toUpperCase()) : undefined;
  const periods = useMemo(() => buildPeriods(inst), [inst]);

  const price = priceField === 'manual' ? (Number(manualPrice.replace(',', '.')) || null) : quotePrice(quote, priceField);

  /* ---------- valuación del instrumento seleccionado ---------- */
  const analysis = (() => {
    if (inst.info) return { result: null, error: 'Este título no tiene un cronograma verificado: se muestra solo la ficha.', flows: [] as Flow[] };
    if (price === null) return { result: null, error: 'No hay precio: elegí una cotización de Data912 o ingresá un precio manual.', flows: [] as Flow[] };
    if (inst.schedule) {
      const { result, error } = valueFromPeriods(periods, settlementDate, price, dayCount);
      return { result, error, flows: periods.filter((p) => p.pay > settlementDate).map((p) => ({ date: p.pay, coupon: p.coupon, amortization: p.amortization })) };
    }
    const p = Number(payoff.replace(',', '.'));
    if (!Number.isFinite(p) || p <= 0) return { result: null, error: 'Ingresá el pago final proyectado por 100 VN para calcular la TIR.', flows: [] as Flow[] };
    const flows: Flow[] = [{ date: inst.maturity, coupon: 0, amortization: p }];
    const { result, error } = analyzeBond({ settlementDate, cleanPrice: price, accruedInterest: 0, residual: 100, currentRatePct: 0, dayCount, flows });
    return { result, error, flows };
  })();
  const result = analysis.result;

  const sensitivity = result ? [200, 100, 50, 25, -25, -50, -100, -200].map((bps) => {
    const y = result.yield + bps / 10_000;
    const p = priceAtYield(analysis.flows, settlementDate, dayCount, y);
    return { bps, y, p, ch: p === null ? null : (p / result.dirtyPrice - 1) * 100 };
  }) : [];

  /* ---------- curva: todos los títulos con cronograma y precio ---------- */
  const curve = useMemo(() => {
    const rows: { id: string; ytm: number; dur: number; parity: number; price: number; maturity: string; category: Category; symbol: string }[] = [];
    for (const i of instruments) {
      if (!i.schedule) continue;
      const sym = i.quoteSymbols.find((s) => quoteMap.has(s.toUpperCase()));
      const q = sym ? quoteMap.get(sym.toUpperCase()) : undefined;
      const p = quotePrice(q, priceField === 'manual' ? 'c' : priceField);
      if (!p) continue;
      const { result: r } = valueFromPeriods(buildPeriods(i), settlementDate, p, dayCount);
      if (r) rows.push({ id: i.id, ytm: r.yield * 100, dur: r.modifiedDuration, parity: r.parity, price: p, maturity: i.maturity, category: i.category, symbol: sym! });
    }
    return rows;
  }, [quoteMap, settlementDate, dayCount, priceField]);
  const curveById = useMemo(() => new Map(curve.map((c) => [c.id, c])), [curve]);

  const listed = instruments.filter((i) => (category === 'all' || i.category === category)
    && (!search.trim() || `${i.id} ${i.name}`.toLowerCase().includes(search.trim().toLowerCase())));

  /* ---------- históricos ---------- */
  const histIds = useMemo(() => Array.from(new Set([selectedId, ...compare])).filter((id) => instrumentById(id)?.schedule), [selectedId, compare]);
  const histSymbols = useMemo(() => histIds.map((id) => {
    const i = instrumentById(id)!;
    const sym = i.quoteSymbols.find((s) => quoteMap.has(s.toUpperCase())) ?? i.quoteSymbols[0];
    return { id, symbol: sym };
  }), [histIds, quoteMap]);

  useEffect(() => {
    let cancelled = false;
    for (const { symbol } of histSymbols) {
      if (requested.current.has(symbol)) continue;
      requested.current.add(symbol);
      fetch(`/api/data?path=${encodeURIComponent(`/historical/bonds/${symbol}`)}`)
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
          const bars = sortedBars(data);
          if (!cancelled) setHist((h) => ({ ...h, [symbol]: { status: bars.length ? 'ok' : 'error', bars, message: bars.length ? undefined : 'Data912 no devolvió barras para este símbolo.' } }));
        })
        .catch((e: unknown) => { if (!cancelled) setHist((h) => ({ ...h, [symbol]: { status: 'error', bars: [], message: e instanceof Error ? e.message : 'Error de consulta.' } })); });
    }
    return () => { cancelled = true; };
  }, [histSymbols]);

  const histSeries = useMemo(() => {
    const cutoff = rangeMonths ? (() => { const d = new Date(); d.setMonth(d.getMonth() - rangeMonths); return d.toISOString().slice(0, 10); })() : '';
    return histSymbols.map(({ id, symbol }) => {
      const h = hist[symbol];
      const i = instrumentById(id)!;
      const rows = h?.status === 'ok' ? historicalIndicators(buildPeriods(i), h.bars, dayCount).filter((r) => r.date >= cutoff) : [];
      return { id, symbol, status: h?.status ?? 'loading', message: h?.message, rows };
    });
  }, [histSymbols, hist, rangeMonths, dayCount]);

  const chartData = useMemo(() => {
    const map = new Map<string, Record<string, number | string | null>>();
    for (const s of histSeries) {
      for (const r of s.rows) {
        const row = map.get(r.date) ?? { date: r.date };
        const v = metric === 'ytm' ? r.ytm : metric === 'price' ? r.price : metric === 'parity' ? r.parity : r.duration;
        row[s.id] = v;
        map.set(r.date, row);
      }
    }
    return Array.from(map.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [histSeries, metric]);

  const toggleCompare = (id: string) => setCompare((c) => c.includes(id) ? c.filter((x) => x !== id) : c.length >= 4 ? c : [...c, id]);

  const exportFlows = () => {
    if (!result) return;
    csvDownload(`${inst.id}-flujos-y-valoracion.csv`, result.valuedFlows.map((f) => ({
      ticker: inst.id, fecha_pago: f.date, dias: f.days, cupon: f.coupon, amortizacion: f.amortization, flujo_total: f.total, factor_tiempo: f.yearFraction, valor_presente: f.presentValue, ponderacion: f.pvWeight,
    })));
  };
  const exportHistory = () => {
    const rows = histSeries.flatMap((s) => s.rows.map((r) => ({ ticker: s.id, simbolo: s.symbol, fecha: r.date, precio_limpio: r.price, precio_sucio: r.dirty, tir_efectiva_anual_pct: r.ytm, paridad_pct: r.parity, duration_modificada: r.duration })));
    csvDownload('bonos-historico-tir.csv', rows);
  };

  const usdPriceWarning = inst.currency === 'USD' && price !== null && (price > 200 || price < 5);

  return <>
    <div className="section-heading">
      <div><div className="eyebrow">RENTA FIJA · TÍTULOS PÚBLICOS ARGENTINOS</div><h2>Análisis de bonos</h2><p>Flujos de fondos y condiciones de emisión precargados. Elegí un título: TIR, duration, paridad, interés corrido y evolución histórica, con la cotización de Data912.</p></div>
      <button className="secondary-button" onClick={onRefresh}><RefreshCw size={15} /> Actualizar cotizaciones</button>
    </div>

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">PARÁMETROS GENERALES</span><h3>Liquidación, base de días y precio</h3></div><span className="data-count">{quotes.length} especies en Data912 · catálogo al {fmtDate(catalogAsOf)}</span></div>
      <div className="bx-grid">
        <label><span>FECHA DE LIQUIDACIÓN</span><input type="date" value={settlementDate} onChange={(e) => setSettlementDate(e.target.value)} /></label>
        <label><span>BASE DE DESCUENTO DE LA TIR</span><select value={dayCount} onChange={(e) => setDayCount(e.target.value as DayCountConvention)}><option value="ACT/365">ACT/365 (convención de mercado)</option><option value="ACT/360">ACT/360</option><option value="30/360">30/360</option></select></label>
        <label><span>PRECIO A UTILIZAR</span><select value={priceField} onChange={(e) => setPriceField(e.target.value as PriceField)}><option value="c">Último (Data912)</option><option value="px_bid">Bid (punta compradora)</option><option value="px_ask">Ask (punta vendedora)</option><option value="manual">Manual</option></select></label>
      </div>
      <p className="bond-source-note"><AlertTriangle size={13} /> Data912 declara datos con demora (caché de hasta ~2 horas) y fines educativos: el “tiempo real” es el de su último dato. Hoy es domingo: el último precio corresponde a la última rueda. El interés corrido usa 30/360 sobre el residual; los feriados no se incorporan al calendario de pagos (solo fines de semana).</p>
    </section>

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">PANEL DE TÍTULOS</span><h3>Todos los títulos del catálogo · TIR a la cotización seleccionada</h3></div>
        <div className="bx-filters">
          <div className="bx-search"><Search size={13} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar ticker o nombre" /></div>
          <select value={category} onChange={(e) => setCategory(e.target.value as Category | 'all')}><option value="all">Todas las categorías</option>{(Object.keys(categoryLabels) as Category[]).map((c) => <option key={c} value={c}>{categoryLabels[c]}</option>)}</select>
        </div>
      </div>
      <div className="table-scroll bx-table-wrap"><table className="data-table full-table bx-table"><thead><tr><th>Ticker</th><th>Título</th><th>Vencimiento</th><th>Rendimiento / cupón</th><th>Precio</th><th>TIR</th><th>Dur. mod.</th><th>Paridad</th><th>Datos</th><th>Comparar</th></tr></thead><tbody>
        {listed.map((i) => {
          const c = curveById.get(i.id);
          const sym = i.quoteSymbols.find((s) => quoteMap.has(s.toUpperCase()));
          const q = sym ? quoteMap.get(sym.toUpperCase()) : undefined;
          const p = quotePrice(q, priceField === 'manual' ? 'c' : priceField);
          return <tr key={i.id} className={`bx-row ${i.id === selectedId ? 'selected' : ''}`} onClick={() => setSelectedId(i.id)}>
            <td><strong>{i.id}</strong></td><td>{i.name}</td><td>{fmtDate(i.maturity)}</td><td className="bx-coupon">{i.coupon}</td>
            <td>{p ? fmt(p, 2) : '—'}</td><td>{c ? `${fmt(c.ytm, 2)}%` : '—'}</td><td>{c ? fmt(c.dur, 2) : '—'}</td><td>{c ? `${fmt(c.parity, 1)}%` : '—'}</td>
            <td><span className={`bx-badge ${i.verification}`}>{badge(i.verification)}</span></td>
            <td onClick={(e) => e.stopPropagation()}>{i.schedule ? <input type="checkbox" checked={compare.includes(i.id)} onChange={() => toggleCompare(i.id)} disabled={!compare.includes(i.id) && compare.length >= 4 && i.id !== selectedId} aria-label={`Comparar ${i.id}`} /> : <span className="bx-na">—</span>}</td>
          </tr>;
        })}
      </tbody></table></div>
      <div className="bond-panel-footnote">Títulos en USD con cronograma verificado se valúan automáticamente con el precio en dólares (cotización D o C). Para letras, bonos en pesos, CER, dólar linked y duales, Data912 y las normas no publican el pago final de forma cerrada: ingresá el pago proyectado y obtené la TIR.</div>
    </section>

    {curve.length > 1 && <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">CURVA HARD DOLLAR</span><h3>TIR vs. duration modificada</h3><p>Cada punto es un título en USD con cronograma verificado y cotización disponible en Data912.</p></div></div>
      <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><ScatterChart margin={{ top: 14, right: 24, bottom: 18, left: 4 }}>
        <CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" />
        <XAxis type="number" dataKey="dur" name="Duration" tick={{ fontSize: 10 }} label={{ value: 'Duration modificada (años)', position: 'insideBottom', offset: -8, fontSize: 10 }} />
        <YAxis type="number" dataKey="ytm" name="TIR" unit="%" tick={{ fontSize: 10 }} domain={['auto', 'auto']} />
        <Tooltip cursor={{ strokeDasharray: '3 3' }} formatter={(v) => typeof v === 'number' ? fmt(v, 2) : String(v)} />
        <Scatter data={curve} fill="#2878bd"><LabelList dataKey="id" position="top" style={{ fontSize: 9, fill: '#5d7187' }} /></Scatter>
      </ScatterChart></ResponsiveContainer></div>
    </section>}

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">TÍTULO SELECCIONADO</span><h3>{inst.id} · {inst.name}</h3><p>{categoryLabels[inst.category]} · vence {fmtDate(inst.maturity)} · {inst.law ?? 'ley no verificada'} · {inst.coupon}</p></div><span className={`bx-badge ${inst.verification}`}>{badge(inst.verification)}</span></div>
      <div className="bx-grid">
        <label><span>SÍMBOLO DE COTIZACIÓN</span>{availableSymbols.length ? <select value={activeSymbol} onChange={(e) => setQuoteSymbol(e.target.value)}>{availableSymbols.map((s) => <option key={s}>{s}</option>)}</select> : <input disabled value="Sin cotización en Data912" />}</label>
        {priceField === 'manual' || !availableSymbols.length ? <label><span>PRECIO LIMPIO MANUAL · {inst.currency} / 100 VN</span><input type="number" min="0" step="0.0001" value={manualPrice} onChange={(e) => { setManualPrice(e.target.value); setPriceField('manual'); }} placeholder="Ej. 72,50" /></label>
          : <div className="bx-quote"><span>COTIZACIÓN</span><strong>{price !== null ? fmt(price, 4) : '—'}</strong><small>{quote ? `Último ${fmt(num(quote.c), 4)} · bid ${fmt(num(quote.px_bid), 4)} · ask ${fmt(num(quote.px_ask), 4)} · var. ${fmt(num(quote.pct_change), 2)}%` : ''}</small></div>}
        {inst.manual && <label><span>{inst.manual.label.toUpperCase()}</span><input type="number" min="0" step="0.0001" value={payoff} onChange={(e) => setPayoff(e.target.value)} placeholder="Ej. 128,40" /></label>}
      </div>
      {inst.notes && <div className="bond-inline-message">{inst.notes}</div>}
      {usdPriceWarning && <div className="bond-inline-message">El precio ({fmt(price, 2)}) parece fuera de escala para un bono en USD por 100 VN. Verificá que sea la cotización D o C y no la de pesos.</div>}
      {!availableSymbols.length && <div className="bond-quote-missing"><Info size={15} /> No hay cotización para {inst.quoteSymbols.slice(0, 3).join(' / ')} en el panel de Data912. Podés ingresar un precio manual.</div>}
    </section>

    {result ? <>
      <div className="bond-results-heading"><div><span className="eyebrow">RESULTADOS · {inst.id} · LIQUIDACIÓN {fmtDate(settlementDate)}</span><h3>Indicadores de renta fija</h3><p>TIR efectiva anual a precio sucio. {inst.manual ? 'Calculada sobre el pago final ingresado: es una TIR proyectada.' : 'Flujos del cronograma contractual.'}</p></div><span className="bond-result-stamp">{inst.currency} · {dayCount}</span></div>
      <div className="bond-metrics-grid">
        <Metric label="TIR EFECTIVA ANUAL" value={fmtPct(result.yield)} detail={`Equivale a TNA semestral ${fmtPct(result.yieldSemiannualTna)}`} highlight />
        <Metric label="DURATION MACAULAY" value={`${fmt(result.macaulayDuration, 3)} años`} detail="Plazo medio ponderado de los flujos" />
        <Metric label="DURATION MODIFICADA" value={`${fmt(result.modifiedDuration, 3)} años`} detail="Sensibilidad aproximada del precio a la TIR" />
        <Metric label="PARIDAD" value={`${fmt(result.parity, 2)}%`} detail={result.parity < 100 ? 'Bajo la par' : result.parity > 100 ? 'Sobre la par' : 'A la par'} />
        <Metric label="VALOR TÉCNICO" value={fmt(result.technicalValue, 4)} detail="Residual de capital + interés corrido" />
        <Metric label="PRECIO SUCIO" value={fmt(result.dirtyPrice, 4)} detail={`Limpio ${fmt(result.cleanPrice, 4)} + corrido ${fmt(result.accruedInterest, 4)}`} />
        <Metric label="CUPÓN CORRIENTE" value={result.currentYield === null ? '—' : `${fmt(result.currentYield, 2)}%`} detail="Cupón anual sobre residual / precio limpio" />
        <Metric label="CONVEXIDAD" value={fmt(result.convexity, 3)} detail="Curvatura de la relación precio–TIR" />
        <Metric label="DV01" value={fmt(result.dv01, 5)} detail="Cambio de precio por 1 pb de TIR" />
      </div>

      <div className="bond-results-grid">
        <section className="panel-card bond-sensitivity-panel">
          <div className="bond-panel-heading"><div><span className="eyebrow">RIESGO DE TASA</span><h3>Escenarios de variación de TIR</h3><p>Revaluación exacta de los flujos, sin aproximación lineal.</p></div></div>
          <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Shock TIR</th><th>Nueva TIR</th><th>Precio sucio teórico</th><th>Variación</th></tr></thead><tbody>{sensitivity.map((s) => <tr key={s.bps}><td className={s.bps > 0 ? 'down' : 'up'}>{s.bps > 0 ? '+' : '−'}{Math.abs(s.bps)} pb</td><td>{fmtPct(s.y)}</td><td>{fmt(s.p, 4)}</td><td className={s.ch !== null && s.ch > 0 ? 'up' : 'down'}>{s.ch === null ? '—' : `${s.ch > 0 ? '+' : ''}${fmt(s.ch, 3)}%`}</td></tr>)}</tbody></table></div>
        </section>
        <section className="panel-card bond-summary-panel">
          <div className="bond-panel-heading"><div><span className="eyebrow">FLUJOS FUTUROS</span><h3>Cupón y amortización por fecha</h3></div></div>
          <div className="bx-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={result.valuedFlows.map((f) => ({ date: fmtDate(f.date), Cupón: Number(f.coupon.toFixed(4)), Amortización: Number(f.amortization.toFixed(4)) }))} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
            <CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis dataKey="date" tick={{ fontSize: 9 }} minTickGap={24} /><YAxis tick={{ fontSize: 10 }} /><Tooltip formatter={(v) => fmt(Number(v), 4)} /><Legend wrapperStyle={{ fontSize: 10 }} />
            <RBar dataKey="Cupón" stackId="a" fill="#2878bd" /><RBar dataKey="Amortización" stackId="a" fill="#159a80" />
          </BarChart></ResponsiveContainer></div>
        </section>
      </div>

      <section className="panel-card bond-pv-panel">
        <div className="bond-panel-heading"><div><span className="eyebrow">DESCUENTO DE FLUJOS</span><h3>Flujo de fondos y valor presente</h3><p>Por cada 100 VN originales. Pagos que caen en fin de semana se trasladan al día hábil siguiente.</p></div><button className="text-action" onClick={exportFlows}><Download size={14} /> Exportar CSV</button></div>
        <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Fecha de pago</th><th>Días</th><th>Factor tiempo</th><th>Cupón</th><th>Amortización</th><th>Flujo total</th><th>Valor presente</th><th>Peso</th></tr></thead><tbody>{result.valuedFlows.map((f, k) => <tr key={`${f.date}-${k}`}><td>{fmtDate(f.date)}</td><td>{f.days}</td><td>{fmt(f.yearFraction, 4)}</td><td>{fmt(f.coupon, 4)}</td><td>{fmt(f.amortization, 4)}</td><td>{fmt(f.total, 4)}</td><td>{fmt(f.presentValue, 4)}</td><td>{fmtPct(f.pvWeight)}</td></tr>)}</tbody></table></div>
      </section>
    </> : <section className="panel-card bond-no-result"><AlertTriangle size={20} /><strong>{inst.info ? 'Título sin cronograma verificado' : 'Falta información para calcular'}</strong><span>{analysis.error}</span></section>}

    {histSymbols.length > 0 && <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">EVOLUCIÓN HISTÓRICA</span><h3>{metricLabels[metric]} · {histSymbols.map((h) => h.id).join(', ')}</h3><p>Se recalcula día por día con el cronograma vigente a cada fecha (liquidación T+1 hábil, precio de cierre limpio de Data912). Las barras sin precio positivo se omiten.</p></div>
        <div className="bx-filters">
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>{(Object.keys(metricLabels) as Metric[]).map((m) => <option key={m} value={m}>{metricLabels[m]}</option>)}</select>
          <div className="bx-ranges">{ranges.map((r) => <button key={r.label} className={rangeMonths === r.months ? 'active' : ''} onClick={() => setRangeMonths(r.months)}>{r.label}</button>)}</div>
          <button className="text-action" onClick={exportHistory}><Download size={14} /> CSV</button>
        </div>
      </div>
      {histSeries.filter((s) => s.status === 'error').map((s) => <div key={s.id} className="bond-inline-message">No se pudo cargar el histórico de {s.symbol}: {s.message}</div>)}
      {histSeries.some((s) => s.status === 'loading') && <div className="bond-inline-message">Cargando históricos de Data912…</div>}
      {chartData.length > 0 ? <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><LineChart data={chartData} margin={{ top: 10, right: 20, bottom: 6, left: 4 }}>
        <CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis dataKey="date" tick={{ fontSize: 10 }} minTickGap={40} tickFormatter={(d) => fmtDate(String(d)).slice(0, 5) + '/' + String(d).slice(2, 4)} />
        <YAxis tick={{ fontSize: 10 }} domain={['auto', 'auto']} tickFormatter={(v) => fmt(Number(v), 1)} /><Tooltip labelFormatter={(d) => fmtDate(String(d))} formatter={(v) => fmt(Number(v), 3)} /><Legend wrapperStyle={{ fontSize: 10 }} />
        {histSymbols.map((h, k) => <Line key={h.id} type="monotone" dataKey={h.id} stroke={COLORS[k % COLORS.length]} dot={false} strokeWidth={h.id === selectedId ? 2.4 : 1.6} connectNulls />)}
      </LineChart></ResponsiveContainer></div> : <div className="bond-empty-flows"><TrendingUp size={21} /><strong>Sin datos históricos para graficar</strong><span>Elegí un título en USD con cronograma verificado o ampliá el rango de fechas.</span></div>}
    </section>}

    <div className="bond-method-note"><Info size={15} /><div><strong>Alcance y cautelas</strong><p>Los cronogramas de Bonares, Globales, Bonares del Tesoro y BOPREAL provienen de prospectos, normas y comunicaciones oficiales y se reconciliaron con los pagos reales de enero y julio de 2026 (AL29, AL30, AL35, AE38, AL41 y GD46). Los títulos marcados “Parcial” o “Sin verificar” tienen datos que no pudieron confirmarse en fuente oficial (ver nota de cada título). Para letras, bonos CER, dólar linked, TAMAR y duales el pago final depende de índices futuros (inflación, tipo de cambio, TAMAR): la TIR es proyectada con el valor que ingreses. La TIR no incorpora default, impuestos, comisiones ni reinversión; no se modelan feriados ni fechas de corte ex-cupón; los cupones mensuales de los Bonares del Tesoro usan el último día hábil aproximado. No constituye asesoramiento de inversión.</p></div></div>
  </>;
}
