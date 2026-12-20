export type DayCountConvention = 'ACT/365' | 'ACT/360' | '30/360';

export type BondCashFlow = {
  id: number;
  date: string;
  coupon: number;
  amortization: number;
};

export type BondAnalysisInput = {
  settlementDate: string;
  priceInput: number;
  priceType: 'clean' | 'dirty';
  accruedInterest: number;
  residualPrincipal: number;
  annualCoupon: number;
  dayCount: DayCountConvention;
  cashFlows: BondCashFlow[];
};

export type ValuedCashFlow = BondCashFlow & {
  days: number;
  yearFraction: number;
  total: number;
  presentValue: number;
  pvWeight: number;
};

export type BondAnalysis = {
  yield: number;
  cleanPrice: number;
  dirtyPrice: number;
  accruedInterest: number;
  technicalValue: number;
  parity: number;
  currentYield: number | null;
  macaulayDuration: number;
  modifiedDuration: number;
  convexity: number;
  dv01: number;
  valuedFlows: ValuedCashFlow[];
};

function parseUtcDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 || date.getUTCDate() !== Number(match[3])) return null;
  return date;
}

export function yearFraction(from: string, to: string, convention: DayCountConvention): number | null {
  const start = parseUtcDate(from);
  const end = parseUtcDate(to);
  if (!start || !end || end.getTime() < start.getTime()) return null;
  if (convention === '30/360') {
    const y1 = start.getUTCFullYear();
    const y2 = end.getUTCFullYear();
    const m1 = start.getUTCMonth() + 1;
    const m2 = end.getUTCMonth() + 1;
    const isLastDayOfFebruary = (date: Date) => date.getUTCMonth() === 1 && date.getUTCDate() === new Date(Date.UTC(date.getUTCFullYear(), 2, 0)).getUTCDate();
    let d1 = start.getUTCDate();
    let d2 = end.getUTCDate();
    if (d1 === 31 || isLastDayOfFebruary(start)) d1 = 30;
    if (isLastDayOfFebruary(start) && isLastDayOfFebruary(end)) d2 = 30;
    else if (d2 === 31 && d1 === 30) d2 = 30;
    return (360 * (y2 - y1) + 30 * (m2 - m1) + d2 - d1) / 360;
  }
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  return days / (convention === 'ACT/360' ? 360 : 365);
}

function presentValueAtYield(flows: { amount: number; time: number }[], rate: number): number {
  if (rate <= -1) return Number.POSITIVE_INFINITY;
  return flows.reduce((sum, flow) => sum + flow.amount / Math.pow(1 + rate, flow.time), 0);
}

function solveYield(flows: { amount: number; time: number }[], dirtyPrice: number): number | null {
  const npvDifference = (rate: number) => presentValueAtYield(flows, rate) - dirtyPrice;
  let low = -0.999999;
  let high = 1;
  const lowValue = npvDifference(low);
  if (Number.isNaN(lowValue) || lowValue <= 0) return null;
  let highValue = npvDifference(high);
  while (highValue > 0 && high < 1_000_000) {
    high = high * 2 + 1;
    highValue = npvDifference(high);
  }
  if (!Number.isFinite(highValue) || highValue > 0) return null;
  for (let i = 0; i < 180; i += 1) {
    const middle = (low + high) / 2;
    const value = npvDifference(middle);
    if (value > 0) low = middle;
    else high = middle;
  }
  const result = (low + high) / 2;
  return Number.isFinite(result) ? result : null;
}

export function priceAtYield(cashFlows: BondCashFlow[], settlementDate: string, dayCount: DayCountConvention, rate: number): number | null {
  if (!Number.isFinite(rate) || rate <= -1) return null;
  const flows = cashFlows.flatMap((flow) => {
    const time = yearFraction(settlementDate, flow.date, dayCount);
    const amount = flow.coupon + flow.amortization;
    return time !== null && time > 0 && amount > 0 ? [{ amount, time }] : [];
  });
  if (!flows.length) return null;
  const price = presentValueAtYield(flows, rate);
  return Number.isFinite(price) ? price : null;
}

export function analyzeBond(input: BondAnalysisInput): { result: BondAnalysis | null; error: string | null } {
  if (!parseUtcDate(input.settlementDate)) return { result: null, error: 'Ingresá una fecha de liquidación válida.' };
  if (!Number.isFinite(input.priceInput) || input.priceInput <= 0) return { result: null, error: 'Ingresá un precio de mercado positivo.' };
  if (!Number.isFinite(input.accruedInterest) || input.accruedInterest < 0) return { result: null, error: 'El interés corrido no puede ser negativo.' };
  if (!Number.isFinite(input.residualPrincipal) || input.residualPrincipal <= 0) return { result: null, error: 'El valor residual debe ser mayor que cero.' };

  const accruedInterest = input.accruedInterest;
  const dirtyPrice = input.priceType === 'clean' ? input.priceInput + accruedInterest : input.priceInput;
  const cleanPrice = input.priceType === 'clean' ? input.priceInput : input.priceInput - accruedInterest;
  if (dirtyPrice <= 0 || cleanPrice <= 0) return { result: null, error: 'El precio sucio y el precio limpio deben ser positivos. Revisá el interés corrido y la base de cotización.' };

  for (const flow of input.cashFlows) {
    if (!Number.isFinite(flow.coupon) || !Number.isFinite(flow.amortization) || flow.coupon < 0 || flow.amortization < 0) {
      return { result: null, error: 'Cada cupón y amortización debe ser un número válido y no negativo.' };
    }
    if (flow.coupon + flow.amortization > 0 && !parseUtcDate(flow.date)) {
      return { result: null, error: 'Cada flujo con importe debe tener una fecha válida.' };
    }
  }

  const valuedFlows = input.cashFlows
    .map((flow) => {
      const fraction = yearFraction(input.settlementDate, flow.date, input.dayCount);
      const total = flow.coupon + flow.amortization;
      return { flow, fraction, total };
    })
    .filter((x) => x.fraction !== null && x.fraction > 0 && x.total > 0)
    .sort((a, b) => a.flow.date.localeCompare(b.flow.date));

  if (!valuedFlows.length) return { result: null, error: 'Cargá al menos un flujo positivo con fecha posterior a la liquidación.' };

  const simplifiedFlows = valuedFlows.map((x) => ({ amount: x.total, time: x.fraction as number }));
  const yieldRate = solveYield(simplifiedFlows, dirtyPrice);
  if (yieldRate === null) return { result: null, error: 'No se pudo encontrar una TIR real superior a -100%. Revisá precio, moneda, escala y flujos futuros.' };

  const flowsWithPv = valuedFlows.map((x) => {
    const time = x.fraction as number;
    const presentValue = x.total / Math.pow(1 + yieldRate, time);
    return { ...x, presentValue, time };
  });
  const pvSum = flowsWithPv.reduce((sum, x) => sum + x.presentValue, 0);
  const macaulayDuration = flowsWithPv.reduce((sum, x) => sum + x.time * x.presentValue, 0) / dirtyPrice;
  const modifiedDuration = macaulayDuration / (1 + yieldRate);
  const convexity = flowsWithPv.reduce((sum, x) => sum + x.time * (x.time + 1) * x.presentValue, 0) / (dirtyPrice * Math.pow(1 + yieldRate, 2));
  const technicalValue = input.residualPrincipal + accruedInterest;
  const annualCoupon = Math.max(0, input.annualCoupon);

  return {
    result: {
      yield: yieldRate,
      cleanPrice,
      dirtyPrice,
      accruedInterest,
      technicalValue,
      parity: technicalValue > 0 ? dirtyPrice / technicalValue * 100 : Number.NaN,
      currentYield: annualCoupon > 0 ? annualCoupon / cleanPrice * 100 : null,
      macaulayDuration,
      modifiedDuration,
      convexity,
      dv01: dirtyPrice * modifiedDuration * 0.0001,
      valuedFlows: flowsWithPv.map((x) => ({
        ...x.flow,
        days: Math.round(x.time * (input.dayCount === 'ACT/360' ? 360 : input.dayCount === '30/360' ? 360 : 365)),
        yearFraction: x.time,
        total: x.total,
        presentValue: x.presentValue,
        pvWeight: pvSum > 0 ? x.presentValue / pvSum : 0,
      })),
    },
    error: null,
  };
}

export function formatIsoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function addMonthsKeepingDay(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const targetMonth = new Date(Date.UTC(year, month, 1));
  const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate();
  targetMonth.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return targetMonth;
}

export function generateBulletFlows(args: {
  settlementDate: string;
  firstCouponDate: string;
  maturityDate: string;
  annualCouponPct: number;
  frequency: 1 | 2 | 4 | 12;
}): BondCashFlow[] {
  const settlement = parseUtcDate(args.settlementDate);
  const first = parseUtcDate(args.firstCouponDate);
  const maturity = parseUtcDate(args.maturityDate);
  if (!settlement || !first || !maturity || first.getTime() <= settlement.getTime() || maturity.getTime() < first.getTime() || args.annualCouponPct < 0) return [];
  const monthStep = 12 / args.frequency;
  const couponAmount = 100 * args.annualCouponPct / 100 / args.frequency;
  const flows: BondCashFlow[] = [];
  let current = new Date(first.getTime());
  let id = 1;
  while (current <= maturity && flows.length < 120) {
    const isMaturity = current.getTime() >= maturity.getTime();
    const date = isMaturity ? maturity : current;
    flows.push({ id: id++, date: formatIsoDate(date), coupon: couponAmount, amortization: isMaturity ? 100 : 0 });
    if (isMaturity) break;
    const next = addMonthsKeepingDay(current, monthStep);
    current = next.getTime() > maturity.getTime() ? new Date(maturity.getTime()) : next;
  }
  if (flows.length && flows[flows.length - 1].date !== args.maturityDate) {
    flows.push({ id, date: args.maturityDate, coupon: couponAmount, amortization: 100 });
  }
  return flows;
}
