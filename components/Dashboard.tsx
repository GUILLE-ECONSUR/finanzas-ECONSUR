'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Activity, ArrowLeftRight, CalendarRange, ChevronRight, CircleAlert, Clock3,
  Download, ExternalLink, FileDown, Gauge, Landmark, LineChart as LineChartIcon,
  LoaderCircle, Menu, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Sparkles,
  Table2, TrendingDown, TrendingUp, Wallet, X,
  PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';
import {
  Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { calculateMetrics, csvFromRows, num, sortedBars, toBase100, type Bar } from '@/lib/analytics';
import { FxHistoryChart, useFxData } from '@/components/FxHistory';
import { historicalTypes, marketPanels, riskEndpoints, type MarketPanel, type HistoricalType } from '@/lib/catalog';
import BondAnalysis from '@/components/BondAnalysis';

type Row = Record<string, unknown>;
type Section = 'overview' | 'markets' | 'history' | 'compare' | 'bonds' | 'risk';
type RiskMetrics = Record<string, number | null>;

const refreshChoices = [
  { value: 60_000, label: '1 minuto' },
  { value: 300_000, label: '5 minutos' },
  { value: 900_000, label: '15 minutos' },
];
const configuredRefresh = Number(process.env.NEXT_PUBLIC_REFRESH_MS || 300_000);
const DEFAULT_REFRESH = [60_000, 300_000, 900_000].includes(configuredRefresh) ? configuredRefresh : 300_000;

function dataApiUrl(path: string) {
  return `/api/data?path=${encodeURIComponent(path)}`;
}

function fmt(value: unknown, digits = 2) {
  const n = num(value);
  if (n === null) return '—';
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(n);
}
function fmtInt(value: unknown) {
  const n = num(value);
  if (n === null) return '—';
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(n);
}
function fmtPct(value: unknown) {
  const n = num(value);
  if (n === null) return '—';
  return `${n > 0 ? '+' : ''}${fmt(n, 2)}%`;
}
function formatDate(value: unknown) {
  if (!value) return '—';
  const raw = String(value);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : new Intl.DateTimeFormat('es-AR', { dateStyle: 'medium' }).format(date);
}
function formatCell(value: unknown, format?: string) {
  if (value === null || value === undefined || value === '') return '—';
  if (format === 'price') return fmt(value, 2);
  if (format === 'number') return fmtInt(value);
  if (format === 'percent') return fmtPct(value);
  return String(value);
}
function downloadCsv(filename: string, rows: Row[], columns?: string[]) {
  if (!rows.length) return;
  const blob = new Blob(['\ufeff', csvFromRows(rows, columns)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
}
function pctClass(value: unknown) {
  const n = num(value);
  return n === null || n === 0 ? 'neutral' : n > 0 ? 'up' : 'down';
}
function IconBox({ children, tone = 'blue' }: { children: React.ReactNode; tone?: string }) {
  return <span className={`icon-box ${tone}`}>{children}</span>;
}
function MetricCard({ label, value, sub, icon, tone = 'blue' }: { label: string; value: string; sub: string; icon: React.ReactNode; tone?: string }) {
  return <div className="metric-card">
    <div className="metric-label-row"><span>{label}</span><IconBox tone={tone}>{icon}</IconBox></div>
    <div className="metric-value">{value}</div>
    <div className="metric-bottom"><span>{sub}</span></div>
  </div>;
}
function EmptyState({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><strong>{title}</strong><p>{body}</p></div>;
}
function ErrorBanner({ message }: { message: string }) {
  return <div className="error-banner"><CircleAlert size={16} /><span>{message}</span></div>;
}
function SectionHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="section-heading"><div><div className="eyebrow">{eyebrow}</div><h2>{title}</h2><p>{description}</p></div>{action}</div>;
}

const SIDEBAR_KEY = 'finanzas-ar:sidebar-collapsed';
const sidebarListeners = new Set<() => void>();
function subscribeSidebar(cb: () => void) { sidebarListeners.add(cb); return () => { sidebarListeners.delete(cb); }; }
function readSidebarCollapsed(): boolean { try { return window.localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } }
function writeSidebarCollapsed(value: boolean) {
  try { window.localStorage.setItem(SIDEBAR_KEY, value ? '1' : '0'); } catch { /* almacenamiento no disponible */ }
  sidebarListeners.forEach((cb) => cb());
}

export default function Dashboard() {
  const [section, setSection] = useState<Section>('overview');
  const [mobileNav, setMobileNav] = useState(false);
  const sidebarCollapsed = useSyncExternalStore(subscribeSidebar, readSidebarCollapsed, () => false);
  const [refreshMs, setRefreshMs] = useState(DEFAULT_REFRESH);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [liveData, setLiveData] = useState<Record<string, Row[]>>({});
  const [marketErrors, setMarketErrors] = useState<Record<string, string>>({});
  const [marketsLoading, setMarketsLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [selectedPanel, setSelectedPanel] = useState('arg_stocks');
  const [marketSearch, setMarketSearch] = useState('');
  const [marketSort, setMarketSort] = useState('symbol');
  const [marketDirection, setMarketDirection] = useState<'asc' | 'desc'>('asc');

  const [historyType, setHistoryType] = useState<HistoricalType>('stocks');
  const [historyTicker, setHistoryTicker] = useState('AL30');
  const [historyBars, setHistoryBars] = useState<Bar[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [chartMode, setChartMode] = useState<'price' | 'base100' | 'returns'>('price');

  const [compareType, setCompareType] = useState<HistoricalType>('bonds');
  const [compareTickers, setCompareTickers] = useState('AL30, GD30');
  const [compareSeries, setCompareSeries] = useState<{ ticker: string; data: { date: string | null; value: number | null }[] }[]>([]);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState('');

  const [riskTicker, setRiskTicker] = useState('SPY');
  const [riskMetrics, setRiskMetrics] = useState<RiskMetrics | null>(null);
  const [optionRows, setOptionRows] = useState<Row[]>([]);
  const [riskLoading, setRiskLoading] = useState(false);
  const [riskError, setRiskError] = useState('');

  const loadMarkets = useCallback(async () => {
    setMarketsLoading(true);
    const entries = await Promise.all(marketPanels.map(async (panel) => {
      try {
        const response = await fetch(dataApiUrl(panel.endpoint), { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || `Error HTTP ${response.status}`);
        return [panel.id, Array.isArray(data) ? data as Row[] : []] as const;
      } catch (error) {
        return [panel.id, error instanceof Error ? error.message : 'Error de conexión'] as const;
      }
    }));
    const nextData: Record<string, Row[]> = {};
    const nextErrors: Record<string, string> = {};
    for (const [id, value] of entries) {
      if (typeof value === 'string') nextErrors[id] = value;
      else nextData[id] = value;
    }
    setLiveData((previous) => ({ ...previous, ...nextData }));
    setMarketErrors(nextErrors);
    setUpdatedAt(new Date().toISOString());
    setMarketsLoading(false);
  }, []);

  useEffect(() => { void loadMarkets(); }, [loadMarkets]);
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => { void loadMarkets(); }, refreshMs);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refreshMs, loadMarkets]);

  const selectedMeta = useMemo(() => marketPanels.find((p) => p.id === selectedPanel) ?? marketPanels[2], [selectedPanel]);
  const currentRows = liveData[selectedPanel] ?? [];
  const filteredRows = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    const rows = currentRows.filter((row) => !q || Object.values(row).some((v) => String(v ?? '').toLowerCase().includes(q)));
    return [...rows].sort((a, b) => {
      const av = a[marketSort]; const bv = b[marketSort];
      const an = num(av); const bn = num(bv);
      const comparison = an !== null && bn !== null ? an - bn : String(av ?? '').localeCompare(String(bv ?? ''), 'es');
      return marketDirection === 'asc' ? comparison : -comparison;
    });
  }, [currentRows, marketSearch, marketSort, marketDirection]);

  const mepRows = liveData.mep ?? [];
  const cclRows = liveData.ccl ?? [];
  const stocks = liveData.arg_stocks ?? [];
  const bonds = liveData.arg_bonds ?? [];
  const fx = useFxData();
  const mayo = fx.mayorista?.value ?? null;
  const mepMark = num(mepRows[0]?.mark ?? mepRows[0]?.close);
  const cclMark = num(cclRows[0]?.CCL_mark ?? cclRows[0]?.CCL_close);
  const dollarGap = mepMark && cclMark ? (cclMark / mepMark - 1) * 100 : null;
  const gapMepMay = mayo && mepMark ? (mepMark / mayo - 1) * 100 : null;
  const gapCclMay = mayo && cclMark ? (cclMark / mayo - 1) * 100 : null;
  const stocksUp = stocks.filter((r) => (num(r.pct_change) ?? 0) > 0).length;
  const stocksDown = stocks.filter((r) => (num(r.pct_change) ?? 0) < 0).length;
  const stocksFlat = Math.max(0, stocks.length - stocksUp - stocksDown);
  const lastUpdateLabel = updatedAt ? new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(updatedAt)) : 'pendiente';

  const fetchHistory = useCallback(async (type: HistoricalType, tickerInput: string) => {
    const ticker = tickerInput.trim().toUpperCase();
    if (!/^[A-Z0-9._-]{1,24}$/.test(ticker)) { setHistoryError('Ingresá un ticker válido (letras, números, punto, guion o guion bajo).'); return; }
    const endpoint = historicalTypes.find((x) => x.id === type)?.endpoint;
    if (!endpoint) return;
    setHistoryLoading(true); setHistoryError(''); setHistoryLoaded(false);
    try {
      const response = await fetch(dataApiUrl(`${endpoint}${ticker}`), { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || `Error HTTP ${response.status}`);
      const bars = sortedBars(data);
      if (bars.length < 2) throw new Error('El proveedor no devolvió al menos dos observaciones históricas para ese ticker. Verificá el mercado y la categoría elegida.');
      setHistoryBars(bars); setHistoryLoaded(true);
    } catch (error) {
      setHistoryBars([]); setHistoryError(error instanceof Error ? error.message : 'No se pudo consultar el histórico.');
    } finally { setHistoryLoading(false); }
  }, []);

  const historyMetrics = useMemo(() => calculateMetrics(historyBars), [historyBars]);
  const historyChartData = useMemo(() => {
    if (chartMode === 'base100') return toBase100(historyBars).map((x) => ({ date: x.date, value: x.value }));
    if (chartMode === 'returns') {
      return historyBars.map((bar, i) => ({ date: bar.date, value: i === 0 || !num(historyBars[i - 1]?.c) ? 0 : (Number(bar.c) / Number(historyBars[i - 1].c) - 1) * 100 }));
    }
    return historyBars.map((bar) => ({ date: bar.date, value: num(bar.c), volume: num(bar.v) }));
  }, [historyBars, chartMode]);

  const runComparison = useCallback(async () => {
    const tickers = Array.from(new Set(compareTickers.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z0-9._-]{1,24}$/.test(x)))).slice(0, 5);
    if (tickers.length < 2) { setCompareError('Ingresá al menos dos tickers separados por coma.'); return; }
    const endpoint = historicalTypes.find((x) => x.id === compareType)?.endpoint;
    if (!endpoint) return;
    setCompareLoading(true); setCompareError('');
    try {
      const results = await Promise.all(tickers.map(async (ticker) => {
        const response = await fetch(dataApiUrl(`${endpoint}${ticker}`), { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(`${ticker}: ${data?.error || 'error de consulta'}`);
        const bars = sortedBars(data);
        if (bars.length < 2) throw new Error(`${ticker}: no hay suficientes datos históricos.`);
        return { ticker, data: toBase100(bars) };
      }));
      setCompareSeries(results);
    } catch (error) { setCompareSeries([]); setCompareError(error instanceof Error ? error.message : 'No se pudo armar la comparación.'); }
    finally { setCompareLoading(false); }
  }, [compareTickers, compareType]);

  const runRisk = useCallback(async () => {
    const ticker = riskTicker.trim().toUpperCase();
    if (!/^[A-Z0-9._-]{1,24}$/.test(ticker)) { setRiskError('Ticker no válido.'); return; }
    setRiskLoading(true); setRiskError(''); setRiskMetrics(null); setOptionRows([]);
    try {
      const [volResponse, chainResponse] = await Promise.all([
        fetch(dataApiUrl(`${riskEndpoints.volatility}${ticker}`), { cache: 'no-store' }),
        fetch(dataApiUrl(`${riskEndpoints.options}${ticker}`), { cache: 'no-store' }).catch(() => null),
      ]);
      const vol = await volResponse.json();
      if (!volResponse.ok) throw new Error(vol?.error || `No se pudo consultar volatilidad (${volResponse.status}).`);
      setRiskMetrics(vol as RiskMetrics);
      if (chainResponse) {
        const chain = await chainResponse.json();
        if (chainResponse.ok && Array.isArray(chain)) setOptionRows(chain as Row[]);
        else setRiskError('Métricas de volatilidad disponibles; la cadena de opciones no respondió para este subyacente.');
      } else {
        setRiskError('Métricas de volatilidad disponibles; no se pudo conectar con el endpoint de cadena de opciones.');
      }
    } catch (error) { setRiskError(error instanceof Error ? error.message : 'No se pudo consultar el riesgo EOD.'); }
    finally { setRiskLoading(false); }
  }, [riskTicker]);

  const navItems: { id: Section; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Resumen', icon: <Activity size={17} /> },
    { id: 'markets', label: 'Mercados', icon: <Landmark size={17} /> },
    { id: 'history', label: 'Históricos', icon: <LineChartIcon size={17} /> },
    { id: 'compare', label: 'Comparador', icon: <ArrowLeftRight size={17} /> },
    { id: 'bonds', label: 'Análisis de bonos', icon: <Landmark size={17} /> },
    { id: 'risk', label: 'Riesgo EOD', icon: <ShieldCheck size={17} /> },
  ];
  const toggleSidebar = () => writeSidebarCollapsed(!sidebarCollapsed);
  const navigate = (next: Section) => { setSection(next); setMobileNav(false); };

  return <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
    <aside className={`sidebar ${mobileNav ? 'open' : ''}`}>
      <div className="brand-lockup"><div className="brand-mark"><span>E</span></div><div><strong>ECONSUR</strong><small>OBSERVATORIO ECONÓMICO</small></div></div>
      <div className="product-lockup"><span>PLATAFORMA DE ANÁLISIS</span><strong>FINANZAS AR</strong><small>Mercado financiero argentino</small></div>
      <div className="nav-caption">ANÁLISIS</div>
      <nav className="main-nav" aria-label="Navegación principal">
        {navItems.map((item) => <button key={item.id} className={`nav-link ${section === item.id ? 'active' : ''}`} onClick={() => navigate(item.id)}>{item.icon}<span>{item.label}</span>{section === item.id && <span className="nav-active-dot" />}</button>)}
      </nav>
      <div className="sidebar-bottom"><div className="sidebar-status"><span className="status-dot" /><div><strong>Fuente configurada</strong><small>Data912 · API pública</small></div></div><div className="sidebar-foot">ECONSUR <span>·</span> FINANZAS AR <br /><small>Herramienta de investigación</small></div></div>
    </aside>

    <main className="main-content">
      <header className="topbar">
        <button className="mobile-menu" onClick={() => setMobileNav(!mobileNav)} aria-label="Abrir menú">{mobileNav ? <X size={19} /> : <Menu size={19} />}</button>
        <button className="icon-button sidebar-toggle" onClick={toggleSidebar} aria-label={sidebarCollapsed ? 'Mostrar menú lateral' : 'Ocultar menú lateral'} title={sidebarCollapsed ? 'Mostrar menú lateral' : 'Ocultar menú lateral'}>{sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}</button>
        <div className="breadcrumb">ECONSUR <span>/</span> FINANZAS AR <span>/</span> <b>{navItems.find((x) => x.id === section)?.label}</b></div>
        <div className="top-actions">
          <span className="connection-status"><span className="status-dot" /> API DATA912</span>
          <button className="icon-button" title="Actualizar datos" onClick={() => void loadMarkets()} disabled={marketsLoading}><RefreshCw size={16} className={marketsLoading ? 'spin' : ''} /></button>
        </div>
      </header>

      {section === 'overview' && <>
        <div className="welcome-row"><div><div className="eyebrow">TABLERO DE INVESTIGACIÓN · ARGENTINA</div><h1>Mercados financieros</h1><p>Un espacio de seguimiento y análisis de activos locales e internacionales.</p></div><div className="welcome-meta"><span className="meta-label"><Clock3 size={13} /> CONSULTA DE DATOS</span><strong>{lastUpdateLabel}</strong><small>Última respuesta del proveedor</small></div></div>
        <div className="metrics-grid">
          <MetricCard label="DÓLAR MAYORISTA · BCRA" value={mayo ? `$ ${fmt(mayo)}` : '—'} sub={fx.mayorista ? `Com. A 3500 · ${formatDate(fx.mayorista.date)}` : fx.status === 'loading' ? 'Consultando BCRA…' : 'Sin dato del BCRA'} icon={<Landmark size={17} />} tone="green" />
          <MetricCard label="DÓLAR MEP · MARK" value={mepMark ? `$ ${fmt(mepMark)}` : '—'} sub={gapMepMay !== null ? `Brecha vs. mayorista ${fmtPct(gapMepMay)}` : mepRows[0]?.ticker ? `Referencia ${String(mepRows[0].ticker)}` : 'Esperando cotización'} icon={<Wallet size={17} />} />
          <MetricCard label="DÓLAR CCL · MARK" value={cclMark ? `$ ${fmt(cclMark)}` : '—'} sub={gapCclMay !== null ? `Brecha vs. mayorista ${fmtPct(gapCclMay)}` : 'Contado con liquidación'} icon={<ArrowLeftRight size={17} />} tone="violet" />
          <MetricCard label="BRECHA CCL / MEP" value={dollarGap !== null ? fmtPct(dollarGap) : '—'} sub={`MEP ${gapMepMay !== null ? fmtPct(gapMepMay) : '—'} · CCL ${gapCclMay !== null ? fmtPct(gapCclMay) : '—'} vs. mayorista`} icon={<TrendingUp size={17} />} tone="amber" />
        </div>

        <div className="overview-grid">
          <section className="panel-card overview-market-card">
            <div className="panel-title"><div><span className="eyebrow">PULSO DEL MERCADO</span><h3>Acciones argentinas</h3></div><button className="text-action" onClick={() => navigate('markets')}>Ver mercado <ChevronRight size={15} /></button></div>
            <div className="market-summary"><div className="summary-stat"><span>Al alza</span><strong className="up">{stocksUp}</strong></div><div className="summary-stat"><span>A la baja</span><strong className="down">{stocksDown}</strong></div><div className="summary-stat"><span>Sin cambio</span><strong>{stocksFlat}</strong></div><div className="breadth-bar"><span style={{ width: `${stocks.length ? stocksUp / stocks.length * 100 : 0}%` }} /><i style={{ width: `${stocks.length ? stocksFlat / stocks.length * 100 : 0}%` }} /></div></div>
            {stocks.length ? <div className="compact-table-wrap"><table className="data-table"><thead><tr><th>Especie</th><th>Último</th><th>Variación</th><th>Volumen</th></tr></thead><tbody>{[...stocks].sort((a,b) => (num(b.pct_change) ?? -999) - (num(a.pct_change) ?? -999)).slice(0, 7).map((r, i) => <tr key={`${String(r.symbol)}-${i}`}><td className="ticker-cell">{String(r.symbol ?? '—')}</td><td>{fmt(r.c)}</td><td className={pctClass(r.pct_change)}>{fmtPct(r.pct_change)}</td><td>{fmtInt(r.v)}</td></tr>)}</tbody></table></div> : <EmptyState icon={<Activity size={20} />} title="Sin datos de mercado" body={marketErrors.arg_stocks || 'El panel se completa cuando responda la API.'} />}
          </section>
          <section className="panel-card fx-card">
            <div className="panel-title"><div><span className="eyebrow">TIPOS DE CAMBIO FINANCIEROS</span><h3>Brechas cambiarias</h3></div><IconBox tone="violet"><ArrowLeftRight size={17} /></IconBox></div>
            <div className="fx-values"><div><span>MAYORISTA</span><strong>{mayo ? `$ ${fmt(mayo)}` : '—'}</strong></div><div className="fx-divider"><ArrowLeftRight size={16} /></div><div><span>MEP MARK</span><strong>{mepMark ? `$ ${fmt(mepMark)}` : '—'}</strong></div><div className="fx-divider"><ArrowLeftRight size={16} /></div><div><span>CCL MARK</span><strong>{cclMark ? `$ ${fmt(cclMark)}` : '—'}</strong></div></div>
            <div className="spread-box"><span>MEP vs. mayorista</span><strong className={gapMepMay !== null ? pctClass(gapMepMay) : ''}>{gapMepMay !== null ? fmtPct(gapMepMay) : '—'}</strong><small>CCL vs. mayorista: {gapCclMay !== null ? fmtPct(gapCclMay) : '—'}</small></div>
            <div className="spread-box" style={{ marginTop: 8 }}><span>Diferencia relativa CCL vs. MEP</span><strong className={dollarGap !== null ? pctClass(dollarGap) : ''}>{dollarGap !== null ? fmtPct(dollarGap) : '—'}</strong><small>Calculada con los valores mark disponibles en la respuesta.</small></div>
            <div className="panel-footnote">No representa una brecha cambiaria oficial ni una cotización ejecutable.</div>
          </section>
        </div>

        <FxHistoryChart fx={fx} />

        <section className="panel-card quick-access"><div className="panel-title"><div><span className="eyebrow">HERRAMIENTAS DE TRABAJO</span><h3>Explorá los módulos</h3></div></div><div className="quick-grid">
          <button className="quick-card" onClick={() => navigate('markets')}><IconBox><Table2 size={18} /></IconBox><strong>Explorador de mercados</strong><span>Acciones, bonos, CEDEARs, ON, letras y más.</span><ChevronRight size={16} /></button>
          <button className="quick-card" onClick={() => navigate('history')}><IconBox tone="green"><LineChartIcon size={18} /></IconBox><strong>Series históricas</strong><span>Precios, retornos, volatilidad y drawdown.</span><ChevronRight size={16} /></button>
          <button className="quick-card" onClick={() => navigate('compare')}><IconBox tone="violet"><ArrowLeftRight size={18} /></IconBox><strong>Comparador base 100</strong><span>Compará trayectorias de activos en una misma escala.</span><ChevronRight size={16} /></button>
          <button className="quick-card" onClick={() => navigate('bonds')}><IconBox tone="amber"><Landmark size={18} /></IconBox><strong>Análisis de bonos</strong><span>TIR, duration, paridad, convexidad y sensibilidad.</span><ChevronRight size={16} /></button>
          <button className="quick-card" onClick={() => navigate('risk')}><IconBox tone="violet"><ShieldCheck size={18} /></IconBox><strong>Riesgo y opciones</strong><span>Volatilidad EOD, percentiles y griegas disponibles.</span><ChevronRight size={16} /></button>
        </div></section>
      </>}

      {section === 'markets' && <>
        <SectionHeading eyebrow="DATOS DE MERCADO · DATA912" title="Explorador de mercados" description="Consultá los paneles disponibles, filtrá especies y descargá los datos devueltos por el proveedor." action={<button className="secondary-button" onClick={() => void loadMarkets()} disabled={marketsLoading}><RefreshCw size={15} className={marketsLoading ? 'spin' : ''} /> Actualizar</button>} />
        <div className="market-layout">
          <div className="panel-card market-sidebar"><div className="sidebar-section-title">PANELES DISPONIBLES</div>{(['Dólares','Argentina','Exterior'] as const).map((group) => <div className="panel-group" key={group}><div className="panel-group-title">{group}</div>{marketPanels.filter((p) => p.group === group).map((panel) => <button key={panel.id} className={`panel-choice ${selectedPanel === panel.id ? 'selected' : ''}`} onClick={() => { setSelectedPanel(panel.id); setMarketSearch(''); setMarketSort(panel.tickerField); setMarketDirection('asc'); }}><span>{panel.label}</span><small>{liveData[panel.id]?.length ?? '—'} activos</small></button>)}</div>)}</div>
          <section className="panel-card market-table-card"><div className="market-data-heading"><div><h3>{selectedMeta.label}</h3><p>{selectedMeta.description}</p></div><span className="data-count">{currentRows.length} registros</span></div>
            {marketErrors[selectedPanel] && <ErrorBanner message={marketErrors[selectedPanel]} />}
            <div className="toolbar"><label className="search-field"><Search size={16} /><input value={marketSearch} onChange={(e) => setMarketSearch(e.target.value)} placeholder="Buscar ticker o valor..." /></label><label className="sort-field"><SlidersHorizontal size={15} /><select value={marketSort} onChange={(e) => setMarketSort(e.target.value)}>{selectedMeta.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select><button className="sort-direction" title="Cambiar sentido de orden" onClick={() => setMarketDirection(marketDirection === 'asc' ? 'desc' : 'asc')}>{marketDirection === 'asc' ? '↑' : '↓'}</button></label><button className="secondary-button small" disabled={!filteredRows.length} onClick={() => downloadCsv(`${selectedPanel}-data912.csv`, filteredRows, selectedMeta.fields.map((f) => f.key))}><Download size={14} /> CSV</button></div>
            {currentRows.length ? <div className="table-scroll"><table className="data-table full-table"><thead><tr>{selectedMeta.fields.map((f) => <th key={f.key}>{f.label}</th>)}</tr></thead><tbody>{filteredRows.slice(0, 250).map((row, index) => <tr key={`${String(row[selectedMeta.tickerField])}-${index}`}>{selectedMeta.fields.map((field) => <td key={field.key} className={field.format === 'percent' ? pctClass(row[field.key]) : field.key === selectedMeta.tickerField || field.key === 'symbol' ? 'ticker-cell' : ''}>{formatCell(row[field.key], field.format)}</td>)}</tr>)}</tbody></table></div> : <EmptyState icon={<Table2 size={21} />} title={marketsLoading ? 'Consultando panel' : 'No hay filas para mostrar'} body={marketsLoading ? 'La API está respondiendo.' : 'Probá actualizar los datos o elegí otro panel.'} />}
            {filteredRows.length > 250 && <div className="table-note">Se muestran los primeros 250 registros filtrados; el CSV descarga el conjunto completo recibido.</div>}
            <div className="panel-footnote">Los registros reproducen los campos del endpoint. La variación porcentual se muestra según la definición entregada por Data912.</div>
          </section>
        </div>
      </>}

      {section === 'history' && <>
        <SectionHeading eyebrow="ANÁLISIS DE PRECIOS" title="Series históricas" description="Explorá la evolución diaria de acciones, CEDEARs y bonos. Los indicadores se calculan a partir de los cierres recibidos." />
        <section className="panel-card query-card"><div className="query-form"><label><span>TIPO DE ACTIVO</span><select value={historyType} onChange={(e) => setHistoryType(e.target.value as HistoricalType)}>{historicalTypes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label><label><span>TICKER</span><input value={historyTicker} onChange={(e) => setHistoryTicker(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter') void fetchHistory(historyType, historyTicker); }} placeholder="Ej. AL30" maxLength={24} /></label><button className="primary-button" onClick={() => void fetchHistory(historyType, historyTicker)} disabled={historyLoading}>{historyLoading ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />} Consultar histórico</button></div><div className="query-hint"><CircleAlert size={14} /> Usá el símbolo de negociación exacto publicado por el mercado. Las series no se ajustan automáticamente por dividendos, splits, cupones o amortizaciones.</div></section>
        {historyError && <ErrorBanner message={historyError} />}
        {historyLoaded && historyMetrics && <>
          <div className="metrics-grid four-metrics">
            <MetricCard label="RETORNO ACUMULADO" value={fmtPct(historyMetrics.totalReturn * 100)} sub={`${formatDate(historyMetrics.firstDate)} — ${formatDate(historyMetrics.lastDate)}`} icon={<TrendingUp size={17} />} tone="green" />
            <MetricCard label="VOLATILIDAD ANUALIZADA" value={fmtPct(historyMetrics.annualizedVolatility * 100)} sub="Desvío de retornos diarios × √252" icon={<Activity size={17} />} tone="violet" />
            <MetricCard label="MÁXIMO DRAWDOWN" value={fmtPct(historyMetrics.maxDrawdown * 100)} sub="Caída desde máximo previo" icon={<TrendingDown size={17} />} tone="amber" />
            <MetricCard label="OBSERVACIONES" value={fmtInt(historyMetrics.count)} sub={`${fmt(historyMetrics.min)} mínimo · ${fmt(historyMetrics.max)} máximo`} icon={<CalendarRange size={17} />} />
          </div>
          <section className="panel-card chart-panel"><div className="chart-heading"><div><span className="eyebrow">${historyTicker.toUpperCase()} · HISTÓRICO</span><h3>Evolución del precio</h3><p>{historyMetrics.count} ruedas disponibles según la respuesta del proveedor.</p></div><div className="segmented-control">{([{id:'price',label:'Precio'},{id:'base100',label:'Base 100'},{id:'returns',label:'Retorno diario'}] as const).map((m) => <button key={m.id} className={chartMode === m.id ? 'selected' : ''} onClick={() => setChartMode(m.id)}>{m.label}</button>)}</div></div>
            <div className="large-chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={historyChartData} margin={{ top: 12, right: 14, left: 0, bottom: 0 }}><defs><linearGradient id="priceGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2b79c2" stopOpacity={0.19} /><stop offset="100%" stopColor="#2b79c2" stopOpacity={0.01} /></linearGradient></defs><CartesianGrid strokeDasharray="3 4" stroke="#edf1f5" vertical={false} /><XAxis dataKey="date" tickFormatter={(v) => String(v).slice(0, 7)} tick={{ fill: '#8b98a8', fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={36} /><YAxis domain={['auto','auto']} tick={{ fill: '#8b98a8', fontSize: 10 }} axisLine={false} tickLine={false} width={64} tickFormatter={(v) => fmt(v, 0)} /><Tooltip labelFormatter={(v) => formatDate(v)} formatter={(v) => [fmt(v), chartMode === 'price' ? 'Precio de cierre' : chartMode === 'base100' ? 'Índice base 100' : 'Retorno diario %']} contentStyle={{ border: '1px solid #e4eaf1', borderRadius: 8, fontSize: 11 }} /><ReferenceLine y={chartMode === 'base100' ? 100 : 0} stroke="#b8c4d1" strokeDasharray="4 4" /><Area type="monotone" dataKey="value" stroke="#2878bd" strokeWidth={2} fill="url(#priceGradient)" dot={false} activeDot={{ r: 4, strokeWidth: 0 }} connectNulls /></AreaChart></ResponsiveContainer></div>
            <div className="chart-bottom"><span>Fuente: Data912 · {historyType === 'stocks' ? 'Acciones argentinas' : historyType === 'cedears' ? 'CEDEARs' : 'Bonos argentinos'}</span><button className="text-action" onClick={() => downloadCsv(`${historyTicker.toUpperCase()}-historico.csv`, historyBars as unknown as Row[])}><FileDown size={14} /> Exportar CSV</button></div>
          </section>
          <section className="panel-card history-table-card"><div className="panel-title"><div><span className="eyebrow">DETALLE</span><h3>Últimas observaciones</h3></div><span className="data-count">{Math.min(50, historyBars.length)} de {historyBars.length}</span></div><div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Fecha</th><th>Apertura</th><th>Máximo</th><th>Mínimo</th><th>Cierre</th><th>Volumen</th><th>Variación diaria</th></tr></thead><tbody>{historyBars.slice(-50).reverse().map((b, i) => <tr key={`${b.date}-${i}`}><td>{formatDate(b.date)}</td><td>{fmt(b.o)}</td><td>{fmt(b.h)}</td><td>{fmt(b.l)}</td><td className="ticker-cell">{fmt(b.c)}</td><td>{fmtInt(b.v)}</td><td className={pctClass(num(b.dr) === null ? null : Number(b.dr) * 100)}>{num(b.dr) === null ? '—' : fmtPct(Number(b.dr) * 100)}</td></tr>)}</tbody></table></div></section>
        </>}
        {!historyLoaded && !historyError && <div className="panel-card history-empty"><EmptyState icon={<LineChartIcon size={23} />} title="Elegí un activo para comenzar" body="Ingresá ticker y categoría para consultar precios históricos y métricas propias de riesgo y rendimiento." /></div>}
      </>}

      {section === 'compare' && <>
        <SectionHeading eyebrow="COMPARACIÓN DE ACTIVOS" title="Comparador de trayectorias" description="Reescalá varios activos a una base común para comparar su evolución relativa a lo largo del período disponible." />
        <section className="panel-card compare-controls"><div className="query-form compare-form"><label><span>TIPO DE ACTIVO</span><select value={compareType} onChange={(e) => setCompareType(e.target.value as HistoricalType)}>{historicalTypes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label><label className="tickers-input"><span>TICKERS · SEPARADOS POR COMA</span><input value={compareTickers} onChange={(e) => setCompareTickers(e.target.value.toUpperCase())} placeholder="AL30, GD30, AE38" /></label><button className="primary-button" onClick={() => void runComparison()} disabled={compareLoading}>{compareLoading ? <LoaderCircle size={16} className="spin" /> : <ArrowLeftRight size={16} />} Comparar activos</button></div><div className="query-hint"><Sparkles size={14} /> Cada serie se normaliza a 100 en su primera observación válida. El indicador compara rendimientos relativos, no niveles de precios ni rentabilidad en moneda homogénea.</div></section>
        {compareError && <ErrorBanner message={compareError} />}
        {compareSeries.length > 0 && <section className="panel-card chart-panel"><div className="chart-heading"><div><span className="eyebrow">ÍNDICE DE EVOLUCIÓN RELATIVA</span><h3>Comparación base 100</h3><p>La primera observación de cada activo se fija en 100.</p></div><button className="secondary-button small" onClick={() => downloadCsv('comparacion-base-100.csv', buildComparisonRows(compareSeries))}><Download size={14} /> CSV</button></div><div className="large-chart compare-chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={mergeComparison(compareSeries)} margin={{ top: 12, right: 15, left: 0, bottom: 0 }}><CartesianGrid strokeDasharray="3 4" stroke="#edf1f5" vertical={false} /><XAxis dataKey="date" tickFormatter={(v) => String(v).slice(0, 7)} tick={{ fill: '#8b98a8', fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={36} /><YAxis domain={['auto','auto']} tick={{ fill: '#8b98a8', fontSize: 10 }} axisLine={false} tickLine={false} width={55} /><Tooltip labelFormatter={(v) => formatDate(v)} formatter={(v, name) => [fmt(v), String(name)]} contentStyle={{ border: '1px solid #e4eaf1', borderRadius: 8, fontSize: 11 }} /><ReferenceLine y={100} stroke="#b8c4d1" strokeDasharray="4 4" />{compareSeries.map((s, i) => <Line key={s.ticker} type="monotone" dataKey={s.ticker} stroke={['#2878bd','#13a284','#9470c9','#d18b42','#bd627c'][i % 5]} strokeWidth={2} dot={false} connectNulls />)}</LineChart></ResponsiveContainer></div><div className="compare-legend">{compareSeries.map((s, i) => <span key={s.ticker}><i className={`legend-dot tone-${i}`} />{s.ticker}</span>)}</div></section>}
        {!compareSeries.length && !compareError && <div className="panel-card history-empty"><EmptyState icon={<ArrowLeftRight size={23} />} title="Armá una comparación" body="Ingresá dos o más tickers del mismo tipo de activo. El comparador admite hasta cinco series en simultáneo." /></div>}
      </>}

      {section === 'bonds' && <BondAnalysis quotes={[...bonds, ...(liveData.arg_notes ?? [])]} onRefresh={() => void loadMarkets()} />}

      {section === 'risk' && <>
        <SectionHeading eyebrow="ANÁLISIS EOD · VOLATILIDAD" title="Riesgo y opciones" description="Consultá métricas de volatilidad implícita e histórica, percentiles y una cadena de opciones cuando el proveedor tenga cobertura." />
        <section className="panel-card query-card"><div className="query-form risk-form"><label><span>SUBYACENTE · TICKER</span><input value={riskTicker} onChange={(e) => setRiskTicker(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter') void runRisk(); }} placeholder="Ej. SPY" /></label><button className="primary-button" onClick={() => void runRisk()} disabled={riskLoading}>{riskLoading ? <LoaderCircle size={16} className="spin" /> : <Gauge size={16} />} Consultar riesgo</button></div><div className="query-hint"><CircleAlert size={14} /> Los endpoints EOD están documentados para activos con cobertura del proveedor; su disponibilidad puede variar según el símbolo consultado.</div></section>
        {riskError && <ErrorBanner message={riskError} />}
        {riskMetrics && <>
          <div className="risk-grid">
            <RiskCard title="VOLATILIDAD IMPLÍCITA" items={[['Corto plazo', riskMetrics.iv_s_term], ['Mediano plazo', riskMetrics.iv_m_term], ['Largo plazo', riskMetrics.iv_l_term]]} />
            <RiskCard title="VOLATILIDAD HISTÓRICA" items={[['Corto plazo', riskMetrics.hv_s_term], ['Mediano plazo', riskMetrics.hv_m_term], ['Largo plazo', riskMetrics.hv_l_term]]} />
            <RiskCard title="RATIO IV / HV" items={[['Corto plazo', riskMetrics.iv_hv_s_ratio], ['Mediano plazo', riskMetrics.iv_hv_m_ratio], ['Largo plazo', riskMetrics.iv_hv_l_ratio]]} />
            <RiskCard title="PERCENTILES IV" items={[['Corto plazo', riskMetrics.iv_s_term_percentile], ['Mediano plazo', riskMetrics.iv_m_term_percentile], ['Largo plazo', riskMetrics.iv_l_term_percentile]]} percentile />
          </div>
          <section className="panel-card risk-note-card"><div className="panel-title"><div><span className="eyebrow">VALORACIÓN RELATIVA</span><h3>Volatilidad implícita y realizada</h3></div><IconBox tone="violet"><Gauge size={17} /></IconBox></div><div className="risk-explain-grid"><div><strong>{fmtPct(num(riskMetrics.iv_hv_s_ratio) === null ? null : Number(riskMetrics.iv_hv_s_ratio) * 100)}</strong><span>Ratio IV/HV corto plazo</span><small>Superior a 100%: IV por encima de HV en la ventana indicada.</small></div><div><strong>{fmtPct(num(riskMetrics.fair_iv) === null ? null : Number(riskMetrics.fair_iv) * 100)}</strong><span>Volatilidad implícita justa</span><small>Medida estimada y publicada por Data912.</small></div><div><strong>{fmtPct(num(riskMetrics.fair_iv_percentile) === null ? null : Number(riskMetrics.fair_iv_percentile) * 100)}</strong><span>Percentil de fair IV</span><small>Posición relativa dentro de la distribución histórica de referencia.</small></div></div></section>
          <section className="panel-card history-table-card"><div className="panel-title"><div><span className="eyebrow">DERIVADOS</span><h3>Cadena de opciones · {riskTicker.toUpperCase()}</h3></div><span className="data-count">{optionRows.length} contratos</span></div>{optionRows.length ? <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Vencimiento</th><th>Tipo</th><th>Strike</th><th>Último</th><th>Bid</th><th>Ask</th><th>IV</th><th>OI</th><th>Delta</th><th>Gamma</th><th>Theta</th><th>Vega</th></tr></thead><tbody>{optionRows.slice(0, 100).map((r, i) => <tr key={`${String(r.opex)}-${String(r.type)}-${String(r.k)}-${i}`}><td>{formatDate(r.opex)}</td><td className="ticker-cell">{String(r.type ?? '—').toUpperCase()}</td><td>{fmt(r.k)}</td><td>{fmt(r.c)}</td><td>{fmt(r.bid)}</td><td>{fmt(r.ask)}</td><td>{num(r.iv) === null ? '—' : fmt(Number(r.iv) * 100) + '%'}</td><td>{fmtInt(r.oi)}</td><td>{fmt(r.delta, 3)}</td><td>{fmt(r.gamma, 4)}</td><td>{fmt(r.theta, 3)}</td><td>{fmt(r.vega, 3)}</td></tr>)}</tbody></table></div> : <EmptyState icon={<Table2 size={20} />} title="Cadena no disponible" body="Data912 no devolvió contratos para este símbolo o no tiene cobertura en este endpoint." />}</section>
        </>}
        {!riskMetrics && !riskError && <div className="panel-card history-empty"><EmptyState icon={<ShieldCheck size={23} />} title="Medí la volatilidad del subyacente" body="Ingresá un ticker para consultar métricas EOD. El módulo también intenta recuperar la cadena de opciones de Estados Unidos." /></div>}
      </>}

      <footer className="app-footer"><div><strong>FINANZAS AR</strong> · Un producto de investigación de EconSur</div><div><a href="https://data912.apidocs.ar/" target="_blank" rel="noreferrer">Documentación Data912 <ExternalLink size={11} /></a><span> · </span><a href="https://data912.com/" target="_blank" rel="noreferrer">Proveedor <ExternalLink size={11} /></a></div></footer>
      <div className="data-disclaimer"><CircleAlert size={14} /><span><strong>Advertencia sobre la fuente:</strong> Data912 declara que sus datos son de carácter educativo, no son estrictamente en tiempo real y pueden estar sujetos a caché aproximada de dos horas. La actualización automática solo vuelve a consultar el endpoint; no fuerza la renovación del dato de origen. No utilizar estos valores como precios de ejecución ni como recomendación de inversión.</span></div>
      <div className="bottom-controls"><label><input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} /> Actualización automática</label><select value={refreshMs} onChange={(e) => setRefreshMs(Number(e.target.value))} disabled={!autoRefresh}>{refreshChoices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select><span>Consultado: {lastUpdateLabel}</span></div>
    </main>
  </div>;
}

function RiskCard({ title, items, percentile = false }: { title: string; items: [string, number | null | undefined][]; percentile?: boolean }) {
  return <section className="panel-card risk-card"><span className="eyebrow">{title}</span>{items.map(([label, value]) => <div className="risk-row" key={label}><span>{label}</span><strong>{num(value) === null ? '—' : fmtPct(Number(value) * 100)}</strong></div>)}{percentile && <small>Escala de 0% a 100% de la distribución histórica.</small>}</section>;
}

function mergeComparison(series: { ticker: string; data: { date: string | null; value: number | null }[] }[]) {
  const dates = Array.from(new Set(series.flatMap((s) => s.data.map((x) => x.date).filter((d): d is string => Boolean(d))))).sort();
  return dates.map((date) => {
    const row: Record<string, string | number | null> = { date };
    for (const s of series) {
      const value = s.data.find((x) => x.date === date)?.value;
      row[s.ticker] = value ?? null;
    }
    return row;
  });
}
function buildComparisonRows(series: { ticker: string; data: { date: string | null; value: number | null }[] }[]) {
  return mergeComparison(series).map((r) => r as Row);
}
