// Catálogo de títulos públicos argentinos: condiciones de emisión y cronogramas.
// Relevado el 2026-12-20 desde prospectos (SEC), Ley 27.556, Resoluciones Conjuntas
// Finanzas/Hacienda, comunicaciones BCRA y resultados de licitación (argentina.gob.ar).
// Los flujos solo se generan automáticamente cuando el cronograma está verificado
// (pagos reales ene/jul-2026 reconciliados). El resto requiere que el usuario ingrese
// el pago final proyectado. Nada acá es asesoramiento de inversión.

import { addDays, formatIsoDate, parseUtcDate, rateAt, rollForward, yearFraction, type Period } from './fixed-income';

export type Category = 'usd' | 'usd-tesoro' | 'bopreal' | 'lecap' | 'tamar' | 'dl' | 'cer' | 'dual' | 'reest';
export type Verification = 'verificado' | 'parcial' | 'no-verificado';

export const categoryLabels: Record<Category, string> = {
  usd: 'Bonares y Globales (USD)',
  'usd-tesoro': 'Bonares del Tesoro (USD)',
  bopreal: 'BOPREAL (USD)',
  lecap: 'LECAP / BONCAP (tasa fija $)',
  tamar: 'Tasa TAMAR ($)',
  dl: 'Dólar linked',
  cer: 'CER (ajustables por inflación)',
  dual: 'Duales (CER / TAMAR)',
  reest: 'Par / Discount / Cuasipar 2005',
};

export type Schedule = {
  start: string;                       // inicio del primer período modelado
  ends: string[];                      // fechas nominales de fin de cada período
  steps: { from: string; ratePct: number }[];
  amort: { date: string; pct: number }[];   // % del VN original en fecha nominal
  payRule: 'next' | 'prev-eom';        // 'next': fin de semana → día siguiente; 'prev-eom': último hábil del mes
  startResidual: number;
};

export type Instrument = {
  id: string;
  name: string;
  category: Category;
  currency: 'USD' | 'ARS';
  law?: string;
  maturity: string;
  verification: Verification;
  schedule?: Schedule;
  /** Sin cronograma automático: el usuario carga el pago final por 100 VN. */
  manual?: { label: string };
  /** Ajuste CER: la fecha de emisión (10 días hábiles antes) define el CER base. */
  cer?: { issue?: string; issueSource: 'resolución' | 'a confirmar' };
  info?: boolean;                      // solo ficha, sin cálculo
  quoteSymbols: string[];              // símbolos candidatos en Data912 (primero el preferido)
  coupon: string;                      // descripción corta del cupón/rendimiento
  notes?: string;
  sources: string[];
};

/* ---------- generadores de fechas ---------- */
function semiannual(fromIso: string, toIso: string, a: [number, number], b: [number, number]): string[] {
  const out: string[] = [];
  const y0 = Number(fromIso.slice(0, 4));
  const y1 = Number(toIso.slice(0, 4));
  for (let y = y0; y <= y1; y += 1) {
    for (const [m, d] of [a, b].sort((p, q) => p[0] - q[0])) {
      const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (iso > fromIso && iso <= toIso) out.push(iso);
    }
  }
  return out;
}
function monthEnds(fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  const f = parseUtcDate(fromIso)!;
  let y = f.getUTCFullYear();
  let m = f.getUTCMonth();
  for (let i = 0; i < 600; i += 1) {
    const last = new Date(Date.UTC(y, m + 1, 0));
    const iso = formatIsoDate(last);
    if (iso > toIso) break;
    if (iso > fromIso) out.push(iso);
    m += 1;
    if (m > 11) { m = 0; y += 1; }
  }
  return out;
}
function equalAmort(dates: string[]): { date: string; pct: number }[] {
  return dates.map((date) => ({ date, pct: 100 / dates.length }));
}

/** Último día hábil del mes (lun–vie; 31-dic se trata como no hábil bancario). Feriados no incluidos. */
function lastBusinessDay(nominalEom: string): string {
  let d = nominalEom;
  const isNonBusiness = (iso: string) => {
    const dt = parseUtcDate(iso)!;
    return dt.getUTCDay() === 0 || dt.getUTCDay() === 6 || (dt.getUTCMonth() === 11 && dt.getUTCDate() === 31);
  };
  while (isNonBusiness(d)) d = addDays(d, -1);
  return d;
}

/** Construye los períodos de cupón con cupón y amortización por 100 VN originales. */
export function buildPeriods(inst: Instrument): Period[] {
  const s = inst.schedule;
  if (!s) return [];
  const periods: Period[] = [];
  let prev = s.start;
  let residual = s.startResidual;
  s.ends.forEach((end, i) => {
    const isLast = i === s.ends.length - 1;
    const ratePct = rateAt(s.steps, prev);
    const yf = yearFraction(prev, end, '30/360') ?? 0;
    const coupon = ratePct / 100 * residual * yf;
    const scheduled = s.amort.find((a) => a.date === end)?.pct ?? 0;
    const amortization = isLast ? residual : Math.min(scheduled, residual);
    periods.push({
      start: prev, end, pay: s.payRule === 'next' ? rollForward(end) : lastBusinessDay(end),
      ratePct, residualStart: residual, coupon, amortization,
    });
    residual -= amortization;
    prev = end;
  });
  return periods;
}

/* ---------- Bonares / Globales 2020 ---------- */
const SEMI_START = '2024-01-09';
const amortRange = (from: string, to: string) => semiannual(addDays(from, -1), to, [1, 9], [7, 9]);

const SEC = 'https://www.sec.gov/Archives/edgar/data/914021/000119312520221606/d68512d424b5.htm';
const LEY = 'https://www.argentina.gob.ar/normativa/nacional/norma-340826/texto';
const usdDefs: { base: string; name: string; maturity: string; steps: { from: string; ratePct: number }[]; amort: () => Schedule['amort']; coupon: string; notes?: string }[] = [
  { base: '29', name: '1% 2029', maturity: '2029-07-09', steps: [{ from: SEMI_START, ratePct: 1 }], amort: () => equalAmort(amortRange('2025-01-09', '2029-07-09')), coupon: '1% fijo · 10 cuotas del 10% desde 9-ene-2025' },
  { base: '30', name: 'Step Up 2030', maturity: '2030-07-09', steps: [{ from: SEMI_START, ratePct: 0.75 }, { from: '2027-07-09', ratePct: 1.75 }], amort: () => [{ date: '2024-07-09', pct: 4 }, ...amortRange('2025-01-09', '2030-07-09').map((date) => ({ date, pct: 8 }))], coupon: '0,75% (1,75% desde 9-jul-2027) · 4% en jul-2024 y 12 cuotas del 8%' },
  { base: '35', name: 'Step Up 2035', maturity: '2035-07-09', steps: [{ from: SEMI_START, ratePct: 4.125 }, { from: '2027-07-09', ratePct: 4.75 }, { from: '2028-07-09', ratePct: 5 }], amort: () => equalAmort(amortRange('2031-01-09', '2035-07-09')), coupon: '4,125% → 4,75% (jul-2027) → 5% (jul-2028) · 10 cuotas del 10% desde ene-2031' },
  { base: '38', name: 'Step Up 2038', maturity: '2038-01-09', steps: [{ from: SEMI_START, ratePct: 5 }], amort: () => equalAmort(amortRange('2027-07-09', '2038-01-09')), coupon: '5% fijo · 22 cuotas iguales desde 9-jul-2027' },
  { base: '41', name: 'Step Up 2041', maturity: '2041-07-09', steps: [{ from: SEMI_START, ratePct: 3.5 }, { from: '2029-07-09', ratePct: 4.875 }], amort: () => equalAmort(amortRange('2028-01-09', '2041-07-09')), coupon: '3,5% (4,875% desde 9-jul-2029) · 28 cuotas iguales desde ene-2028' },
];

const usdInstruments: Instrument[] = [];
for (const d of usdDefs) {
  const schedule: Schedule = { start: SEMI_START, ends: semiannual(SEMI_START, d.maturity, [1, 9], [7, 9]), steps: d.steps, amort: d.amort(), payRule: 'next', startResidual: 100 };
  const bonar = d.base === '38' ? 'AE38' : `AL${d.base}`;
  usdInstruments.push(
    { id: bonar, name: `Bonar ${d.name}`, category: 'usd', currency: 'USD', law: 'Argentina', maturity: d.maturity, verification: 'verificado', schedule, quoteSymbols: [`${bonar}D`, `${bonar}C`, bonar], coupon: d.coupon, notes: d.notes, sources: [SEC, LEY] },
    { id: `GD${d.base}`, name: `Global ${d.name}`, category: 'usd', currency: 'USD', law: 'Nueva York (no verificada textualmente)', maturity: d.maturity, verification: 'verificado', schedule, quoteSymbols: [`GD${d.base}D`, `GD${d.base}C`, `GD${d.base}`], coupon: d.coupon, sources: [SEC, LEY] },
  );
}
usdInstruments.push({
  id: 'GD46', name: 'Global Step Up 2046', category: 'usd', currency: 'USD', law: 'Nueva York (no verificada textualmente)', maturity: '2046-07-09', verification: 'verificado',
  schedule: {
    start: SEMI_START, ends: semiannual(SEMI_START, '2046-07-09', [1, 9], [7, 9]),
    steps: [{ from: SEMI_START, ratePct: 4.125 }, { from: '2027-07-09', ratePct: 4.375 }, { from: '2028-07-09', ratePct: 5 }],
    amort: equalAmort(amortRange('2025-01-09', '2046-07-09')), payRule: 'next', startResidual: 100,
  },
  quoteSymbols: ['GD46D', 'GD46C', 'GD46'], coupon: '4,125% → 4,375% (jul-2027) → 5% (jul-2028) · 44 cuotas desde ene-2025',
  notes: 'Sin gemelo Bonar. El tramo 4,125% y las 44 cuotas se reconciliaron con los pagos de ene y jul 2026.',
  sources: [SEC, 'https://www.bancoprovincia.com.ar/CDN/Get/Anexo_Canje'],
});

/* ---------- Bonares del Tesoro (cupón mensual) ---------- */
const monthlyBond = (id: string, name: string, issue: string, maturity: string, verification: Verification, sources: string[], notes?: string, skipFirst = false): Instrument => ({
  id, name, category: 'usd-tesoro', currency: 'USD', law: 'Argentina', maturity, verification,
  schedule: { start: issue, ends: monthEnds(issue, maturity).slice(skipFirst ? 1 : 0), steps: [{ from: issue, ratePct: 6 }], amort: [], payRule: 'prev-eom', startResidual: 100 },
  quoteSymbols: [`${id}D`, `${id}C`, id], coupon: '6% mensual vencido · bullet', notes, sources,
});
const treasuryUsd: Instrument[] = [
  monthlyBond('AO27', 'Bonar 2027 6%', '2026-02-27', '2027-10-29', 'verificado', ['https://www.argentina.gob.ar/normativa/nacional/norma-423406/texto'], 'Vence el 29-oct-2027. El último cupón se devenga hasta fin de mes nominal; fechas de pago aproximadas por feriados.', true),
  monthlyBond('AO28', 'Bonar 2028 6%', '2026-03-31', '2028-10-31', 'parcial', ['https://www.argentina.gob.ar/normativa/nacional/norma-424419/texto'], 'Fechas de cupón aproximadas (último día hábil del mes).'),
  monthlyBond('AO29', 'Bonar 2029 6%', '2026-07-17', '2029-10-31', 'parcial', ['https://www.argentina.gob.ar/normativa/nacional/norma-427741/texto'], 'Primer cupón irregular. Fechas aproximadas por feriados.', true),
];
// El AO27 vence el 29-oct-2027 (último hábil de octubre). Se fuerza el último período a esa fecha.
treasuryUsd[0].schedule!.ends = [...monthEnds('2026-02-27', '2027-09-30').slice(1), '2027-10-31'];

/* ---------- BOPREAL ---------- */
const bopreal: Instrument[] = [
  {
    id: 'BPO27', name: 'BOPREAL Serie 1 (2027)', category: 'bopreal', currency: 'USD', law: 'Argentina', maturity: '2027-10-31', verification: 'parcial',
    schedule: { start: '2026-04-30', ends: ['2026-10-31', '2027-04-30', '2027-10-31'], steps: [{ from: '2026-04-30', ratePct: 5 }], amort: [{ date: '2027-04-30', pct: 50 }, { date: '2027-10-31', pct: 50 }], payRule: 'next', startResidual: 100 },
    quoteSymbols: ['BPOA7', 'BPOB7', 'BPOC7', 'BPOD7', 'BPO27', 'BPOA7D', 'BPOB7D', 'BPOC7D', 'BPOD7D'],
    coupon: '5% semestral (30-abr / 31-oct) · 50% el 30-abr-2027 y 50% el 31-oct-2027',
    notes: 'Las subseries 1A–1D comparten flujos; difieren en la opción de rescate en pesos. Tickers de las subseries no confirmados en un texto oficial.',
    sources: ['https://www.bcra.gob.ar/archivos/Pdfs/comytexord/B12730.pdf', 'https://www.rava.com/perfil/BPOD7'],
  },
  {
    id: 'BPO28', name: 'BOPREAL Serie 4 (2028)', category: 'bopreal', currency: 'USD', law: 'Argentina', maturity: '2028-10-31', verification: 'verificado',
    schedule: { start: '2026-04-30', ends: ['2026-10-31', '2027-04-30', '2027-10-31', '2028-04-30', '2028-10-31'], steps: [{ from: '2026-04-30', ratePct: 3 }], amort: [], payRule: 'next', startResidual: 100 },
    quoteSymbols: ['BPO28', 'BPO8D', 'BPO28D', 'BPY8D'], coupon: '3% semestral (30-abr / 31-oct) · bullet',
    sources: ['https://www.bcra.gob.ar/Pdfs/noticias/serie-cuatro-bopreal.pdf'],
  },
];

/* ---------- Pesos, CER, DL, duales: ficha + pago final manual ---------- */
const GOV = 'https://www.argentina.gob.ar/noticias/';
const mk = (id: string, name: string, category: Category, maturity: string, verification: Verification, coupon: string, manualLabel: string, notes?: string, src: string[] = [GOV]): Instrument => ({
  id, name, category, currency: 'ARS', maturity, verification, manual: { label: manualLabel }, quoteSymbols: [id], coupon, notes, sources: src,
});
const CAP = 'Pago final por 100 VN (capital + intereses capitalizados)';
const pesos: Instrument[] = [
  mk('S29E7', 'LECAP ene-2027', 'lecap', '2027-01-29', 'parcial', 'Capitaliza mensual (TEM de emisión ≈2,25%)', CAP, 'Ticker asociado por vencimiento. Pago final no publicado en las páginas leídas.'),
  mk('T15E7', 'BONCAP ene-2027', 'lecap', '2027-01-15', 'parcial', 'Capitaliza mensual (TEM 2,05%)', CAP),
  mk('S16F7', 'LECAP feb-2027', 'lecap', '2027-02-16', 'verificado', 'Capitaliza mensual (TEM de corte 2,20%)', CAP),
  mk('S26F7', 'LECAP feb-2027 (26)', 'lecap', '2027-02-26', 'verificado', 'Capitaliza mensual (TEM de corte 2,10%)', CAP),
  mk('S16A7', 'LECAP abr-2027', 'lecap', '2027-04-16', 'verificado', 'Capitaliza mensual (TEM de corte 2,36%)', CAP),
  mk('T30A7', 'BONCAP abr-2027', 'lecap', '2027-04-30', 'parcial', 'Capitaliza mensual (TEM 2,55%)', CAP),
  mk('T31Y7', 'BONCAP may-2027', 'lecap', '2027-05-31', 'parcial', 'Capitaliza mensual (TEM 2,40%)', CAP, 'El llamado de 2025 lo rotula “Bono TAMAR”; el resultado lo muestra como tasa fija.'),
  mk('T30J7', 'BONCAP jun-2027', 'lecap', '2027-06-30', 'parcial', 'Capitaliza mensual (TEM 2,58%)', CAP),
  mk('S16L7', 'LECAP jul-2027', 'lecap', '2027-07-16', 'verificado', 'Capitaliza mensual (TEM de corte 2,50%)', CAP),
  mk('S31G7', 'LECAP ago-2027', 'lecap', '2027-08-31', 'verificado', 'Capitaliza mensual (TEM de corte 2,60%)', CAP),
  mk('M30A7', 'LETAMAR abr-2027', 'tamar', '2027-04-30', 'parcial', 'TAMAR + 2,50% capitalizada, pago al vencimiento', 'Pago final proyectado por 100 VN', 'Ticker según prensa; no figura en la página oficial.'),
  mk('M10Y7', 'LETAMAR may-2027', 'tamar', '2027-05-10', 'verificado', 'TAMAR + 4,00% capitalizada, pago al vencimiento', 'Pago final proyectado por 100 VN'),
  mk('TMF27', 'Bono TAMAR feb-2027', 'tamar', '2027-02-26', 'parcial', 'TAMAR + 6,50% (emisión feb-2026)', 'Pago final proyectado por 100 VN', 'Fechas de cupón no verificadas.'),
  mk('TML27', 'Bono TAMAR jul-2027', 'tamar', '2027-07-30', 'no-verificado', 'TAMAR + margen no verificado', 'Pago final proyectado por 100 VN'),
  mk('TMG27', 'Bono TAMAR ago-2027', 'tamar', '2027-08-31', 'parcial', 'TAMAR + margen (6,00% en la conversión de mar-2026)', 'Pago final proyectado por 100 VN'),
  mk('TMG28', 'Bono TAMAR ago-2028', 'tamar', '2028-08-31', 'parcial', 'TAMAR + 9,32% (corte oct-2026)', 'Pago final proyectado por 100 VN'),
  mk('D15E7', 'LELINK ene-2027', 'dl', '2027-01-15', 'verificado', 'Cero cupón vinculado a Com. A 3500', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)', 'Cotiza en pesos; el pago final depende del dólar A3500.'),
  mk('D12M7', 'LELINK mar-2027', 'dl', '2027-03-12', 'verificado', 'Cero cupón vinculado a Com. A 3500', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('D31M7', 'LELINK mar-2027 (31)', 'dl', '2027-03-31', 'verificado', 'Cero cupón vinculado a Com. A 3500', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('D10Y7', 'LELINK may-2027', 'dl', '2027-05-10', 'parcial', 'Cero cupón vinculado a Com. A 3500', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('TZV27', 'Bono DL jun-2027', 'dl', '2027-06-30', 'parcial', 'Cero cupón vinculado al dólar', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('D30N7', 'LELINK nov-2027', 'dl', '2027-11-30', 'verificado', 'Cero cupón vinculado a Com. A 3500', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('TZV28', 'Bono DL jun-2028', 'dl', '2028-06-30', 'parcial', 'Cero cupón vinculado al dólar', 'Pago final proyectado por 100 VN (en $ al A3500 esperado)'),
  mk('X29E7', 'CER ene-2027', 'cer', '2027-01-29', 'no-verificado', 'Ajuste CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)', 'Solo figura en Docta.'),
  mk('TZXM7', 'Boncer cero cupón mar-2027', 'cer', '2027-03-31', 'parcial', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXA7', 'CER abr-2027', 'cer', '2027-04-30', 'no-verificado', 'Ajuste CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)', 'Solo figura en Docta.'),
  mk('TZXY7', 'Boncer cero cupón may-2027', 'cer', '2027-05-31', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)', 'CER con rezago de 10 días hábiles.'),
  mk('TZX27', 'Boncer cero cupón jun-2027', 'cer', '2027-06-30', 'parcial', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXS7', 'Boncer cero cupón sep-2027', 'cer', '2027-09-30', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXO7', 'Boncer cero cupón oct-2027', 'cer', '2027-10-29', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXD7', 'CER dic-2027', 'cer', '2027-12-15', 'no-verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXM8', 'Boncer cero cupón mar-2028', 'cer', '2028-03-31', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZX28', 'Boncer cero cupón jun-2028', 'cer', '2028-06-30', 'parcial', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXS8', 'Boncer cero cupón sep-2028', 'cer', '2028-09-29', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXD8', 'Boncer cero cupón dic-2028', 'cer', '2028-12-15', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TZXM9', 'Boncer cero cupón mar-2029', 'cer', '2029-03-28', 'verificado', 'Cero cupón CER', 'Pago final proyectado por 100 VN (capital × CER final / CER base)'),
  mk('TXMJ8', 'Dual CER/TAMAR jun-2028', 'dual', '2028-06-30', 'parcial', 'Paga el mayor entre CER y TAMAR + 3%', 'Pago final proyectado por 100 VN'),
  mk('TXMD8', 'Dual CER/TAMAR dic-2028', 'dual', '2028-12-15', 'parcial', 'Paga el mayor entre CER y TAMAR + 3%', 'Pago final proyectado por 100 VN'),
  mk('TXMJ9', 'Dual CER/TAMAR jun-2029', 'dual', '2029-06-29', 'parcial', 'Paga el mayor entre CER y TAMAR + 3%', 'Pago final proyectado por 100 VN'),
  mk('TXMD9', 'Dual CER/TAMAR dic-2029', 'dual', '2029-12-14', 'verificado', 'Paga el mayor entre CER y TAMAR + 3%', 'Pago final proyectado por 100 VN'),
  mk('TXMJ0', 'Dual CER/TAMAR jun-2030', 'dual', '2030-06-28', 'parcial', 'Paga el mayor entre CER y TAMAR + 3%', 'Pago final proyectado por 100 VN'),
];
const infoOnly: Instrument[] = [
  { id: 'DICP', name: 'Discount $ 2033', category: 'reest', currency: 'ARS', maturity: '2033-12-31', verification: 'parcial', info: true, quoteSymbols: ['DICP'], coupon: '5,83% sobre capital ajustado por CER', notes: 'Cronograma de amortización no verificado.', sources: ['https://www.sec.gov/Archives/edgar/data/914021/000090342310000252/roa-424b5_0428.htm'] },
  { id: 'PARP', name: 'Par $ 2038', category: 'reest', currency: 'ARS', maturity: '2038-12-31', verification: 'parcial', info: true, quoteSymbols: ['PARP'], coupon: '2,48% sobre capital ajustado por CER', notes: 'Frecuencia de cupón y amortización no verificadas.', sources: ['https://www.sec.gov/Archives/edgar/data/914021/000090342310000252/roa-424b5_0428.htm'] },
  { id: 'CUAP', name: 'Cuasipar $ 2045', category: 'reest', currency: 'ARS', maturity: '2045-12-31', verification: 'parcial', info: true, quoteSymbols: ['CUAP'], coupon: '3,31% sobre capital ajustado por CER', notes: 'Frecuencia de cupón y amortización no verificadas.', sources: ['https://www.sec.gov/Archives/edgar/data/914021/000090342310000252/roa-424b5_0428.htm'] },
];


/* ---------- CER amortizables: flujos en unidades CER (capital ajustado) ---------- */
const cerAmort: Instrument[] = [
  {
    id: 'TX28', name: 'Boncer 2,25% 2028', category: 'cer', currency: 'ARS', maturity: '2028-11-09', verification: 'parcial',
    cer: { issue: '2020-09-04', issueSource: 'resolución' },
    schedule: { start: '2026-11-09', ends: ['2027-05-09', '2027-11-09', '2028-05-09', '2028-11-09'], steps: [{ from: '2026-11-09', ratePct: 2.25 }], amort: [], payRule: 'next', startResidual: 40 },
    quoteSymbols: ['TX28'], coupon: '2,25% sobre capital ajustado por CER · 4 cuotas semestrales restantes del 10% (9-may / 9-nov)',
    notes: 'Cronograma según Rava/Docta y emisión Ley 27.556 (4-sep-2020); residual 40% tras la cuota de nov-2026. Base 30/360. No se leyó el prospecto.',
    sources: ['https://www.rava.com/perfil/TX28', 'https://www.boletinoficial.gob.ar/pdf/aviso/primera/258942/20220314'],
  },
  {
    id: 'TX31', name: 'Boncer 2,50% 2031', category: 'cer', currency: 'ARS', maturity: '2031-11-30', verification: 'parcial',
    cer: { issueSource: 'a confirmar' },
    schedule: { start: '2026-11-30', ends: semiannual('2026-11-30', '2031-11-30', [5, 30], [11, 30]), steps: [{ from: '2026-11-30', ratePct: 2.5 }], amort: [], payRule: 'next', startResidual: 100 },
    quoteSymbols: ['TX31'], coupon: '2,50% sobre capital ajustado por CER · 10 cuotas semestrales del 10% desde 30-may-2027',
    notes: 'Fuentes secundarias (Docta y prensa). Ingresá la fecha de emisión para definir el CER base.',
    sources: ['https://elyex.com/como-es-el-bono-tx31-que-usara-el-gobierno/'],
  },
];
cerAmort[0].schedule!.amort = cerAmort[0].schedule!.ends.map((date) => ({ date, pct: 10 }));
cerAmort[1].schedule!.amort = equalAmort(cerAmort[1].schedule!.ends);

// Fechas de emisión (según Resoluciones Conjuntas) de los CER y duales: definen el CER base.
const cerIssue: Record<string, string> = {
  TZXY7: '2025-12-15', TZXS7: '2026-03-31', TZXM8: '2026-04-01', TZXS8: '2026-03-31', TZXM9: '2026-04-01',
  TZXO7: '2026-06-30', TZXD8: '2026-06-30', TXMJ9: '2026-04-30', TXMJ8: '2026-05-15', TXMD8: '2026-06-12', TXMD9: '2026-06-12', TXMJ0: '2026-06-12',
};
for (const i of pesos) {
  if (i.category === 'cer' || i.category === 'dual') i.cer = { issue: cerIssue[i.id], issueSource: cerIssue[i.id] ? 'resolución' : 'a confirmar' };
}

export const instruments: Instrument[] = [...usdInstruments, ...treasuryUsd, ...bopreal, ...pesos, ...cerAmort, ...infoOnly];
export const instrumentById = (id: string) => instruments.find((i) => i.id === id);
export const hasAutoSchedule = (i: Instrument) => Boolean(i.schedule);
export const catalogAsOf = '2026-12-20';

export type CurveGroup = 'Bonares' | 'Globales' | 'Bonares del Tesoro' | 'BOPREAL';
export function curveGroup(i: Instrument): CurveGroup | null {
  if (i.category === 'usd') return i.id.startsWith('GD') ? 'Globales' : 'Bonares';
  if (i.category === 'usd-tesoro') return 'Bonares del Tesoro';
  if (i.category === 'bopreal') return 'BOPREAL';
  return null;
}
