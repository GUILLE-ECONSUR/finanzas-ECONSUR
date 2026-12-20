import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Proxy de Data912 con ruta fija. El endpoint se recibe como ?path=/live/mep,
// evitando carpetas dinámicas con corchetes en el árbol del repositorio.
const staticEndpoints = new Set([
  '/live/mep', '/live/ccl', '/live/arg_stocks', '/live/arg_options', '/live/arg_cedears',
  '/live/arg_notes', '/live/arg_corp', '/live/arg_bonds', '/live/usa_adrs', '/live/usa_stocks',
]);

function allowedPath(path: string) {
  if (staticEndpoints.has(path)) return true;
  const tickerRoute = /^\/(historical\/(stocks|cedears|bonds)|eod\/(volatilities|option_chain))\/([A-Za-z0-9._-]{1,24})$/;
  return tickerRoute.test(path);
}

export async function GET(request: NextRequest) {
  const requestedPath = request.nextUrl.searchParams.get('path') ?? '';
  const path = requestedPath.startsWith('/') ? requestedPath : `/${requestedPath}`;

  // La allowlist también bloquea URLs externas, traversal y rutas no documentadas.
  if (!requestedPath || requestedPath.length > 200 || path.includes('\\') || path.includes('..') || path.includes('?') || path.includes('#') || !allowedPath(path)) {
    return NextResponse.json({ error: 'Endpoint no habilitado por este proxy.' }, { status: 404 });
  }

  const base = (process.env.DATA912_BASE_URL || 'https://data912.com').replace(/\/+$/, '');
  let upstream: URL;
  try {
    upstream = new URL(`${base}${path}`);
    if (upstream.protocol !== 'https:' || upstream.hostname !== new URL(base).hostname) throw new Error('HTTPS requerido');
  } catch {
    return NextResponse.json({ error: 'DATA912_BASE_URL debe ser una URL HTTPS válida.' }, { status: 500 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(upstream, {
      method: 'GET', cache: 'no-store', signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'FinanzasAR-EconSur/1.0' },
    });
    const body = await response.text();
    if (!response.ok) {
      return NextResponse.json({ error: `Data912 respondió HTTP ${response.status}.`, detail: body.slice(0, 500) }, { status: 502 });
    }
    let data: unknown;
    try { data = JSON.parse(body); }
    catch { return NextResponse.json({ error: 'La respuesta del proveedor no contiene JSON válido.' }, { status: 502 }); }

    return NextResponse.json(data, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, max-age=0',
        'X-Data912-Fetched-At': new Date().toISOString(),
        'X-Data912-Endpoint': path,
      },
    });
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError'
      ? 'La consulta a Data912 excedió el tiempo máximo de espera.'
      : 'No fue posible conectar con Data912.';
    return NextResponse.json({ error: message }, { status: 504 });
  } finally {
    clearTimeout(timeout);
  }
}
