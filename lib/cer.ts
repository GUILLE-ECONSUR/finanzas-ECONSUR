// CER (Coeficiente de Estabilización de Referencia): serie del BCRA y proyección.
//
// Mecánica (verificada empíricamente sobre la serie oficial B 13255): dentro de cada ventana
// que va del día 16 de un mes al día 15 del siguiente, el CER crece a un factor diario
// constante: CER(t) = CER(t-1) × (1 + π)^(1/N), con π la inflación mensual que fija la ventana
// y N los días de la ventana. Más allá del último valor publicado se proyecta con una
// inflación mensual supuesta. Los bonos ajustan con CER de 10 días hábiles antes
// (RC Finanzas/Hacienda). Los días hábiles se aproximan con lunes a viernes (sin feriados).

import { accruedAt, addDays, analyzeBond, flowsAfter, parseUtcDate, residualAt, type BondResult, type DayCountConvention, type Flow } from './fixed-income';
import { buildPeriods, type Instrument } from './bond-catalog';

export type CerPoint = { date: string; value: number };

export type CerModel = {
  lastDate: string;
  lastValue: number;
  impliedMonthlyPct: number;       // inflación mensual implícita en la última ventana publicada
  monthlyPct: number;              // supuesto usado para proyectar
  valueAt: (date: string) => number | null;
};

/** Resta n días hábiles (lunes a viernes). */
export function lagBusinessDays(iso: string, n: number): string {
  let d = iso;
  let left = n;
  while (left > 0) {
    d = addDays(d, -1);
    const w = parseUtcDate(d)?.getUTCDay() ?? 1;
    if (w !== 0 && w !== 6) left -= 1;
  }
  return d;
}

function windowDays(iso: string): number {
  const d = parseUtcDate(iso)!;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const startMonth = d.getUTCDate() >= 16 ? m : m - 1;
  const a = Date.UTC(y, startMonth, 15);
  const b = Date.UTC(y, startMonth + 1, 15);
  return Math.round((b - a) / 86_400_000);
}

export function makeCerModel(points: CerPoint[], monthlyPctOverride?: number): CerModel | null {
  const clean = points.filter((p) => p.date && Number.isFinite(p.value) && p.value > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (clean.length < 2) return null;
  const map = new Map<string, number>(clean.map((p) => [p.date.slice(0, 10), p.value]));
  const first = clean[0].date.slice(0, 10);
  const last = clean[clean.length - 1];
  const lastDate = last.date.slice(0, 10);
  const prev = clean[clean.length - 2];
  const dailyFactor = last.value / prev.value;
  const n = windowDays(lastDate);
  const implied = (Math.pow(dailyFactor, n) - 1) * 100;
  const monthly = monthlyPctOverride !== undefined && Number.isFinite(monthlyPctOverride) ? monthlyPctOverride : implied;

  let projectedUntil = lastDate;
  const extend = (target: string) => {
    let guard = 0;
    while (projectedUntil < target && guard < 4000) {
      const next = addDays(projectedUntil, 1);
      const f = Math.pow(1 + monthly / 100, 1 / windowDays(next));
      map.set(next, (map.get(projectedUntil) as number) * f);
      projectedUntil = next;
      guard += 1;
    }
  };
  const valueAt = (date: string): number | null => {
    const d = date.slice(0, 10);
    if (d < first) return null;
    if (d > lastDate) extend(d);
    for (let k = 0, x = d; k < 12; k += 1, x = addDays(x, -1)) {
      const v = map.get(x);
      if (v !== undefined) return v;
    }
    return null;
  };
  return { lastDate, lastValue: last.value, impliedMonthlyPct: implied, monthlyPct: monthly, valueAt };
}

/** Coeficiente de ajuste a una fecha respecto de la emisión: CER(t−10 hábiles) / CER(emisión−10 hábiles). */
export function cerCoefficient(model: CerModel, issue: string, date: string): { coef: number | null; base: number | null; current: number | null } {
  const base = model.valueAt(lagBusinessDays(issue, 10));
  const current = model.valueAt(lagBusinessDays(date, 10));
  return { coef: base && current ? current / base : null, base, current };
}

export type CerValuation = {
  nominal: BondResult | null;      // TIR nominal con CER proyectado
  real: BondResult | null;         // TIR real (flujos en unidades CER; no depende de la proyección)
  coef: number | null;
  base: number | null;
  flows: Flow[];                   // flujos nominales proyectados
  payoffCerLeg: number | null;     // pago final por 100 VN de la pata CER (solo bullets)
  error: string | null;
};

/** Valúa un bono CER (cero cupón o con cronograma) a un precio limpio nominal observado. */
export function valueCerBond(inst: Instrument, issue: string, model: CerModel, settlement: string, cleanPrice: number, dayCount: DayCountConvention): CerValuation {
  const empty = { nominal: null, real: null, coef: null, base: null, flows: [] as Flow[], payoffCerLeg: null };
  if (!parseUtcDate(issue)) return { ...empty, error: 'Ingresá la fecha de emisión del bono (define el CER base).' };
  const { coef, base } = cerCoefficient(model, issue, settlement);
  if (!coef || !base) return { ...empty, error: 'La serie CER no cubre la fecha de emisión o de liquidación.' };

  if (inst.schedule) {
    const periods = buildPeriods(inst);
    const unitFlows = flowsAfter(periods, settlement);
    const { accrued, ratePct } = accruedAt(periods, settlement);
    const residual = residualAt(periods, settlement);
    const nominalFlows: Flow[] = [];
    for (const f of unitFlows) {
      const c = cerCoefficient(model, issue, f.date).coef;
      if (!c) return { ...empty, coef, base, error: 'No hay CER proyectado para una fecha de pago.' };
      nominalFlows.push({ date: f.date, coupon: f.coupon * c, amortization: f.amortization * c });
    }
    const nominal = analyzeBond({ settlementDate: settlement, cleanPrice, accruedInterest: accrued * coef, residual: residual * coef, currentRatePct: ratePct, dayCount, flows: nominalFlows });
    const real = analyzeBond({ settlementDate: settlement, cleanPrice: cleanPrice / coef, accruedInterest: accrued, residual, currentRatePct: ratePct, dayCount, flows: unitFlows });
    return { nominal: nominal.result, real: real.result, coef, base, flows: nominalFlows, payoffCerLeg: null, error: nominal.error ?? real.error };
  }

  const cMat = cerCoefficient(model, issue, inst.maturity).coef;
  if (!cMat) return { ...empty, coef, base, error: 'No hay CER proyectado para la fecha de vencimiento.' };
  const payoff = 100 * cMat;
  const flows: Flow[] = [{ date: inst.maturity, coupon: 0, amortization: payoff }];
  const nominal = analyzeBond({ settlementDate: settlement, cleanPrice, accruedInterest: 0, residual: 100 * coef, currentRatePct: 0, dayCount, flows });
  const real = analyzeBond({ settlementDate: settlement, cleanPrice: cleanPrice / coef, accruedInterest: 0, residual: 100, currentRatePct: 0, dayCount, flows: [{ date: inst.maturity, coupon: 0, amortization: 100 }] });
  return { nominal: nominal.result, real: real.result, coef, base, flows, payoffCerLeg: payoff, error: nominal.error ?? real.error };
}

/** Pago final por 100 VN de la pata CER de un bullet (para duales). */
export function cerLegPayoff(model: CerModel, issue: string, maturity: string): number | null {
  const c = cerCoefficient(model, issue, maturity).coef;
  return c ? 100 * c : null;
}

