import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Tipo de cambio mayorista de referencia (Com. A 3500) de la API Estadísticas Monetarias del BCRA.
// idVariable 5 = "Tipo de cambio mayorista de referencia" (pesos por dólar), serie diaria.
const BASE = (process.env.BCRA_API_BASE || 'https://api.bcra.gob.ar/estadisticas').replace(/\/+$/, '');
const FX_ID = Number(process.env.BCRA_FX_ID || 5);
const VERSIONS = ['v3.0', 'v4.0'] as const;

type Point = { fecha: string; valor: number };

async function getJson(url: string, ms = 20_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json', 'User-Agent': 'FinanzasAR-EconSur/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSeries(version: string, desde: string, hasta: string): Promise<Point[]> {
  const out: Point[] = [];
  for (let offset = 0; offset < 12_000; offset += 3000) {
    const payload = await getJson(`${BASE}/${version}/monetarias/${FX_ID}?desde=${desde}&hasta=${hasta}&limit=3000&offset=${offset}`);
    const results = (payload as { results?: unknown })?.results;
    const rows = Array.isArray(results) ? (results as Record<string, unknown>[]) : [];
    const flat = rows.flatMap((r) => Array.isArray(r.detalle) ? (r.detalle as Record<string, unknown>[]) : [r]);
    for (const r of flat) {
      const valor = Number(r.valor);
      const fecha = String(r.fecha ?? '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(fecha) && Number.isFinite(valor) && valor > 0) out.push({ fecha, valor });
    }
    const count = Number((payload as { metadata?: { resultset?: { count?: number } } })?.metadata?.resultset?.count ?? 0);
    if (!rows.length || offset + 3000 >= count) break;
  }
  return out;
}

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const today = new Date().toISOString().slice(0, 10);
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(q.get('desde') ?? '') ? (q.get('desde') as string) : new Date(Date.now() - 800 * 86_400_000).toISOString().slice(0, 10);
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(q.get('hasta') ?? '') ? (q.get('hasta') as string) : today;
  const errors: string[] = [];
  for (const version of VERSIONS) {
    try {
      const series = await fetchSeries(version, desde, hasta);
      if (series.length < 5) throw new Error(`serie demasiado corta (${series.length} datos)`);
      series.sort((a, b) => a.fecha.localeCompare(b.fecha));
      return NextResponse.json({ idVariable: FX_ID, descripcion: 'Tipo de cambio mayorista de referencia (BCRA)', version, fetchedAt: new Date().toISOString(), count: series.length, series },
        { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=3600' } });
    } catch (error) {
      errors.push(`${version}: ${error instanceof Error ? (error.name === 'AbortError' ? 'tiempo de espera agotado' : error.message) : 'error'}`);
    }
  }
  return NextResponse.json({ error: 'No se pudo obtener el tipo de cambio mayorista del BCRA.', detail: errors }, { status: 502 });
}
