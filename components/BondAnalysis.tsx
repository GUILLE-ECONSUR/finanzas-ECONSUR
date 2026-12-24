'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, Info, RefreshCw, Search, TrendingUp } from 'lucide-react';
import {
  Bar as RBar, BarChart, CartesianGrid, ComposedChart, Legend, Line, LineChart, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis, LabelList,
} from 'recharts';
import { num, sortedBars, type Bar } from '@/lib/analytics';
import {
  analyzeBond, historicalIndicators, nextBusinessDay, parseUtcDate, priceAtYield, valueFromPeriods, yearFraction,
  type BondResult, type DayCountConvention, type Flow,
} from '@/lib/fixed-income';
import {
  bondTabs, buildPeriods, catalogAsOf, categoryLabels, curveGroup, instrumentById, instruments, type BondTabId, type Category, type CurveGroup, type Instrument,
} from '@/lib/bond-catalog';
import { cerLegPayoff, makeCerModel, valueCerBond, type CerModel, type CerPoint } from '@/lib/cer';

type Row = Record<string, unknown>;
type PriceField = 'c' | 'px_bid' | 'px_ask' | 'manual';
type Metric = 'ytm' | 'price' | 'parity' | 'duration';
type CurveType = 'ytm-dur' | 'ytm-mat' | 'ytm-wal' | 'parity-ytm' | 'spread' | 'hist' | 'real-cer' | 'be-cer' | 'tem-mat';
type HistState = { status: 'ok' | 'error'; bars: Bar[]; message?: string };
type CerState = { status: 'loading' | 'ok' | 'error'; points: CerPoint[]; descripcion?: string; idVariable?: number; message?: string };
type Val = { result: BondResult | null; real: BondResult | null; flows: Flow[]; error: string | null; coef?: number | null; base?: number | null; payoffCerLeg?: number | null };

const COLORS = ['#2878bd', '#159a80', '#c95b65', '#ba8135', '#8667bd', '#4a5568'];
const GROUP_COLORS: Record<CurveGroup, string> = { Bonares: '#2878bd', Globales: '#159a80', 'Bonares del Tesoro': '#ba8135', BOPREAL: '#8667bd' };
const metricLabels: Record<Metric, string> = { ytm: 'TIR (% efectiva anual)', price: 'Precio limpio', parity: 'Paridad (%)', duration: 'Duration modificada (años)' };
const curveLabels: Record<CurveType, string> = {
  'ytm-dur': 'TIR vs. duration modificada',
  'ytm-mat': 'TIR vs. plazo al vencimiento',
  'ytm-wal': 'TIR vs. vida promedio (WAL)',
  'parity-ytm': 'Paridad vs. TIR',
  spread: 'Spread ley local vs. Nueva York (Bonar − Global)',
  hist: 'Evolución de la curva en el tiempo',
  'real-cer': 'Curva real CER (TIR real vs. plazo)',
  'be-cer': 'Inflación breakeven (curva LECAP vs. curva real CER)',
  'tem-mat': 'TEM implícita vs. plazo al vencimiento',
};
const tabCurves: Record<BondTabId, CurveType[]> = {
  hd: ['ytm-dur', 'ytm-mat', 'ytm-wal', 'parity-ytm', 'spread', 'hist'],
  cer: ['real-cer', 'be-cer', 'ytm-mat'],
  dl: ['ytm-mat'],
  lecap: ['ytm-mat', 'tem-mat'],
  tamar: ['ytm-mat', 'tem-mat'],
  dual: ['ytm-mat'],
  reest: [],
};
const ranges = [{ label: '3M', months: 3 }, { label: '6M', months: 6 }, { label: '1A', months: 12 }, { label: '2A', months: 24 }, { label: 'Todo', months: 0 }];
const histOffsets = [{ label: 'Último dato', months: 0 }, { label: 'Hace 1 mes', months: 1 }, { label: 'Hace 3 meses', months: 3 }, { label: 'Hace 6 meses', months: 6 }, { label: 'Hace 12 meses', months: 12 }];

/* ---------- utilidades ---------- */
function fmt(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
const fmtPct = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${fmt(v * 100, d)}%`);
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function shiftMonths(iso: string, months: number): string {
  const d = parseUtcDate(iso) ?? new Date();
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}
const fmtDate = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
function csvDownload(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const body = [cols.map(esc).join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', body], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
function quotePrice(row: Row | undefined, field: PriceField): number | null {
  if (!row || field === 'manual') return null;
  const v = num(row[field]);
  return v !== null && v > 0 ? v : null;
}
const badge = (v: Instrument['verification']) => v === 'verificado' ? 'Verificado' : v === 'parcial' ? 'Parcial' : 'Sin verificar';
const symbolKind = (inst: Instrument, s: string) => s === inst.id && inst.currency === 'USD' ? 'pesos · se convierte a USD' : /D$/.test(s) && inst.currency === 'USD' ? 'USD MEP' : /C$/.test(s) && inst.currency === 'USD' ? 'USD cable' : inst.currency;

/** Ajuste cuadrático por mínimos cuadrados para la curva suavizada. */
function fitQuadratic(pts: { x: number; y: number }[]): { x: number; y: number }[] {
  if (pts.length < 3) return [];
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const { x, y } of pts) { s0 += 1; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; t0 += y; t1 += x * y; t2 += x * x * y; }
  const m = [[s0, s1, s2, t0], [s1, s2, s3, t1], [s2, s3, s4, t2]];
  for (let i = 0; i < 3; i += 1) {
    let p = i;
    for (let r = i + 1; r < 3; r += 1) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
    [m[i], m[p]] = [m[p], m[i]];
    if (Math.abs(m[i][i]) < 1e-12) return [];
    for (let r = 0; r < 3; r += 1) if (r !== i) { const f = m[r][i] / m[i][i]; for (let c = i; c < 4; c += 1) m[r][c] -= f * m[i][c]; }
  }
  const [a, b, c] = [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
  const xs = pts.map((p) => p.x);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return Array.from({ length: 41 }, (_, k) => { const x = lo + (hi - lo) * k / 40; return { x, y: a + b * x + c * x * x }; });
}

const days360 = (a: string, b: string) => Math.round((yearFraction(a, b, '30/360') ?? 0) * 360);
/** Pago final contractual por 100 VN: LECAP/BONCAP (TEM de emisión) y TAMAR (con TAMAR proyectada). */
function contractPayoff(inst: Instrument, tamarTna: number | undefined): number | null {
  if (inst.fixedRate) return 100 * (1 + inst.fixedRate.tem / 100) ** (days360(inst.fixedRate.issue, inst.maturity) / 30);
  if (inst.tamar && tamarTna !== undefined && Number.isFinite(tamarTna)) {
    const tem = (tamarTna + inst.tamar.margin) / 100 * 30 / 365;
    return 100 * (1 + tem) ** (days360(inst.tamar.issue, inst.maturity) / 30);
  }
  return null;
}
/** Interpolación lineal (extremos fijos) de una curva ordenada por x. */
function interp(pts: { x: number; y: number }[], x: number): number | null {
  if (pts.length < 2) return null;
  if (x <= pts[0].x) return pts[0].y;
  for (let k = 1; k < pts.length; k += 1) if (x <= pts[k].x) { const a = pts[k - 1], b = pts[k]; return a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x || 1); }
  return pts[pts.length - 1].y;
}

/** Valuación unificada de un título del catálogo a un precio limpio. */
function valueInst(inst: Instrument, price: number | null, settlement: string, dayCount: DayCountConvention, cer: CerModel | null, extra: { payoff?: number; issue?: string; tamarTna?: number; dlPayoff?: number }): Val {
  const none = { result: null, real: null, flows: [] as Flow[] };
  if (inst.info) return { ...none, error: 'Este título no tiene un cronograma verificado: se muestra solo la ficha.' };
  if (price === null || price <= 0) return { ...none, error: 'No hay precio: elegí una cotización de Data912 o ingresá un precio manual.' };
  if (inst.category === 'cer') {
    if (!cer) return { ...none, error: 'La serie CER del BCRA no está disponible; no se puede proyectar el ajuste.' };
    const issue = extra.issue || inst.cer?.issue || '';
    const v = valueCerBond(inst, issue, cer, settlement, price, dayCount);
    return { result: v.nominal, real: v.real, flows: v.flows, error: v.error, coef: v.coef, base: v.base, payoffCerLeg: v.payoffCerLeg };
  }
  if (inst.schedule) {
    const { result, error } = valueFromPeriods(buildPeriods(inst), settlement, price, dayCount);
    return { result, real: null, error, flows: buildPeriods(inst).filter((p) => p.pay > settlement).map((p) => ({ date: p.pay, coupon: p.coupon, amortization: p.amortization })) };
  }
  const typed = extra.payoff !== undefined && Number.isFinite(extra.payoff) && extra.payoff > 0 ? extra.payoff : null;
  const p = typed ?? contractPayoff(inst, extra.tamarTna) ?? (extra.dlPayoff && extra.dlPayoff > 0 ? extra.dlPayoff : NaN);
  if (!Number.isFinite(p) || p <= 0) return { ...none, error: inst.tamar ? 'Ingresá la TAMAR proyectada (TNA) o el pago final proyectado por 100 VN para calcular la TIR.' : inst.category === 'dl' ? 'Ingresá el pago final proyectado o el A3500 base y el esperado al vencimiento.' : 'Ingresá el pago final proyectado por 100 VN para calcular la TIR.' };
  const flows: Flow[] = [{ date: inst.maturity, coupon: 0, amortization: p }];
  const { result, error } = analyzeBond({ settlementDate: settlement, cleanPrice: price, accruedInterest: 0, residual: 100, currentRatePct: 0, dayCount, flows });
  return { result, real: null, flows, error };
}

function parseCustomFlows(text: string): { flows: Flow[]; error: string | null } {
  const flows: Flow[] = [];
  for (const [k, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [date, c, a] = line.split(/[;\t\s]+/);
    const coupon = Number((c ?? '0').replace(',', '.'));
    const amortization = Number((a ?? '0').replace(',', '.'));
    if (!parseUtcDate(date ?? '') || !Number.isFinite(coupon) || !Number.isFinite(amortization) || coupon < 0 || amortization < 0) return { flows: [], error: `Línea ${k + 1} inválida: usá "AAAA-MM-DD;cupón;amortización".` };
    flows.push({ date, coupon, amortization });
  }
  return { flows, error: null };
}

function Metric({ label, value, detail, highlight = false }: { label: string; value: string; detail: string; highlight?: boolean }) {
  return <div className={`bond-metric ${highlight ? 'highlight' : ''}`}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

export default function BondAnalysis({ quotes, onRefresh }: { quotes: Row[]; onRefresh: () => void }) {
  const [selectedId, setSelectedId] = useState('AL30');
  const [priceField, setPriceField] = useState<PriceField>('c');
  const [quoteSymbol, setQuoteSymbol] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  const [fxInput, setFxInput] = useState('');
  const [payoffs, setPayoffs] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<BondTabId>('hd');
  const [tamarInput, setTamarInput] = useState('');
  const [dlSpot, setDlSpot] = useState('');
  const [dlFxExp, setDlFxExp] = useState('');
  const [dlBase, setDlBase] = useState<Record<string, string>>({});
  const [refTea, setRefTea] = useState('');
  const [issueOverride, setIssueOverride] = useState<Record<string, string>>({});
  const [customFlows, setCustomFlows] = useState('');
  const [customAccrued, setCustomAccrued] = useState('0');
  const [customResidual, setCustomResidual] = useState('100');
  const [settlementDate, setSettlementDate] = useState(() => nextBusinessDay(today()));
  const [dayCount, setDayCount] = useState<DayCountConvention>('ACT/365');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [search, setSearch] = useState('');
  const [metric, setMetric] = useState<Metric>('ytm');
  const [rangeMonths, setRangeMonths] = useState(12);
  const [compare, setCompare] = useState<string[]>([]);
  const [hist, setHist] = useState<Record<string, HistState | undefined>>({});
  const requested = useRef<Set<string>>(new Set());
  const [cerState, setCerState] = useState<CerState>({ status: 'loading', points: [] });
  const [inflation, setInflation] = useState('');
  const [curveSel, setCurveSel] = useState<CurveType>('ytm-dur');
  const [curveFit, setCurveFit] = useState(true);
  const [histGroup, setHistGroup] = useState<'Globales' | 'Bonares'>('Globales');

  const tabDef = bondTabs.find((t) => t.id === tab) ?? bondTabs[0];
  const tabCats = tabDef.categories;
  const curveOptions = tabCurves[tab];
  const curveType: CurveType = curveOptions.includes(curveSel) ? curveSel : curveOptions[0] ?? 'ytm-mat';
  const tamarNum = tamarInput.trim() === '' ? undefined : Number(tamarInput.replace(',', '.'));

  /* ---------- CER del BCRA ---------- */
  useEffect(() => {
    let cancelled = false;
    fetch('/api/cer')
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(`${data?.error ?? `HTTP ${res.status}`}${Array.isArray(data?.detail) ? ` (${data.detail.join('; ')})` : ''}`);
        const points: CerPoint[] = (data.series as { fecha: string; valor: number }[]).map((p) => ({ date: p.fecha, value: p.valor }));
        if (!cancelled) setCerState({ status: 'ok', points, descripcion: data.descripcion, idVariable: data.idVariable });
      })
      .catch((e: unknown) => { if (!cancelled) setCerState({ status: 'error', points: [], message: e instanceof Error ? e.message : 'Error de consulta.' }); });
    return () => { cancelled = true; };
  }, []);
  const inflationNum = inflation.trim() === '' ? undefined : Number(inflation.replace(',', '.'));
  const cer = useMemo(() => makeCerModel(cerState.points, inflationNum !== undefined && Number.isFinite(inflationNum) ? inflationNum : undefined), [cerState.points, inflationNum]);

  /* ---------- selección ---------- */
  const isCustom = selectedId.startsWith('custom:');
  const customSymbol = isCustom ? selectedId.slice(7) : '';
  const quoteMap = useMemo(() => {
    const m = new Map<string, Row>();
    for (const r of quotes) m.set(String(r.symbol ?? '').toUpperCase(), r);
    return m;
  }, [quotes]);
  const catalogSymbols = useMemo(() => new Set(instruments.flatMap((i) => [i.id, ...i.quoteSymbols]).map((s) => s.toUpperCase())), []);
  const otherSymbols = useMemo(() => Array.from(quoteMap.keys()).filter((s) => !catalogSymbols.has(s)).sort(), [quoteMap, catalogSymbols]);

  const inst: Instrument = isCustom
    ? { id: customSymbol, name: 'Título cargado manualmente', category: 'lecap', currency: 'ARS', maturity: '', verification: 'no-verificado', quoteSymbols: [customSymbol], coupon: 'Flujos ingresados por el usuario', sources: [] }
    : instrumentById(selectedId) ?? instruments[0];
  const availableSymbols = inst.quoteSymbols.filter((s) => quoteMap.has(s.toUpperCase()));
  const activeSymbol = availableSymbols.includes(quoteSymbol) ? quoteSymbol : availableSymbols[0] ?? '';
  const quote = activeSymbol ? quoteMap.get(activeSymbol.toUpperCase()) : undefined;
  const viaArs = !isCustom && inst.currency === 'USD' && activeSymbol === inst.id && priceField !== 'manual';
  const dQuote = viaArs ? quoteMap.get(`${inst.id}D`.toUpperCase()) : undefined;
  const impliedFx = viaArs ? (num(quote?.c) ?? 0) / (num(dQuote?.c) ?? NaN) : NaN;
  const fx = Number(fxInput.replace(',', '.')) || (Number.isFinite(impliedFx) ? impliedFx : NaN);

  let price: number | null;
  if (priceField === 'manual' || (!quote && !isCustom)) price = Number(manualPrice.replace(',', '.')) || null;
  else if (viaArs) { const raw = quotePrice(quote, priceField); price = raw !== null && Number.isFinite(fx) && fx > 0 ? raw / fx : null; }
  else price = quotePrice(quote, priceField);
  if (isCustom && priceField !== 'manual') price = quotePrice(quote, priceField);

  const issue = issueOverride[inst.id] ?? inst.cer?.issue ?? '';
  const payoff = payoffs[inst.id] ?? '';
  const setPayoff = (v: string) => setPayoffs((o) => ({ ...o, [inst.id]: v }));
  const payoffNum = Number(payoff.replace(',', '.'));
  const dlBaseNum = Number((dlBase[inst.id] ?? '').replace(',', '.'));
  const dlFxExpNum = Number(dlFxExp.replace(',', '.'));
  const dlSpotNum = Number(dlSpot.replace(',', '.'));
  const dlPayoff = inst.category === 'dl' && dlBaseNum > 0 && dlFxExpNum > 0 ? 100 * dlFxExpNum / dlBaseNum : undefined;

  let analysis: Val;
  if (isCustom) {
    const parsed = parseCustomFlows(customFlows);
    if (parsed.error) analysis = { result: null, real: null, flows: [], error: parsed.error };
    else if (!parsed.flows.length) analysis = { result: null, real: null, flows: [], error: 'Ingresá los flujos futuros (uno por línea: AAAA-MM-DD;cupón;amortización, por 100 VN).' };
    else if (price === null) analysis = { result: null, real: null, flows: [], error: 'No hay precio: elegí una cotización o ingresá un precio manual.' };
    else {
      const { result, error } = analyzeBond({ settlementDate, cleanPrice: price, accruedInterest: Number(customAccrued.replace(',', '.')) || 0, residual: Number(customResidual.replace(',', '.')) || 100, currentRatePct: 0, dayCount, flows: parsed.flows });
      analysis = { result, real: null, flows: parsed.flows, error };
    }
  } else analysis = valueInst(inst, price, settlementDate, dayCount, cer, { payoff: payoffNum, issue, tamarTna: tamarNum, dlPayoff });
  const result = analysis.result;
  const sensitivity = result ? [200, 100, 50, 25, -25, -50, -100, -200].map((bps) => {
    const y = result.yield + bps / 10_000;
    const p = priceAtYield(analysis.flows, settlementDate, dayCount, y);
    return { bps, y, p, ch: p === null ? null : (p / result.dirtyPrice - 1) * 100 };
  }) : [];
  const cerLeg = inst.category === 'dual' && cer && inst.cer?.issue ? cerLegPayoff(cer, issueOverride[inst.id] ?? inst.cer.issue, inst.maturity) : null;
  const usdPriceWarning = !isCustom && inst.currency === 'USD' && price !== null && (price > 200 || price < 5);

  /* ---------- valuación de todo el catálogo (panel y curvas) ---------- */
  const rowVals = useMemo(() => {
    const map = new Map<string, { price: number; val: Val; symbol: string }>();
    for (const i of instruments) {
      const typedPayoff = Number((payoffs[i.id] ?? '').replace(',', '.'));
      const calculable = i.schedule || i.category === 'cer' || i.fixedRate || (i.tamar && tamarNum !== undefined) || typedPayoff > 0;
      if (i.info || !calculable) continue;
      const sym = i.quoteSymbols.find((s) => quoteMap.has(s.toUpperCase()) && !(s === i.id && i.currency === 'USD'));
      const p = sym ? quotePrice(quoteMap.get(sym.toUpperCase()), priceField === 'manual' ? 'c' : priceField) : null;
      if (!sym || !p) continue;
      map.set(i.id, { price: p, symbol: sym, val: valueInst(i, p, settlementDate, dayCount, cer, { payoff: typedPayoff, tamarTna: tamarNum }) });
    }
    return map;
  }, [quoteMap, priceField, settlementDate, dayCount, cer, payoffs, tamarNum]);

  const listed = instruments.filter((i) => tabCats.includes(i.category) && (category === 'all' || i.category === category)
    && (!search.trim() || `${i.id} ${i.name}`.toLowerCase().includes(search.trim().toLowerCase())));

  /* ---------- históricos ---------- */
  const symbolFor = (id: string) => {
    const i = instrumentById(id);
    return i ? (i.quoteSymbols.find((s) => quoteMap.has(s.toUpperCase()) && !(s === i.id && i.currency === 'USD')) ?? i.quoteSymbols[0]) : id;
  };
  const histGroupIds = curveType === 'hist'
    ? instruments.filter((i) => i.category === 'usd' && (histGroup === 'Globales' ? i.id.startsWith('GD') : !i.id.startsWith('GD'))).map((i) => i.id)
    : [];
  const mainHistIds = Array.from(new Set([selectedId, ...compare])).filter((id) => instrumentById(id));
  const allHistIds = Array.from(new Set([...mainHistIds, ...histGroupIds]));
  const wantedKey = allHistIds.map(symbolFor).join('|');
  const mainKey = mainHistIds.join('|');
  const groupKey = histGroupIds.join('|');

  useEffect(() => {
    let cancelled = false;
    for (const symbol of wantedKey.split('|').filter(Boolean)) {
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
  }, [wantedKey]);

  const indicators = useMemo(() => {
    const out = new Map<string, ReturnType<typeof historicalIndicators>>();
    for (const id of allHistIds) {
      const i = instrumentById(id);
      const h = hist[symbolFor(id)];
      if (!i || h?.status !== 'ok') continue;
      const fixedPay = contractPayoff(i, undefined);
      const rows = i.schedule && !i.cer
        ? historicalIndicators(buildPeriods(i), h.bars, dayCount)
        : fixedPay !== null
          ? h.bars.filter((b) => b.date && num(b.c) && Number(b.c) > 0).map((b) => {
            const date = String(b.date).slice(0, 10);
            const d = yearFraction(date, i.maturity, 'ACT/365');
            const price = Number(b.c);
            return { date, price, ytm: d && d > 0.01 ? ((fixedPay / price) ** (1 / d) - 1) * 100 : null, parity: null, duration: null, dirty: null };
          })
          : h.bars.filter((b) => b.date && num(b.c) && Number(b.c) > 0).map((b) => ({ date: String(b.date).slice(0, 10), price: Number(b.c), ytm: null, parity: null, duration: null, dirty: null }));
      out.set(id, rows);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hist, dayCount, wantedKey]);

  const histSeries = mainHistIds.map((id) => {
    const h = hist[symbolFor(id)];
    const cutoff = rangeMonths ? shiftMonths(today(), rangeMonths) : '';
    return { id, symbol: symbolFor(id), status: h?.status ?? 'loading', message: h?.message, rows: (indicators.get(id) ?? []).filter((r) => r.date >= cutoff) };
  });
  const pickMetric = (r: { ytm: number | null; price: number; parity: number | null; duration: number | null }, m: Metric) => m === 'ytm' ? r.ytm : m === 'price' ? r.price : m === 'parity' ? r.parity : r.duration;
  const effMetric: Metric = histSeries.some((s) => s.rows.some((r) => pickMetric(r, metric) !== null)) || histSeries.every((s) => s.status !== 'ok') ? metric : 'price';
  const chartData = useMemo(() => {
    const map = new Map<string, Record<string, number | string | null>>();
    for (const s of histSeries) for (const r of s.rows) {
      const row = map.get(r.date) ?? { date: r.date };
      row[s.id] = effMetric === 'ytm' ? r.ytm : effMetric === 'price' ? r.price : effMetric === 'parity' ? r.parity : r.duration;
      map.set(r.date, row);
    }
    return Array.from(map.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicators, effMetric, rangeMonths, mainKey]);

  /* ---------- curvas ---------- */
  const curvePoints = useMemo(() => {
    const pts: { id: string; group: string; x: number; y: number }[] = [];
    for (const [id, rv] of rowVals) {
      const i = instrumentById(id)!;
      if (!tabCats.includes(i.category)) continue;
      const g = tab === 'hd' ? curveGroup(i) : categoryLabels[i.category];
      const r = rv.val.result;
      if (!g || !r) continue;
      const years = yearFraction(settlementDate, i.maturity, 'ACT/365') ?? 0;
      const x = curveType === 'ytm-dur' ? r.modifiedDuration : curveType === 'ytm-wal' ? r.wal : curveType === 'parity-ytm' ? r.yield * 100 : years;
      const y = curveType === 'parity-ytm' ? r.parity : curveType === 'tem-mat' ? ((1 + r.yield) ** (1 / 12) - 1) * 100 : r.yield * 100;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push({ id, group: g, x, y });
    }
    return pts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowVals, curveType, settlementDate, tab]);
  /** Curva LECAP (TIR vs. plazo) para interpolar la tasa fija en pesos de referencia. */
  const lecapCurve = useMemo(() => {
    const pts: { x: number; y: number }[] = [];
    for (const [id, rv] of rowVals) {
      const i = instrumentById(id)!;
      if (i.category !== 'lecap' || !i.fixedRate || !rv.val.result) continue;
      const x = yearFraction(settlementDate, i.maturity, 'ACT/365') ?? 0;
      if (x > 0.02) pts.push({ x, y: rv.val.result.yield * 100 });
    }
    return pts.sort((a, b) => a.x - b.x);
  }, [rowVals, settlementDate]);
  const realCerPoints = useMemo(() => {
    const pts: { id: string; x: number; y: number }[] = [];
    for (const [id, rv] of rowVals) {
      const i = instrumentById(id)!;
      if (i.category !== 'cer' || !rv.val.real) continue;
      pts.push({ id, x: yearFraction(settlementDate, i.maturity, 'ACT/365') ?? 0, y: rv.val.real.yield * 100 });
    }
    return pts.sort((a, b) => a.x - b.x);
  }, [rowVals, settlementDate]);
  const beCerPoints = realCerPoints.flatMap((p) => { const l = interp(lecapCurve, p.x); return l === null ? [] : [{ id: p.id, x: p.x, y: ((1 + l / 100) / (1 + p.y / 100) - 1) * 100 }]; });
  const spreadRows = useMemo(() => ['29', '30', '35', '38', '41'].flatMap((b) => {
    const al = rowVals.get(b === '38' ? 'AE38' : `AL${b}`)?.val.result;
    const gd = rowVals.get(`GD${b}`)?.val.result;
    return al && gd ? [{ pair: `${b === '38' ? 'AE38' : `AL${b}`} / GD${b}`, bps: (al.yield - gd.yield) * 10_000 }] : [];
  }), [rowVals]);
  const histCurves = useMemo(() => histOffsets.map((o) => {
    const target = shiftMonths(today(), o.months);
    const pts = histGroupIds.flatMap((id) => {
      const rows = indicators.get(id) ?? [];
      let r = null as (typeof rows)[number] | null;
      for (const x of rows) if (x.date <= target && x.ytm !== null && x.duration !== null) r = x;
      return r && r.ytm !== null && r.duration !== null ? [{ id, x: r.duration, y: r.ytm }] : [];
    }).sort((a, b) => a.x - b.x);
    return { label: o.label, pts };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [indicators, groupKey]);
  const fit = useMemo(() => (curveFit && curveType !== 'spread' && curveType !== 'hist' && curveType !== 'real-cer' && curveType !== 'be-cer' ? fitQuadratic(curvePoints) : []), [curveFit, curveType, curvePoints]);
  const xLabel: Record<CurveType, string> = { 'ytm-dur': 'Duration modificada (años)', 'ytm-mat': 'Plazo al vencimiento (años)', 'ytm-wal': 'Vida promedio (años)', 'parity-ytm': 'TIR (%)', spread: '', hist: 'Duration modificada (años)', 'real-cer': 'Plazo al vencimiento (años)', 'be-cer': 'Plazo al vencimiento (años)', 'tem-mat': 'Plazo al vencimiento (años)' };
  const yLabel = curveType === 'parity-ytm' ? 'Paridad (%)' : curveType === 'real-cer' ? 'TIR real (% sobre CER)' : curveType === 'be-cer' ? 'Inflación breakeven (% anual)' : curveType === 'tem-mat' ? 'TEM implícita (%)' : 'TIR (% efectiva anual)';

  const switchTab = (id: BondTabId) => {
    const def = bondTabs.find((t) => t.id === id) ?? bondTabs[0];
    const inTab = instruments.filter((i) => def.categories.includes(i.category));
    const withQuote = inTab.find((i) => !i.info && i.quoteSymbols.some((q) => quoteMap.has(q.toUpperCase())));
    setTab(id); setCategory('all'); setCompare([]); setSearch('');
    setSelectedId((withQuote ?? inTab.find((i) => !i.info) ?? inTab[0]).id);
  };
  const toggleCompare = (id: string) => setCompare((c) => c.includes(id) ? c.filter((x) => x !== id) : c.length >= 4 ? c : [...c, id]);
  const exportFlows = () => {
    if (!result) return;
    csvDownload(`${inst.id}-flujos-y-valoracion.csv`, result.valuedFlows.map((f) => ({ ticker: inst.id, fecha_pago: f.date, dias: f.days, cupon: f.coupon, amortizacion: f.amortization, flujo_total: f.total, factor_tiempo: f.yearFraction, valor_presente: f.presentValue, ponderacion: f.pvWeight })));
  };
  const exportHistory = () => csvDownload('bonos-historico-tir.csv', histSeries.flatMap((s) => s.rows.map((r) => ({ ticker: s.id, simbolo: s.symbol, fecha: r.date, precio_limpio: r.price, precio_sucio: r.dirty, tir_efectiva_anual_pct: r.ytm, paridad_pct: r.parity, duration_modificada: r.duration }))));
  const exportCurve = () => csvDownload('curva-bonos.csv', rowVals.size ? Array.from(rowVals.entries()).map(([id, rv]) => ({ ticker: id, simbolo: rv.symbol, precio: rv.price, tir_pct: rv.val.result ? rv.val.result.yield * 100 : '', tir_real_pct: rv.val.real ? rv.val.real.yield * 100 : '', duration_mod: rv.val.result?.modifiedDuration ?? '', wal: rv.val.result?.wal ?? '', paridad_pct: rv.val.result?.parity ?? '' })) : []);

  const grouped = (Object.keys(categoryLabels) as Category[]).filter((c) => tabCats.includes(c)).map((c) => ({ c, items: instruments.filter((i) => i.category === c) })).filter((g) => g.items.length);
  const groupsPresent = Array.from(new Set(curvePoints.map((p) => p.group)));

  return <>
    <div className="section-heading">
      <div><div className="eyebrow">RENTA FIJA · TÍTULOS PÚBLICOS ARGENTINOS</div><h2>Análisis de bonos</h2><p>Elegí el tipo de bono: cada solapa tiene su panel de títulos, su análisis específico, sus curvas y su gráfico histórico, con flujos de fondos del catálogo conciliado con el MECON.</p></div>
      <button className="secondary-button" onClick={onRefresh}><RefreshCw size={15} /> Actualizar cotizaciones</button>
    </div>

    <nav className="bx-tabs" aria-label="Tipos de bono">
      {bondTabs.map((t) => <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => switchTab(t.id)}>{t.label}<small>{instruments.filter((i) => t.categories.includes(i.category)).length}</small></button>)}
    </nav>
    <div className="bx-tab-blurb">{tabDef.blurb}</div>

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">PARÁMETROS GENERALES</span><h3>Liquidación, base de días, precio e inflación proyectada</h3></div><span className="data-count">{quotes.length} especies en Data912 · catálogo al {fmtDate(catalogAsOf)}</span></div>
      <div className="bx-grid four">
        <label><span>FECHA DE LIQUIDACIÓN</span><input type="date" value={settlementDate} onChange={(e) => setSettlementDate(e.target.value)} /></label>
        <label><span>BASE DE DESCUENTO DE LA TIR</span><select value={dayCount} onChange={(e) => setDayCount(e.target.value as DayCountConvention)}><option value="ACT/365">ACT/365 (convención de mercado)</option><option value="ACT/360">ACT/360</option><option value="30/360">30/360</option></select></label>
        <label><span>PRECIO A UTILIZAR</span><select value={priceField} onChange={(e) => setPriceField(e.target.value as PriceField)}><option value="c">Último (Data912)</option><option value="px_bid">Bid (punta compradora)</option><option value="px_ask">Ask (punta vendedora)</option><option value="manual">Manual</option></select></label>
        <label><span>INFLACIÓN MENSUAL PROYECTADA (%) · CER</span><input type="number" step="0.01" value={inflation} onChange={(e) => setInflation(e.target.value)} placeholder={cer ? `Implícita: ${fmt(cer.impliedMonthlyPct, 2)}` : 'Esperando serie CER'} /></label>
        {tab === 'tamar' && <label><span>TAMAR PROYECTADA (TNA %)</span><input type="number" step="0.1" value={tamarInput} onChange={(e) => setTamarInput(e.target.value)} placeholder="Ej. 28,5" /></label>}
        {tab === 'dl' && <label><span>A3500 ACTUAL ($/USD)</span><input type="number" step="0.01" value={dlSpot} onChange={(e) => setDlSpot(e.target.value)} placeholder="Ej. 1.480" /></label>}
        {tab === 'dl' && <label><span>A3500 ESPERADO AL VENCIMIENTO</span><input type="number" step="0.01" value={dlFxExp} onChange={(e) => setDlFxExp(e.target.value)} placeholder="Ej. 1.650" /></label>}
        {tab === 'dl' && <label><span>TASA DE REFERENCIA (TEA %)</span><input type="number" step="0.1" value={refTea} onChange={(e) => setRefTea(e.target.value)} placeholder={interp(lecapCurve, yearFraction(settlementDate, inst.maturity, 'ACT/365') ?? 0) !== null ? `Curva LECAP: ${fmt(interp(lecapCurve, yearFraction(settlementDate, inst.maturity, 'ACT/365') ?? 0), 1)}` : 'Ej. 30'} /></label>}
      </div>
      <div className={`bond-inline-message ${cerState.status === 'error' ? 'bx-warn' : ''}`}>
        {cerState.status === 'loading' && 'Consultando la serie CER del BCRA…'}
        {cerState.status === 'error' && <>No se pudo obtener la serie CER del BCRA: {cerState.message}. Los títulos CER no se valúan hasta que la API responda (podés ajustar BCRA_CER_ID en Vercel si el id de variable cambió).</>}
        {cerState.status === 'ok' && cer && <>CER oficial BCRA ({cerState.descripcion}, variable {cerState.idVariable}): último valor {fmt(cer.lastValue, 4)} al {fmtDate(cer.lastDate)}. Más allá de esa fecha se proyecta con inflación mensual de {fmt(cer.monthlyPct, 2)}%{inflationNum === undefined ? ' (la implícita en la última ventana publicada)' : ' (supuesto ingresado)'}; los flujos de los CER se ajustan con el CER de 10 días hábiles antes.</>}
      </div>
      <p className="bond-source-note"><AlertTriangle size={13} /> Data912 declara datos con demora (caché de hasta ~2 horas) y fines educativos: el “tiempo real” es el de su último dato. El interés corrido usa 30/360 sobre el residual; los feriados no se incorporan al calendario (solo fines de semana).</p>
    </section>

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">PANEL DE TÍTULOS</span><h3>{tabDef.label} · TIR a la cotización seleccionada</h3></div>
        <div className="bx-filters">
          <div className="bx-search"><Search size={13} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar ticker o nombre" /></div>
          {tabCats.length > 1 && <select value={category} onChange={(e) => setCategory(e.target.value as Category | 'all')}><option value="all">Todas las categorías</option>{tabCats.map((c) => <option key={c} value={c}>{categoryLabels[c]}</option>)}</select>}
          <button className="text-action" onClick={exportCurve}><Download size={14} /> CSV</button>
        </div>
      </div>
      <div className="table-scroll bx-table-wrap"><table className="data-table full-table bx-table"><thead><tr><th>Ticker</th><th>Título</th><th>Vencimiento</th><th>Rendimiento / cupón</th><th>Precio</th><th>TIR</th><th>Dur. mod.</th><th>Paridad</th><th>Datos</th><th>Comparar</th></tr></thead><tbody>
        {listed.map((i) => {
          const rv = rowVals.get(i.id);
          const r = rv?.val.result;
          const real = rv?.val.real;
          return <tr key={i.id} className={`bx-row ${i.id === selectedId ? 'selected' : ''}`} onClick={() => setSelectedId(i.id)}>
            <td><strong>{i.id}</strong></td><td>{i.name}</td><td>{fmtDate(i.maturity)}</td><td className="bx-coupon">{i.coupon}</td>
            <td>{rv ? fmt(rv.price, 2) : '—'}</td>
            <td>{real ? <>{fmt(real.yield * 100, 2)}% <small className="bx-real">real</small></> : r ? `${fmt(r.yield * 100, 2)}%` : '—'}</td>
            <td>{r ? fmt(r.modifiedDuration, 2) : '—'}</td><td>{r ? `${fmt(r.parity, 1)}%` : '—'}</td>
            <td><span className={`bx-badge ${i.verification}`}>{badge(i.verification)}</span></td>
            <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={compare.includes(i.id)} onChange={() => toggleCompare(i.id)} disabled={!compare.includes(i.id) && compare.length >= 4} aria-label={`Comparar ${i.id}`} /></td>
          </tr>;
        })}
      </tbody></table></div>
      <div className="bond-panel-footnote">Con cronograma verificado y cotización en dólares (D o C) se valúan solos los Bonares, Globales, Bonares del Tesoro y BOPREAL; los CER, con la serie del BCRA (la TIR del panel es la real); el resto requiere el pago final proyectado. Cualquier otra especie de Data912 está disponible en el selector del título con carga manual de flujos.</div>
    </section>

    {curveOptions.length > 0 && <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">CURVAS DE RENTA FIJA · {tabDef.label.toUpperCase()}</span><h3>{curveLabels[curveType]}</h3><p>Se calcula con la cotización y la fecha de liquidación elegidas arriba. Cada punto es un título con cronograma verificado y precio en Data912.</p></div>
        <div className="bx-filters">
          <select value={curveType} onChange={(e) => setCurveSel(e.target.value as CurveType)}>{curveOptions.map((c) => <option key={c} value={c}>{curveLabels[c]}</option>)}</select>
          {(curveType === 'ytm-dur' || curveType === 'ytm-mat' || curveType === 'ytm-wal' || curveType === 'parity-ytm' || curveType === 'tem-mat') && <label className="bx-check"><input type="checkbox" checked={curveFit} onChange={(e) => setCurveFit(e.target.checked)} /> Curva ajustada</label>}
          {curveType === 'hist' && <select value={histGroup} onChange={(e) => setHistGroup(e.target.value as 'Globales' | 'Bonares')}><option value="Globales">Globales (ley NY)</option><option value="Bonares">Bonares (ley local)</option></select>}
        </div>
      </div>
      {curveType === 'spread' ? (spreadRows.length ? <div className="bx-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={spreadRows} margin={{ top: 10, right: 20, bottom: 6, left: 4 }}><CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis dataKey="pair" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} unit=" pb" /><Tooltip formatter={(v) => `${fmt(Number(v), 0)} pb`} /><RBar dataKey="bps" name="Spread (pb)" fill="#2878bd" /></BarChart></ResponsiveContainer></div> : <div className="bond-empty-flows"><TrendingUp size={21} /><strong>Faltan cotizaciones</strong><span>Se necesitan las cotizaciones del Bonar y del Global de cada par.</span></div>)
        : curveType === 'real-cer' || curveType === 'be-cer' ? ((curveType === 'real-cer' ? realCerPoints : beCerPoints).length ? <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><ComposedChart margin={{ top: 14, right: 24, bottom: 18, left: 4 }}><CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis type="number" dataKey="x" name="Plazo" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: xLabel[curveType], position: 'insideBottom', offset: -8, fontSize: 10 }} /><YAxis type="number" dataKey="y" name={yLabel} unit="%" tick={{ fontSize: 10 }} domain={['auto', 'auto']} /><Tooltip formatter={(v) => fmt(Number(v), 2)} /><Scatter name={curveType === 'real-cer' ? 'TIR real' : 'Breakeven'} data={curveType === 'real-cer' ? realCerPoints : beCerPoints} fill="#159a80"><LabelList dataKey="id" position="top" style={{ fontSize: 9, fill: '#5d7187' }} /></Scatter></ComposedChart></ResponsiveContainer></div> : <div className="bond-empty-flows"><TrendingUp size={21} /><strong>Sin datos para la curva</strong><span>{curveType === 'be-cer' ? 'Requiere al menos dos LECAP/BONCAP con cotización (curva de tasa fija) además de los CER con cotización y la serie del BCRA.' : 'Requiere la serie CER del BCRA, fecha de emisión conocida y cotización en Data912.'}</span></div>)
        : curveType === 'hist' ? <>
          {histGroupIds.some((id) => !indicators.get(id)) && <div className="bond-inline-message">Cargando históricos de Data912 para la curva…</div>}
          <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><ComposedChart margin={{ top: 14, right: 24, bottom: 18, left: 4 }}><CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis type="number" dataKey="x" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: xLabel.hist, position: 'insideBottom', offset: -8, fontSize: 10 }} /><YAxis type="number" dataKey="y" unit="%" tick={{ fontSize: 10 }} domain={['auto', 'auto']} /><Tooltip formatter={(v) => fmt(Number(v), 2)} /><Legend verticalAlign="top" wrapperStyle={{ fontSize: 10 }} />
            {histCurves.map((c, k) => c.pts.length > 1 && <Line key={c.label} data={c.pts} dataKey="y" name={c.label} type="monotone" stroke={COLORS[k % COLORS.length]} strokeWidth={k === 0 ? 2.6 : 1.6} dot={{ r: 3 }} isAnimationActive={false} />)}
          </ComposedChart></ResponsiveContainer></div></>
        : curvePoints.length > 1 ? <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><ComposedChart margin={{ top: 14, right: 24, bottom: 18, left: 4 }}><CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis type="number" dataKey="x" name="x" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: xLabel[curveType], position: 'insideBottom', offset: -8, fontSize: 10 }} /><YAxis type="number" dataKey="y" name={yLabel} tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: yLabel, angle: -90, position: 'insideLeft', fontSize: 10 }} /><Tooltip formatter={(v) => fmt(Number(v), 2)} /><Legend verticalAlign="top" wrapperStyle={{ fontSize: 10 }} />
          {groupsPresent.map((g) => <Scatter key={g} name={g} data={curvePoints.filter((p) => p.group === g)} fill={GROUP_COLORS[g as CurveGroup] ?? COLORS[groupsPresent.indexOf(g) % COLORS.length]}><LabelList dataKey="id" position="top" style={{ fontSize: 9, fill: '#5d7187' }} /></Scatter>)}
          {fit.length > 0 && <Line data={fit} dataKey="y" name="Curva ajustada" stroke="#94a3b8" strokeDasharray="5 4" dot={false} isAnimationActive={false} legendType="plainline" />}
        </ComposedChart></ResponsiveContainer></div> : <div className="bond-empty-flows"><TrendingUp size={21} /><strong>Sin cotizaciones suficientes</strong><span>{tab === 'hd' ? 'Necesito al menos dos títulos en USD con cotización D o C en Data912.' : tab === 'tamar' ? 'Ingresá la TAMAR proyectada (TNA) y necesito al menos dos títulos con cotización en Data912.' : tab === 'dl' || tab === 'dual' ? 'Estos títulos requieren el pago final proyectado: cargalo en cada título (solapa inferior) para que aparezcan en la curva.' : 'Necesito al menos dos títulos con cotización en Data912.'}</span></div>}
    </section>}

    <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">TÍTULO SELECCIONADO</span><h3>{isCustom ? `${customSymbol} · carga manual de flujos` : `${inst.id} · ${inst.name}`}</h3>{!isCustom && <p>{categoryLabels[inst.category]} · vence {fmtDate(inst.maturity)} · {inst.law ?? 'ley no verificada'} · {inst.coupon}</p>}</div>{!isCustom && <span className={`bx-badge ${inst.verification}`}>{badge(inst.verification)}</span>}</div>
      <div className="bx-grid">
        <label className="bx-span2"><span>TÍTULO · {instruments.length} DEL CATÁLOGO{otherSymbols.length ? ` + ${otherSymbols.length} ESPECIES DE DATA912` : ''}</span>
          <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
            {grouped.map((g) => <optgroup key={g.c} label={categoryLabels[g.c]}>{g.items.map((i) => <option key={i.id} value={i.id}>{i.id} · {i.name} · vto {fmtDate(i.maturity)}</option>)}</optgroup>)}
            {otherSymbols.length > 0 && <optgroup label="Otras especies de Data912 (flujos manuales)">{otherSymbols.map((s) => <option key={s} value={`custom:${s}`}>{s}</option>)}</optgroup>}
          </select></label>
        <label><span>SÍMBOLO DE COTIZACIÓN</span>{availableSymbols.length ? <select value={activeSymbol} onChange={(e) => setQuoteSymbol(e.target.value)}>{availableSymbols.map((s) => <option key={s} value={s}>{s} · {isCustom ? 'Data912' : symbolKind(inst, s)}</option>)}</select> : <input disabled value="Sin cotización en Data912" />}</label>
      </div>
      <div className="bx-grid" style={{ marginTop: 11 }}>
        {priceField === 'manual' || !quote
          ? <label><span>PRECIO LIMPIO MANUAL · {inst.currency} / 100 VN</span><input type="number" min="0" step="0.0001" value={manualPrice} onChange={(e) => { setManualPrice(e.target.value); setPriceField('manual'); }} placeholder="Ej. 72,50" /></label>
          : <div className="bx-quote"><span>COTIZACIÓN {viaArs ? '(EN PESOS → USD)' : ''}</span><strong>{price !== null ? fmt(price, 4) : '—'}</strong><small>{`Último ${fmt(num(quote.c), 4)} · bid ${fmt(num(quote.px_bid), 4)} · ask ${fmt(num(quote.px_ask), 4)} · var. ${fmt(num(quote.pct_change), 2)}%`}</small></div>}
        {viaArs && <label><span>TIPO DE CAMBIO ARS/USD</span><input type="number" min="0" step="0.01" value={fxInput} onChange={(e) => setFxInput(e.target.value)} placeholder={Number.isFinite(impliedFx) ? `Implícito ${inst.id}/${inst.id}D: ${fmt(impliedFx, 2)}` : 'Ingresá el tipo de cambio'} /></label>}
        {!isCustom && inst.manual && inst.category !== 'cer' && <label><span>{inst.fixedRate || inst.tamar || dlPayoff ? 'PAGO FINAL POR 100 VN (VACÍO = CONTRACTUAL / PROYECTADO)' : inst.manual.label.toUpperCase()}</span><input type="number" min="0" step="0.0001" value={payoff} onChange={(e) => setPayoff(e.target.value)} placeholder={contractPayoff(inst, tamarNum) !== null ? `Contractual: ${fmt(contractPayoff(inst, tamarNum), 4)}` : dlPayoff ? `Con A3500: ${fmt(dlPayoff, 4)}` : 'Ej. 128,40'} /></label>}
        {!isCustom && inst.category === 'dl' && <label><span>A3500 BASE (EMISIÓN)</span><input type="number" min="0" step="0.01" value={dlBase[inst.id] ?? ''} onChange={(e) => setDlBase((o) => ({ ...o, [inst.id]: e.target.value }))} placeholder="Ej. 1.390" /></label>}
        {!isCustom && inst.cer && <label><span>FECHA DE EMISIÓN · DEFINE EL CER BASE ({inst.cer.issueSource})</span><input type="date" value={issue} onChange={(e) => setIssueOverride((o) => ({ ...o, [inst.id]: e.target.value }))} /></label>}
      </div>
      {isCustom && <div className="bx-grid" style={{ marginTop: 11 }}>
        <label className="bx-span2"><span>FLUJOS FUTUROS POR 100 VN · UNO POR LÍNEA: AAAA-MM-DD;CUPÓN;AMORTIZACIÓN</span><textarea className="bx-textarea" rows={5} value={customFlows} onChange={(e) => setCustomFlows(e.target.value)} placeholder={'2027-01-11;0,24;8\n2027-07-09;0,21;8'} /></label>
        <div className="bx-stack"><label><span>INTERÉS CORRIDO</span><input type="number" step="0.0001" value={customAccrued} onChange={(e) => setCustomAccrued(e.target.value)} /></label><label><span>RESIDUAL DE CAPITAL</span><input type="number" step="0.0001" value={customResidual} onChange={(e) => setCustomResidual(e.target.value)} /></label></div>
      </div>}
      {cerLeg !== null && <div className="bond-inline-message">Pata CER de este dual: pagaría {fmt(cerLeg, 2)} por 100 VN al vencimiento con la inflación proyectada. El título paga el mayor entre esa pata y TAMAR + 3%: ingresá el pago esperado. <button className="text-action" onClick={() => setPayoff(String(cerLeg.toFixed(4)))}>Usar pata CER</button></div>}
      {inst.notes && <div className="bond-inline-message">{inst.notes}</div>}
      {usdPriceWarning && <div className="bond-inline-message">El precio ({fmt(price, 2)}) parece fuera de escala para un bono en USD por 100 VN. Verificá que sea la cotización D o C o el tipo de cambio de conversión.</div>}
      {!availableSymbols.length && !isCustom && <div className="bond-quote-missing"><Info size={15} /> No hay cotización para {inst.quoteSymbols.slice(0, 3).join(' / ')} en el panel de Data912. Podés ingresar un precio manual.</div>}
    </section>

    {result ? <>
      <div className="bond-results-heading"><div><span className="eyebrow">RESULTADOS · {inst.id} · LIQUIDACIÓN {fmtDate(settlementDate)}</span><h3>Indicadores de renta fija</h3><p>TIR efectiva anual a precio sucio. {inst.category === 'cer' ? 'La TIR nominal usa el CER proyectado; la TIR real no depende de la inflación proyectada.' : inst.manual ? 'Calculada sobre el pago final ingresado: es una TIR proyectada.' : 'Flujos del cronograma contractual.'}</p></div><span className="bond-result-stamp">{inst.currency} · {dayCount}</span></div>
      <div className="bond-metrics-grid">
        {analysis.real && <Metric label="TIR REAL (SOBRE CER)" value={fmtPct(analysis.real.yield)} detail={`Coeficiente CER ${fmt(analysis.coef ?? NaN, 4)} · base ${fmt(analysis.base ?? NaN, 4)}`} highlight />}
        <Metric label={analysis.real ? 'TIR NOMINAL (CER PROYECTADO)' : 'TIR EFECTIVA ANUAL'} value={fmtPct(result.yield)} detail={`Equivale a TNA semestral ${fmtPct(result.yieldSemiannualTna)}`} highlight={!analysis.real} />
        <Metric label="DURATION MACAULAY" value={`${fmt(result.macaulayDuration, 3)} años`} detail="Plazo medio ponderado de los flujos" />
        <Metric label="DURATION MODIFICADA" value={`${fmt(result.modifiedDuration, 3)} años`} detail="Sensibilidad aproximada del precio a la TIR" />
        <Metric label="VIDA PROMEDIO (WAL)" value={`${fmt(result.wal, 3)} años`} detail="Plazo medio ponderado por amortizaciones" />
        <Metric label="PARIDAD" value={`${fmt(result.parity, 2)}%`} detail={result.parity < 100 ? 'Bajo la par' : result.parity > 100 ? 'Sobre la par' : 'A la par'} />
        <Metric label="VALOR TÉCNICO" value={fmt(result.technicalValue, 4)} detail={inst.category === 'cer' ? 'Residual ajustado por CER + interés corrido' : 'Residual de capital + interés corrido'} />
        <Metric label="PRECIO SUCIO" value={fmt(result.dirtyPrice, 4)} detail={`Limpio ${fmt(result.cleanPrice, 4)} + corrido ${fmt(result.accruedInterest, 4)}`} />
        <Metric label="CUPÓN CORRIENTE" value={result.currentYield === null ? '—' : `${fmt(result.currentYield, 2)}%`} detail="Cupón anual sobre residual / precio limpio" />
        <Metric label="CONVEXIDAD" value={fmt(result.convexity, 3)} detail="Curvatura de la relación precio–TIR" />
        <Metric label="DV01" value={fmt(result.dv01, 5)} detail="Cambio de precio por 1 pb de TIR" />
      </div>

      {(tab === 'lecap' || tab === 'tamar') && (() => {
        const fp = analysis.flows[analysis.flows.length - 1]?.amortization ?? null;
        const days = yearFraction(settlementDate, inst.maturity, 'ACT/365');
        const dd = days === null ? null : Math.round(days * 365);
        const dirty = result.dirtyPrice;
        const tem = (1 + result.yield) ** (30 / 365) - 1;
        const tna = fp !== null && dd ? (fp / dirty - 1) * 365 / dd : null;
        const tnaEq = tem * 365 / 30;
        const spread = inst.tamar && tamarNum !== undefined ? (tnaEq * 100 - tamarNum) * 100 : null;
        return <div className="bx-spec">
          <div className="bond-panel-heading"><div><span className="eyebrow">ANÁLISIS ESPECÍFICO · {tabDef.label.toUpperCase()}</span><h3>Tasas implícitas y pago final</h3><p>{inst.fixedRate ? `Pago final contractual: 100 × (1 + ${fmt(inst.fixedRate.tem, 2)}%)^(días 30/360 / 30), emisión ${fmtDate(inst.fixedRate.issue)}.` : inst.tamar ? `TAMAR + ${fmt(inst.tamar.margin, 1)}% capitalizable (emisión ${fmtDate(inst.tamar.issue)}). El pago final surge de la TAMAR proyectada: aproximación con TNA × 30/365 por mes, sin la TAMAR ya devengada.` : 'Pago final cargado por el usuario.'}</p></div></div>
          <div className="bond-metrics-grid">
            <Metric label="PAGO FINAL POR 100 VN" value={fmt(fp, 4)} detail={`Vencimiento ${fmtDate(inst.maturity)} · ${dd ?? '—'} días`} highlight />
            <Metric label="TIREA" value={fmtPct(result.yield)} detail="Tasa efectiva anual a precio sucio" />
            <Metric label="TEM IMPLÍCITA" value={fmtPct(tem)} detail="Tasa efectiva mensual equivalente a la TIREA" />
            <Metric label="TNA IMPLÍCITA" value={tna === null ? '—' : fmtPct(tna)} detail="Rendimiento directo a vencimiento anualizado (ACT/365)" />
            <Metric label="RENDIMIENTO DIRECTO" value={fp === null ? '—' : fmtPct(fp / dirty - 1)} detail="Pago final / precio − 1, hasta el vencimiento" />
            {inst.tamar && <Metric label="SPREAD IMPLÍCITO S/ TAMAR" value={spread === null ? 'Ingresá la TAMAR' : `${fmt(spread, 0)} pb`} detail={`Margen de emisión ${fmt(inst.tamar.margin, 1)}% = ${fmt(inst.tamar.margin * 100, 0)} pb`} />}
          </div>
        </div>;
      })()}
      {tab === 'cer' && analysis.real && (() => {
        const t = yearFraction(settlementDate, inst.maturity, 'ACT/365') ?? 0;
        const l = interp(lecapCurve, t);
        const be = l === null ? null : ((1 + l / 100) / (1 + analysis.real!.yield) - 1) * 100;
        return <div className="bx-spec">
          <div className="bond-panel-heading"><div><span className="eyebrow">ANÁLISIS ESPECÍFICO · CER</span><h3>Inflación breakeven contra la curva LECAP</h3><p>Inflación anual que iguala el CER con la tasa fija en pesos del mismo plazo: si la inflación esperada es mayor, el CER rinde más que la LECAP.</p></div></div>
          <div className="bond-metrics-grid">
            <Metric label="TIR REAL" value={fmtPct(analysis.real.yield)} detail="Sobre CER; independiente de la inflación proyectada" highlight />
            <Metric label="TASA FIJA A IGUAL PLAZO" value={l === null ? '—' : `${fmt(l, 2)}%`} detail="TIREA interpolada de la curva LECAP/BONCAP con cotización" />
            <Metric label="INFLACIÓN BREAKEVEN" value={be === null ? '—' : `${fmt(be, 2)}%`} detail="Anual: (1 + tasa fija) / (1 + TIR real) − 1" />
            <Metric label="BREAKEVEN MENSUAL" value={be === null ? '—' : `${fmt(((1 + be / 100) ** (1 / 12) - 1) * 100, 2)}%`} detail="Equivalente mensual" />
          </div>
        </div>;
      })()}
      {tab === 'dl' && (() => {
        const t = yearFraction(settlementDate, inst.maturity, 'ACT/365');
        const refInput = refTea.trim() === '' ? NaN : Number(refTea.replace(',', '.'));
        const ref = Number.isFinite(refInput) ? refInput : interp(lecapCurve, t ?? 0);
        const base = dlBaseNum;
        const be = ref !== null && ref !== undefined && t && base > 0 ? result.dirtyPrice * (1 + ref / 100) ** t / 100 * base : null;
        const dev = be !== null && dlSpotNum > 0 ? be / dlSpotNum - 1 : null;
        const devAnn = dev !== null && t ? (1 + dev) ** (1 / t) - 1 : null;
        return <div className="bx-spec">
          <div className="bond-panel-heading"><div><span className="eyebrow">ANÁLISIS ESPECÍFICO · DÓLAR LINKED</span><h3>Tipo de cambio de equilibrio</h3><p>Supone pago = 100 × A3500 final / A3500 base por 100 VN. El A3500 base surge de la norma de emisión (cargalo arriba); la tasa de referencia es la curva LECAP salvo que ingreses otra.</p></div></div>
          <div className="bond-metrics-grid">
            <Metric label="TIR EN PESOS (AL A3500 ESPERADO)" value={fmtPct(result.yield)} detail={dlPayoff ? `Pago proyectado ${fmt(dlPayoff, 2)} por 100 VN` : 'Según el pago final ingresado'} highlight />
            <Metric label="TASA DE REFERENCIA" value={ref === null || ref === undefined ? '—' : `${fmt(ref, 2)}%`} detail="TEA en pesos a igual plazo" />
            <Metric label="A3500 DE EQUILIBRIO" value={fmt(be, 2)} detail="Dólar al vencimiento que iguala el rendimiento de la tasa de referencia" />
            <Metric label="DEVALUACIÓN DE EQUILIBRIO" value={dev === null ? '—' : fmtPct(dev)} detail={devAnn === null ? 'Ingresá A3500 actual y base' : `${fmtPct(devAnn)} anualizada`} />
          </div>
        </div>;
      })()}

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
        <div className="bond-panel-heading"><div><span className="eyebrow">DESCUENTO DE FLUJOS</span><h3>Flujo de fondos{inst.category === 'cer' ? ' proyectado (ajustado por CER)' : ''} y valor presente</h3><p>Por cada 100 VN originales. Pagos que caen en fin de semana se trasladan al día hábil siguiente.</p></div><button className="text-action" onClick={exportFlows}><Download size={14} /> Exportar CSV</button></div>
        <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Fecha de pago</th><th>Días</th><th>Factor tiempo</th><th>Cupón</th><th>Amortización</th><th>Flujo total</th><th>Valor presente</th><th>Peso</th></tr></thead><tbody>{result.valuedFlows.map((f, k) => <tr key={`${f.date}-${k}`}><td>{fmtDate(f.date)}</td><td>{f.days}</td><td>{fmt(f.yearFraction, 4)}</td><td>{fmt(f.coupon, 4)}</td><td>{fmt(f.amortization, 4)}</td><td>{fmt(f.total, 4)}</td><td>{fmt(f.presentValue, 4)}</td><td>{fmtPct(f.pvWeight)}</td></tr>)}</tbody></table></div>
      </section>
    </> : <section className="panel-card bond-no-result"><AlertTriangle size={20} /><strong>{inst.info ? 'Título sin cronograma verificado' : 'Falta información para calcular'}</strong><span>{analysis.error}</span></section>}

    {mainHistIds.length > 0 && <section className="panel-card bx-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">EVOLUCIÓN HISTÓRICA</span><h3>{metricLabels[metric]} · {mainHistIds.join(', ')}</h3><p>Se recalcula día por día con el cronograma vigente a cada fecha (liquidación T+1 hábil, cierre limpio de Data912). Para títulos sin cronograma automático (pesos, CER, duales) se grafica el precio.</p></div>
        <div className="bx-filters">
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>{(Object.keys(metricLabels) as Metric[]).map((m) => <option key={m} value={m}>{metricLabels[m]}</option>)}</select>
          <div className="bx-ranges">{ranges.map((r) => <button key={r.label} className={rangeMonths === r.months ? 'active' : ''} onClick={() => setRangeMonths(r.months)}>{r.label}</button>)}</div>
          <button className="text-action" onClick={exportHistory}><Download size={14} /> CSV</button>
        </div>
      </div>
      {histSeries.filter((s) => s.status === 'error').map((s) => <div key={s.id} className="bond-inline-message">No se pudo cargar el histórico de {s.symbol}: {s.message}</div>)}
      {histSeries.some((s) => s.status === 'loading') && <div className="bond-inline-message">Cargando históricos de Data912…</div>}
      {chartData.length > 0 ? <div className="bx-chart tall"><ResponsiveContainer width="100%" height="100%"><LineChart data={chartData} margin={{ top: 10, right: 20, bottom: 6, left: 4 }}>
        <CartesianGrid stroke="#e9eef3" strokeDasharray="3 3" /><XAxis dataKey="date" tick={{ fontSize: 10 }} minTickGap={40} tickFormatter={(d) => `${fmtDate(String(d)).slice(0, 5)}/${String(d).slice(2, 4)}`} />
        <YAxis tick={{ fontSize: 10 }} domain={['auto', 'auto']} tickFormatter={(v) => fmt(Number(v), 1)} /><Tooltip labelFormatter={(d) => fmtDate(String(d))} formatter={(v) => fmt(Number(v), 3)} /><Legend wrapperStyle={{ fontSize: 10 }} />
        {mainHistIds.map((id, k) => <Line key={id} type="monotone" dataKey={id} stroke={COLORS[k % COLORS.length]} dot={false} strokeWidth={id === selectedId ? 2.4 : 1.6} connectNulls />)}
      </LineChart></ResponsiveContainer></div> : <div className="bond-empty-flows"><TrendingUp size={21} /><strong>Sin datos históricos para graficar</strong><span>Elegí otra métrica, ampliá el rango o seleccioná un título con histórico en Data912.</span></div>}
    </section>}

    <div className="bond-method-note"><Info size={15} /><div><strong>Alcance y cautelas</strong><p>Los cronogramas de Bonares, Globales, Bonares del Tesoro y BOPREAL provienen de prospectos, normas y comunicaciones oficiales y se reconciliaron con los pagos reales de enero y julio de 2026. Los títulos “Parcial” o “Sin verificar” tienen datos sin confirmar en fuente oficial. CER: la serie es la oficial del BCRA; el ajuste usa el CER de 10 días hábiles antes (sin feriados) y el CER base surge de la fecha de emisión, que debe confirmarse en la resolución de cada bono. Más allá del último CER publicado el CER se proyecta con la inflación mensual que se ingrese: la TIR nominal depende de ese supuesto, la TIR real no. Para letras, TAMAR, dólar linked y duales el pago final depende de índices futuros y lo ingresa el usuario. La TIR no incorpora default, impuestos, comisiones ni reinversión; no se modelan feriados ni fechas ex-cupón. No constituye asesoramiento de inversión.</p></div></div>
  </>;
}
