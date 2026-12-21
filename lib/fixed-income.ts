// Motor de renta fija. Unidad de cálculo: 100 VN originales.
// Devengamiento de cupones: 30/360 sobre el residual al inicio del período.
// Descuento (TIR efectiva anual): ACT/365 por defecto (convención de mercado local).

export type DayCountConvention = 'ACT/365' | 'ACT/360' | '30/360';

export type Flow = { date: string; coupon: number; amortization: number };

/** Período de cupón de un bono con cronograma conocido. */
export type Period = {
  start: string;        // inicio del devengamiento (fecha nominal)
  end: string;          // fin del devengamiento (fecha nominal)
  pay: string;          // fecha efectiva de pago (ajustada por fin de semana)
  ratePct: number;      // tasa anual vigente en el período (%)
  residualStart: number;// capital residual al inicio (sobre 100 VN)
  coupon: number;       // cupón por 100 VN originales
  amortization: number; // amortización por 100 VN originales pagada en `pay`
};

export type BondAnalysisInput = {
  settlementDate: string;
  cleanPrice: number;
  accruedInterest: number;
  residual: number;
  currentRatePct: number;
  dayCount: DayCountConvention;
  flows: Flow[];
};

export type ValuedFlow = Flow & {
  days: number; yearFraction: number; total: number; presentValue: number; pvWeight: number;
};

export type BondResult = {
  yield: number;            // TIR efectiva anual
  yieldSemiannualTna: number; // TNA con capitalización semestral equivalente
  cleanPrice: number;
  dirtyPrice: number;
  accruedInterest: number;
  technicalValue: number;
  parity: number;
  currentYield: number | null;
  macaulayDuration: number;
  modifiedDuration: number;
  wal: number;              // vida promedio ponderada por amortizaciones (años)
  convexity: number;
  dv01: number;
  valuedFlows: ValuedFlow[];
};

/* ---------- fechas ---------- */
export function parseUtcDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return d;
}
export function formatIsoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}
export function addDays(iso: string, days: number): string {
  const d = parseUtcDate(iso);
  if (!d) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return formatIsoDate(d);
}
export function isWeekend(iso: string): boolean {
  const d = parseUtcDate(iso);
  if (!d) return false;
  const w = d.getUTCDay();
  return w === 0 || w === 6;
}
/** Siguiente día hábil (solo fines de semana; no incorpora feriados). */
export function nextBusinessDay(iso: string): string {
  let d = addDays(iso, 1);
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}
export function rollForward(iso: string): string {
  let d = iso;
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}

export function yearFraction(from: string, to: string, convention: DayCountConvention): number | null {
  const start = parseUtcDate(from);
  const end = parseUtcDate(to);
  if (!start || !end || end.getTime() < start.getTime()) return null;
  if (convention === '30/360') {
    const lastFeb = (date: Date) => date.getUTCMonth() === 1 && date.getUTCDate() === new Date(Date.UTC(date.getUTCFullYear(), 2, 0)).getUTCDate();
    let d1 = start.getUTCDate();
    let d2 = end.getUTCDate();
    if (d1 === 31 || lastFeb(start)) d1 = 30;
    if (d2 === 31 && d1 === 30) d2 = 30;
    return (360 * (end.getUTCFullYear() - start.getUTCFullYear()) + 30 * (end.getUTCMonth() - start.getUTCMonth()) + d2 - d1) / 360;
  }
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  return days / (convention === 'ACT/360' ? 360 : 365);
}

/* ---------- cronogramas ---------- */
export function rateAt(steps: { from: string; ratePct: number }[], date: string): number {
  let rate = steps[0]?.ratePct ?? 0;
  for (const s of steps) if (s.from <= date) rate = s.ratePct;
  return rate;
}

/** Capital residual (sobre 100) a la fecha de liquidación: descuenta amortizaciones ya pagadas. */
export function residualAt(periods: Period[], settlement: string): number {
  if (!periods.length) return 0;
  let residual = periods[0].residualStart;
  for (const p of periods) if (p.pay <= settlement) residual -= p.amortization;
  return Math.max(0, residual);
}

/** Interés corrido (30/360) del primer período no pagado. */
export function accruedAt(periods: Period[], settlement: string): { accrued: number; ratePct: number } {
  const p = periods.find((x) => x.pay > settlement);
  if (!p || settlement < p.start) return { accrued: 0, ratePct: p?.ratePct ?? 0 };
  const upTo = settlement < p.end ? settlement : p.end;
  const yf = yearFraction(p.start, upTo, '30/360') ?? 0;
  return { accrued: p.ratePct / 100 * p.residualStart * yf, ratePct: p.ratePct };
}

export function flowsAfter(periods: Period[], settlement: string): Flow[] {
  return periods.filter((p) => p.pay > settlement).map((p) => ({ date: p.pay, coupon: p.coupon, amortization: p.amortization }));
}

/* ---------- valuación ---------- */
function pv(flows: { amount: number; time: number }[], rate: number): number {
  if (rate <= -1) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (const f of flows) sum += f.amount / Math.pow(1 + rate, f.time);
  return sum;
}

function solveYield(flows: { amount: number; time: number }[], dirty: number): number | null {
  let low = -0.9999;
  let high = 1;
  if (pv(flows, low) - dirty <= 0) return null;
  while (pv(flows, high) - dirty > 0 && high < 1e6) high = high * 2 + 1;
  if (pv(flows, high) - dirty > 0) return null;
  for (let i = 0; i < 100; i += 1) {
    const mid = (low + high) / 2;
    if (pv(flows, mid) - dirty > 0) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

export function priceAtYield(flows: Flow[], settlement: string, dayCount: DayCountConvention, rate: number): number | null {
  if (!Number.isFinite(rate) || rate <= -1) return null;
  const f = flows.flatMap((x) => {
    const t = yearFraction(settlement, x.date, dayCount);
    const a = x.coupon + x.amortization;
    return t !== null && t > 0 && a > 0 ? [{ amount: a, time: t }] : [];
  });
  return f.length ? pv(f, rate) : null;
}

export function analyzeBond(input: BondAnalysisInput): { result: BondResult | null; error: string | null } {
  if (!parseUtcDate(input.settlementDate)) return { result: null, error: 'Ingresá una fecha de liquidación válida.' };
  if (!Number.isFinite(input.cleanPrice) || input.cleanPrice <= 0) return { result: null, error: 'Ingresá un precio de mercado positivo.' };
  const accrued = Number.isFinite(input.accruedInterest) ? Math.max(0, input.accruedInterest) : 0;
  const dirty = input.cleanPrice + accrued;

  const valued = input.flows
    .map((f) => ({ f, t: yearFraction(input.settlementDate, f.date, input.dayCount), total: f.coupon + f.amortization }))
    .filter((x) => x.t !== null && x.t > 0 && x.total > 0)
    .sort((a, b) => a.f.date.localeCompare(b.f.date));
  if (!valued.length) return { result: null, error: 'No quedan flujos futuros posteriores a la liquidación.' };

  const simple = valued.map((x) => ({ amount: x.total, time: x.t as number }));
  const y = solveYield(simple, dirty);
  if (y === null) return { result: null, error: 'No se pudo hallar una TIR superior a −100%. Revisá precio, moneda y escala (por 100 VN).' };

  const withPv = valued.map((x) => ({ ...x, time: x.t as number, presentValue: x.total / Math.pow(1 + y, x.t as number) }));
  const pvSum = withPv.reduce((s, x) => s + x.presentValue, 0);
  const mac = withPv.reduce((s, x) => s + x.time * x.presentValue, 0) / pvSum;
  const mod = mac / (1 + y);
  const convexity = withPv.reduce((s, x) => s + x.time * (x.time + 1) * x.presentValue, 0) / (pvSum * (1 + y) ** 2);
  const amortSum = withPv.reduce((s, x) => s + x.f.amortization, 0);
  const wal = amortSum > 0 ? withPv.reduce((s, x) => s + x.time * x.f.amortization, 0) / amortSum : (withPv[withPv.length - 1]?.time ?? 0);
  const technical = input.residual + accrued;
  const basis = input.dayCount === '30/360' || input.dayCount === 'ACT/360' ? 360 : 365;

  return {
    result: {
      yield: y,
      yieldSemiannualTna: 2 * (Math.sqrt(1 + y) - 1),
      cleanPrice: input.cleanPrice, dirtyPrice: dirty, accruedInterest: accrued, technicalValue: technical,
      parity: technical > 0 ? dirty / technical * 100 : Number.NaN,
      // Cupón corriente: cupón anual sobre capital residual / precio limpio.
      currentYield: input.currentRatePct > 0 ? input.currentRatePct / 100 * input.residual / input.cleanPrice * 100 : null,
      macaulayDuration: mac, modifiedDuration: mod, wal, convexity,
      dv01: pvSum * mod * 0.0001,
      valuedFlows: withPv.map((x) => ({
        ...x.f, days: Math.round(x.time * basis), yearFraction: x.time, total: x.total,
        presentValue: x.presentValue, pvWeight: pvSum > 0 ? x.presentValue / pvSum : 0,
      })),
    },
    error: null,
  };
}

/** Valuación completa a partir de un cronograma de períodos y un precio limpio. */
export function valueFromPeriods(periods: Period[], settlement: string, cleanPrice: number, dayCount: DayCountConvention) {
  const { accrued, ratePct } = accruedAt(periods, settlement);
  return analyzeBond({
    settlementDate: settlement, cleanPrice, accruedInterest: accrued,
    residual: residualAt(periods, settlement), currentRatePct: ratePct, dayCount,
    flows: flowsAfter(periods, settlement),
  });
}

/** Serie histórica de indicadores: la fecha de la barra es la de concertación; liquida T+1 hábil. */
export function historicalIndicators(periods: Period[], bars: { date: string | null; c?: number | null }[], dayCount: DayCountConvention) {
  const out: { date: string; price: number; ytm: number | null; parity: number | null; duration: number | null; dirty: number | null }[] = [];
  const first = periods[0]?.start ?? '';
  const last = periods[periods.length - 1]?.pay ?? '';
  for (const bar of bars) {
    const price = Number(bar.c);
    if (!bar.date || !Number.isFinite(price) || price <= 0) continue;
    const date = bar.date.slice(0, 10);
    const settle = nextBusinessDay(date);
    if (settle <= first || settle >= last) { out.push({ date, price, ytm: null, parity: null, duration: null, dirty: null }); continue; }
    const { result } = valueFromPeriods(periods, settle, price, dayCount);
    out.push({
      date, price,
      ytm: result ? result.yield * 100 : null,
      parity: result && Number.isFinite(result.parity) ? result.parity : null,
      duration: result ? result.modifiedDuration : null,
      dirty: result ? result.dirtyPrice : null,
    });
  }
  return out;
}
