export type Bar = { date: string | null; o?: number | null; h?: number | null; l?: number | null; c?: number | null; v?: number | null; dr?: number | null; sa?: number | null };

export function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function sortedBars(input: unknown): Bar[] {
  if (!Array.isArray(input)) return [];
  return (input as Bar[]).filter((x) => x && typeof x === 'object' && x.date && num(x.c) !== null)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export function standardDeviation(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function calculateMetrics(bars: Bar[]) {
  const usable = bars.filter((b) => num(b.c) !== null);
  if (usable.length < 2) return null;
  const first = Number(usable[0].c);
  const last = Number(usable[usable.length - 1].c);
  const returns = usable.slice(1).map((b, i) => Number(b.c) / Number(usable[i].c) - 1).filter(Number.isFinite);
  let peak = first;
  let maxDrawdown = 0;
  for (const bar of usable) {
    const close = Number(bar.c);
    peak = Math.max(peak, close);
    if (peak > 0) maxDrawdown = Math.min(maxDrawdown, close / peak - 1);
  }
  return {
    first, last, totalReturn: first ? last / first - 1 : 0,
    annualizedVolatility: standardDeviation(returns) * Math.sqrt(252),
    maxDrawdown, max: Math.max(...usable.map((b) => Number(b.h ?? b.c))),
    min: Math.min(...usable.map((b) => Number(b.l ?? b.c))), count: usable.length,
    firstDate: usable[0].date, lastDate: usable[usable.length - 1].date,
  };
}

export function toBase100(bars: Bar[]) {
  const base = bars.find((b) => num(b.c) !== null);
  if (!base || !num(base.c)) return [];
  const initial = Number(base.c);
  return bars.map((b) => ({ date: b.date, value: num(b.c) === null ? null : Number(b.c) / initial * 100 }));
}

export function csvFromRows(rows: Record<string, unknown>[], columns?: string[]) {
  if (!rows.length) return '';
  const keys = columns?.length ? columns : Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const quote = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [keys.map(quote).join(','), ...rows.map((row) => keys.map((key) => quote(row[key])).join(','))].join('\r\n');
}
