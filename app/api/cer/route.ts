import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Serie CER oficial del BCRA (API Estadísticas Monetarias, pública y sin autenticación).
// El idVariable no está documentado en el catálogo: se resuelve por descripción en el listado
// y, si falla, se usa BCRA_CER_ID (por defecto 30, el id histórico del CER en la API del BCRA).
const BASE = (process.env.BCRA_API_BASE || 'https://api.bcra.gob.ar/estadisticas').replace(/\/+$/, '');
const VERSIONS = ['v3.0', 'v4.0'] as const;
const FALLBACK_ID = Number(process.env.BCRA_CER_ID || 30);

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

function rowsOf(payload: unknown): Record<string, unknown>[] {
  const results = (payload as { results?: unknown })?.results;
  return Array.isArray(results) ? (results as Record<string, unknown>[]) : [];
}

async function resolveId(version: string): Promise<{ id: number; descripcion: string; byLookup: boolean }> {
  try {
    const list = rowsOf(await getJson(`${BASE}/${version}/monetarias?limit=3000`));
    const match = list.find((r) => {
      const d = String(r.descripcion ?? '');
      return /coeficiente de estabilizaci[oó]n de referencia|\bCER\b/i.test(d) && !/UVA|UVI|CVS|ICL|HIPOTEC/i.test(d);
    });
    if (match && Number.isFinite(Number(match.idVariable))) return { id: Number(match.idVariable), descripcion: String(match.descripcion), byLookup: true };
  } catch { /* se usa el id de respaldo */ }
  return { id: FALLBACK_ID, descripcion: 'CER (id de respaldo)', byLookup: false };
}

async function fetchSeries(version: string, id: number, desde: string, hasta: string): Promise<Point[]> {
  const out: Point[] = [];
  for (let offset = 0; offset < 12_000; offset += 3000) {
    const payload = await getJson(`${BASE}/${version}/monetarias/${id}?desde=${desde}&hasta=${hasta}&limit=3000&offset=${offset}`);
    const rows = rowsOf(payload);
    // v3.0: results = [{ idVariable, fecha, valor }]; v4.0: results = [{ idVariable, detalle: [{ fecha, valor }] }]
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
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(q.get('desde') ?? '') ? (q.get('desde') as string) : '2020-08-01';
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(q.get('hasta') ?? '') ? (q.get('hasta') as string) : '2030-12-31';
  const errors: string[] = [];

  for (const version of VERSIONS) {
    try {
      const variable = await resolveId(version);
      const series = await fetchSeries(version, variable.id, desde, hasta);
      if (series.length < 30) throw new Error(`serie demasiado corta (${series.length} datos); revisá BCRA_CER_ID`);
      series.sort((a, b) => a.fecha.localeCompare(b.fecha));
      return NextResponse.json({
        idVariable: variable.id, descripcion: variable.descripcion, resolvedByLookup: variable.byLookup, version,
        fetchedAt: new Date().toISOString(), count: series.length, series,
      }, { headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=21600' } });
    } catch (error) {
      errors.push(`${version}: ${error instanceof Error ? (error.name === 'AbortError' ? 'tiempo de espera agotado' : error.message) : 'error'}`);
    }
  }
  return NextResponse.json({ error: 'No fue posible obtener la serie CER del BCRA.', detail: errors }, { status: 502 });
}
