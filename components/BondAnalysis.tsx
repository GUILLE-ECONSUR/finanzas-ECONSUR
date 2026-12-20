'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, Download, Info, Plus, RefreshCw, Trash2, TrendingUp } from 'lucide-react';
import { analyzeBond, generateBulletFlows, priceAtYield, type BondCashFlow, type DayCountConvention } from '@/lib/fixed-income';

type Row = Record<string, unknown>;
type EditableFlow = { id: number; date: string; coupon: string; amortization: string };
type PriceType = 'clean' | 'dirty';

function numberFrom(value: string): number {
  if (value.trim() === '') return Number.NaN;
  return Number(value.replace(',', '.'));
}
function fmt(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
function fmtPct(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${fmt(value * 100, digits)}%`;
}
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function csvDownload(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  const escape = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const content = [columns.map(escape).join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', content], { type: 'text/csv;charset=utf-8;' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function BondMetric({ label, value, detail, highlight = false }: { label: string; value: string; detail: string; highlight?: boolean }) {
  return <div className={`bond-metric ${highlight ? 'highlight' : ''}`}>
    <span>{label}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </div>;
}

export default function BondAnalysis({ quotes, onRefresh }: { quotes: Row[]; onRefresh: () => void }) {
  const [ticker, setTicker] = useState('AL30');
  const [priceInput, setPriceInput] = useState('');
  const [priceType, setPriceType] = useState<PriceType>('clean');
  const [currency, setCurrency] = useState('ARS');
  const [bondType, setBondType] = useState('Nominal fijo');
  const [settlementDate, setSettlementDate] = useState(localToday());
  const [dayCount, setDayCount] = useState<DayCountConvention>('ACT/365');
  const [accruedInterest, setAccruedInterest] = useState('0');
  const [residualPrincipal, setResidualPrincipal] = useState('100');
  const [annualCoupon, setAnnualCoupon] = useState('0');
  const [flows, setFlows] = useState<EditableFlow[]>([]);
  const [builderFirstDate, setBuilderFirstDate] = useState('');
  const [builderMaturity, setBuilderMaturity] = useState('');
  const [builderCoupon, setBuilderCoupon] = useState('');
  const [builderFrequency, setBuilderFrequency] = useState<'1' | '2' | '4' | '12'>('2');
  const [flowMessage, setFlowMessage] = useState('');
  const [priceMessage, setPriceMessage] = useState('');

  const tickerQuote = useMemo(() => quotes.find((row) => String(row.symbol ?? '').toUpperCase() === ticker.trim().toUpperCase()), [quotes, ticker]);
  const flowValues: BondCashFlow[] = useMemo(() => flows.map((flow) => ({
    id: flow.id,
    date: flow.date,
    coupon: numberFrom(flow.coupon),
    amortization: numberFrom(flow.amortization),
  })), [flows]);

  const analysis = useMemo(() => analyzeBond({
    settlementDate,
    priceInput: numberFrom(priceInput),
    priceType,
    accruedInterest: numberFrom(accruedInterest),
    residualPrincipal: numberFrom(residualPrincipal),
    annualCoupon: numberFrom(annualCoupon),
    dayCount,
    cashFlows: flowValues,
  }), [settlementDate, priceInput, priceType, accruedInterest, residualPrincipal, annualCoupon, dayCount, flowValues]);

  const useQuote = (field: 'c' | 'px_bid' | 'px_ask') => {
    const value = tickerQuote?.[field];
    if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
      setPriceMessage('Data912 no devolvió ese precio para el ticker seleccionado.');
      return;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setPriceMessage('La cotización seleccionada no es un precio positivo válido.');
      return;
    }
    setPriceInput(String(parsed));
    setPriceMessage(`Se copió ${field === 'c' ? 'el último valor' : field === 'px_bid' ? 'el bid' : 'el ask'} de Data912. Confirmá unidad de cotización y si corresponde a precio limpio o sucio.`);
  };

  const addFlow = () => {
    const nextId = flows.reduce((max, flow) => Math.max(max, flow.id), 0) + 1;
    setFlows((previous) => [...previous, { id: nextId, date: '', coupon: '0', amortization: '0' }]);
    setFlowMessage('');
  };
  const updateFlow = (id: number, field: 'date' | 'coupon' | 'amortization', value: string) => {
    setFlows((previous) => previous.map((flow) => flow.id === id ? { ...flow, [field]: value } : flow));
  };
  const removeFlow = (id: number) => setFlows((previous) => previous.filter((flow) => flow.id !== id));

  const generateFlows = () => {
    const coupon = numberFrom(builderCoupon);
    if (!Number.isFinite(coupon) || coupon < 0) {
      setFlowMessage('Ingresá una tasa de cupón anual válida y no negativa.');
      return;
    }
    const generated = generateBulletFlows({
      settlementDate,
      firstCouponDate: builderFirstDate,
      maturityDate: builderMaturity,
      annualCouponPct: coupon,
      frequency: Number(builderFrequency) as 1 | 2 | 4 | 12,
    });
    if (!generated.length) {
      setFlowMessage('Revisá las fechas: el primer pago debe ser posterior a la liquidación y el vencimiento no puede ser anterior al primer pago.');
      return;
    }
    setFlows(generated.map((flow) => ({ ...flow, coupon: flow.coupon.toFixed(6), amortization: flow.amortization.toFixed(6) })));
    setAnnualCoupon(coupon.toString());
    setResidualPrincipal('100');
    setFlowMessage(`Se generaron ${generated.length} pagos bullet sobre 100 VN. Revisá especialmente períodos irregulares y el flujo de amortización final.`);
  };

  const result = analysis.result;
  const validInputsPresent = Boolean(priceInput.trim() || flows.length);
  const sensitivity = result ? [200, 100, 50, 25, -25, -50, -100, -200].map((bps) => {
    const shockedYield = result.yield + bps / 10_000;
    const shockedPrice = priceAtYield(flowValues, settlementDate, dayCount, shockedYield);
    return { bps, shockedYield, shockedPrice, changePct: shockedPrice === null ? null : (shockedPrice / result.dirtyPrice - 1) * 100 };
  }) : [];

  const exportFlows = () => {
    if (!result) return;
    const rows = result.valuedFlows.map((flow) => ({
      ticker: ticker.toUpperCase(), fecha: flow.date, dias: flow.days,
      cupon: flow.coupon, amortizacion: flow.amortization, flujo_total: flow.total,
      factor_tiempo: flow.yearFraction, valor_presente: flow.presentValue, ponderacion: flow.pvWeight,
    }));
    csvDownload(`${ticker.toUpperCase()}-flujos-y-valoracion.csv`, rows);
  };

  return <>
    <div className="section-heading">
      <div><div className="eyebrow">RENTA FIJA · VALUACIÓN Y RIESGO</div><h2>Análisis de bonos</h2><p>Calculá rendimiento, duration, paridad y sensibilidad a partir de cotizaciones y flujos de fondos verificables.</p></div>
      <button className="secondary-button" onClick={onRefresh}><RefreshCw size={15} /> Actualizar cotizaciones</button>
    </div>

    <section className="panel-card bond-quote-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">PRECIO DE MERCADO · DATA912</span><h3>Instrumento y cotización</h3></div><span className="data-count">{quotes.length} especies en el panel</span></div>
      <div className="bond-form-grid">
        <label><span>TICKER</span><input list="bond-ticker-list" value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())} placeholder="AL30" maxLength={24} /><datalist id="bond-ticker-list">{quotes.map((row, i) => <option key={`${String(row.symbol)}-${i}`} value={String(row.symbol ?? '')} />)}</datalist></label>
        <label><span>TIPO DE RENDIMIENTO</span><select value={bondType} onChange={(e) => setBondType(e.target.value)}><option>Nominal fijo</option><option>CER · rendimiento real</option><option>Dollar-linked · FX constante</option><option>Tasa variable · flujos proyectados</option></select></label>
        <label><span>MONEDA / UNIDAD DE FLUJOS</span><select value={currency} onChange={(e) => setCurrency(e.target.value)}><option value="ARS">ARS</option><option value="USD">USD</option><option value="CER">Unidad CER</option><option value="Otra">Otra unidad</option></select></label>
      </div>
      {tickerQuote ? <div className="bond-live-quote">
        <div><span>ÚLTIMO DATA912</span><strong>{fmt(Number(tickerQuote.c), 4)}</strong><small className={Number(tickerQuote.pct_change) > 0 ? 'up' : Number(tickerQuote.pct_change) < 0 ? 'down' : ''}>{tickerQuote.pct_change === undefined ? 'Variación —' : `${fmt(Number(tickerQuote.pct_change), 2)}%`}</small></div>
        <div><span>BID</span><strong>{fmt(Number(tickerQuote.px_bid), 4)}</strong></div>
        <div><span>ASK</span><strong>{fmt(Number(tickerQuote.px_ask), 4)}</strong></div>
        <div><span>VOLUMEN</span><strong>{fmt(Number(tickerQuote.v), 0)}</strong></div>
        <div className="bond-quote-actions"><button className="secondary-button small" onClick={() => useQuote('c')}>Usar último</button><button className="secondary-button small" onClick={() => useQuote('px_bid')}>Usar bid</button><button className="secondary-button small" onClick={() => useQuote('px_ask')}>Usar ask</button></div>
      </div> : <div className="bond-quote-missing"><Info size={15} /> No hay una cotización coincidente para este ticker en el panel de Data912. Podés ingresar el precio manualmente.</div>}
      <p className="bond-source-note"><AlertTriangle size={13} /> Data912 entrega precio, puntas y volumen, pero no publica en este endpoint el cronograma contractual de pagos ni la convención de liquidación. Al importar una cotización, verificá ticker, moneda, escala (por ejemplo, por 100 VN) y condición limpia/sucia antes de calcular.</p>
      {priceMessage && <div className="bond-inline-message">{priceMessage}</div>}
    </section>

    <div className="bond-workspace-grid">
      <section className="panel-card bond-input-panel">
        <div className="bond-panel-heading"><div><span className="eyebrow">PARÁMETROS DE VALUACIÓN</span><h3>Precio, liquidación y valor técnico</h3></div></div>
        <div className="bond-input-grid">
          <label><span>PRECIO INGRESADO · {currency} / 100 VN</span><input type="number" min="0" step="0.0001" value={priceInput} onChange={(e) => setPriceInput(e.target.value)} placeholder="Ej. 82,50" /></label>
          <label><span>BASE DEL PRECIO</span><select value={priceType} onChange={(e) => setPriceType(e.target.value as PriceType)}><option value="clean">Limpio (sin interés corrido)</option><option value="dirty">SUCIO (con interés corrido)</option></select></label>
          <label><span>FECHA DE LIQUIDACIÓN</span><input type="date" value={settlementDate} onChange={(e) => setSettlementDate(e.target.value)} /></label>
          <label><span>BASE DE DÍAS</span><select value={dayCount} onChange={(e) => setDayCount(e.target.value as DayCountConvention)}><option value="ACT/365">ACT/365</option><option value="ACT/360">ACT/360</option><option value="30/360">30/360 · Bond Basis</option></select></label>
          <label><span>INTERÉS CORRIDO · {currency} / 100 VN</span><input type="number" step="0.0001" value={accruedInterest} onChange={(e) => setAccruedInterest(e.target.value)} /></label>
          <label><span>VALOR RESIDUAL AJUSTADO · {currency} / 100 VN</span><input type="number" min="0" step="0.0001" value={residualPrincipal} onChange={(e) => setResidualPrincipal(e.target.value)} /></label>
          <label><span>CUPÓN ANUAL VIGENTE · {currency} / 100 VN</span><input type="number" min="0" step="0.0001" value={annualCoupon} onChange={(e) => setAnnualCoupon(e.target.value)} /></label>
        </div>
        <div className="bond-formula-hint"><strong>Convenciones utilizadas</strong><span>Precio sucio = precio limpio + interés corrido. Valor técnico = capital residual ajustado + interés corrido. Paridad = precio sucio / valor técnico × 100.</span></div>
      </section>

      <section className="panel-card bond-builder-panel">
        <div className="bond-panel-heading"><div><span className="eyebrow">GENERADOR DE FLUJOS</span><h3>Atajo para bono bullet</h3></div><CalendarDays size={18} /></div>
        <p className="bond-panel-copy">Genera cupones constantes y devolución del 100% del capital al vencimiento. Para bonos amortizables o con cronogramas irregulares, cargá o editá cada fila manualmente.</p>
        <div className="bond-builder-grid">
          <label><span>PRIMER CUPÓN FUTURO</span><input type="date" value={builderFirstDate} onChange={(e) => setBuilderFirstDate(e.target.value)} /></label>
          <label><span>VENCIMIENTO</span><input type="date" value={builderMaturity} onChange={(e) => setBuilderMaturity(e.target.value)} /></label>
          <label><span>CUPÓN ANUAL (%)</span><input type="number" min="0" step="0.0001" value={builderCoupon} onChange={(e) => setBuilderCoupon(e.target.value)} placeholder="Ej. 9" /></label>
          <label><span>PAGOS POR AÑO</span><select value={builderFrequency} onChange={(e) => setBuilderFrequency(e.target.value as typeof builderFrequency)}><option value="1">1 · Anual</option><option value="2">2 · Semestral</option><option value="4">4 · Trimestral</option><option value="12">12 · Mensual</option></select></label>
        </div>
        <button className="primary-button bond-generate-button" onClick={generateFlows}><TrendingUp size={15} /> Generar cronograma bullet</button>
        {flowMessage && <div className="bond-inline-message">{flowMessage}</div>}
      </section>
    </div>

    <section className="panel-card bond-flows-panel">
      <div className="bond-panel-heading"><div><span className="eyebrow">CRONOGRAMA CONTRACTUAL</span><h3>Flujos futuros · por cada 100 VN originales</h3><p>Ingresá importes en la misma moneda o unidad que el precio. La amortización debe registrarse en la fecha de pago correspondiente.</p></div><div className="bond-flow-actions"><button className="secondary-button small" onClick={addFlow}><Plus size={14} /> Agregar flujo</button><button className="secondary-button small" onClick={() => { setFlows([]); setFlowMessage('Se vació el cronograma.'); }} disabled={!flows.length}><Trash2 size={14} /> Limpiar</button></div></div>
      {flows.length ? <div className="table-scroll"><table className="data-table full-table bond-flow-table"><thead><tr><th>Fecha de pago</th><th>Cupón</th><th>Amortización</th><th>Total</th><th></th></tr></thead><tbody>{flows.map((flow) => <tr key={flow.id}><td><input className="bond-cell-input date" type="date" value={flow.date} onChange={(e) => updateFlow(flow.id, 'date', e.target.value)} /></td><td><input className="bond-cell-input" type="number" step="0.0001" value={flow.coupon} onChange={(e) => updateFlow(flow.id, 'coupon', e.target.value)} /></td><td><input className="bond-cell-input" type="number" step="0.0001" value={flow.amortization} onChange={(e) => updateFlow(flow.id, 'amortization', e.target.value)} /></td><td>{fmt(numberFrom(flow.coupon) + numberFrom(flow.amortization), 4)}</td><td><button className="bond-remove-flow" onClick={() => removeFlow(flow.id)} title="Eliminar flujo" aria-label="Eliminar flujo"><Trash2 size={15} /></button></td></tr>)}</tbody></table></div> : <div className="bond-empty-flows"><CalendarDays size={21} /><strong>El bono todavía no tiene flujos cargados</strong><span>Usá el generador bullet o agregá manualmente cada pago de cupón y amortización.</span></div>}
      <div className="bond-table-foot"><span>Se excluyen de la valuación los flujos con fecha igual o anterior a la liquidación.</span>{result && <button className="text-action" onClick={exportFlows}><Download size={14} /> Exportar flujos y valor presente</button>}</div>
    </section>

    {result ? <>
      <div className="bond-results-heading"><div><span className="eyebrow">RESULTADOS DE VALUACIÓN · {ticker.toUpperCase()}</span><h3>Indicadores de renta fija</h3><p>TIR calculada a partir del precio sucio y el cronograma ingresado. Tasa efectiva anual bajo la base de días seleccionada.</p></div><span className="bond-result-stamp">{currency} · {dayCount}</span></div>
      <div className="bond-metrics-grid">
        <BondMetric label="TIR EFECTIVA ANUAL" value={fmtPct(result.yield)} detail={bondType === 'CER · rendimiento real' ? 'Rendimiento real si los flujos están expresados en unidades CER' : bondType === 'Dollar-linked · FX constante' ? 'Rendimiento a tipo de cambio constante' : 'Rendimiento implícito de los flujos ingresados'} highlight />
        <BondMetric label="DURATION MACAULAY" value={`${fmt(result.macaulayDuration, 3)} años`} detail="Plazo promedio ponderado de los flujos" />
        <BondMetric label="DURATION MODIFICADA" value={`${fmt(result.modifiedDuration, 3)} años`} detail="Sensibilidad porcentual aproximada a la TIR" />
        <BondMetric label="PARIDAD" value={`${fmt(result.parity, 2)}%`} detail={result.parity < 100 ? 'Bajo la par' : result.parity > 100 ? 'Sobre la par' : 'A la par'} />
        <BondMetric label="VALOR TÉCNICO" value={fmt(result.technicalValue, 4)} detail="Residual ajustado + interés corrido" />
        <BondMetric label="PRECIO SUCIO" value={fmt(result.dirtyPrice, 4)} detail="Precio comparable con los flujos descontados" />
        <BondMetric label="CURRENT YIELD" value={result.currentYield === null ? '—' : `${fmt(result.currentYield, 2)}%`} detail="Cupón anual vigente / precio limpio" />
        <BondMetric label="CONVEXIDAD" value={fmt(result.convexity, 4)} detail="Curvatura de la relación precio–TIR" />
        <BondMetric label="DV01" value={fmt(result.dv01, 5)} detail={`Cambio aproximado de precio por 1 pb · ${currency}`} />
      </div>

      <div className="bond-results-grid">
        <section className="panel-card bond-sensitivity-panel">
          <div className="bond-panel-heading"><div><span className="eyebrow">RIESGO DE TASA</span><h3>Escenarios de variación de TIR</h3><p>Revaluación exacta de los flujos con la tasa modificada, no aproximación lineal.</p></div></div>
          <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Shock TIR</th><th>Nueva TIR</th><th>Precio teórico</th><th>Variación precio</th></tr></thead><tbody>{sensitivity.map((scenario) => <tr key={scenario.bps}><td className={scenario.bps > 0 ? 'down' : 'up'}>{scenario.bps > 0 ? '+' : '−'}{Math.abs(scenario.bps)} pb</td><td>{fmtPct(scenario.shockedYield)}</td><td>{fmt(scenario.shockedPrice, 4)}</td><td className={scenario.changePct !== null && scenario.changePct > 0 ? 'up' : scenario.changePct !== null && scenario.changePct < 0 ? 'down' : ''}>{scenario.changePct === null ? '—' : `${scenario.changePct > 0 ? '+' : ''}${fmt(scenario.changePct, 3)}%`}</td></tr>)}</tbody></table></div>
          <div className="bond-panel-footnote">El DV01 y la duration son indicadores locales alrededor de la TIR calculada. Los escenarios completos incorporan la no linealidad del precio para los flujos ingresados.</div>
        </section>
        <section className="panel-card bond-summary-panel">
          <div className="bond-panel-heading"><div><span className="eyebrow">PUENTE DE PRECIO</span><h3>Descomposición de la cotización</h3></div></div>
          <div className="bond-bridge-row"><span>Precio limpio</span><strong>{fmt(result.cleanPrice, 4)}</strong></div>
          <div className="bond-bridge-row"><span>Interés corrido</span><strong>+ {fmt(result.accruedInterest, 4)}</strong></div>
          <div className="bond-bridge-row total"><span>Precio sucio</span><strong>{fmt(result.dirtyPrice, 4)}</strong></div>
          <div className="bond-bridge-row"><span>Valor técnico</span><strong>{fmt(result.technicalValue, 4)}</strong></div>
          <div className="bond-bridge-row total"><span>Paridad</span><strong>{fmt(result.parity, 3)}%</strong></div>
          <div className="bond-bridge-row"><span>Residual de capital</span><strong>{fmt(numberFrom(residualPrincipal), 4)}</strong></div>
          <div className="bond-bridge-row"><span>Flujos incluidos</span><strong>{result.valuedFlows.length}</strong></div>
        </section>
      </div>

      <section className="panel-card bond-pv-panel">
        <div className="bond-panel-heading"><div><span className="eyebrow">DESCUENTO DE FLUJOS</span><h3>Valor presente y ponderaciones</h3><p>Participación de cada pago en el valor presente total, a la TIR calculada.</p></div></div>
        <div className="table-scroll"><table className="data-table full-table"><thead><tr><th>Fecha</th><th>Días</th><th>Factor tiempo</th><th>Cupón</th><th>Amortización</th><th>Flujo total</th><th>Valor presente</th><th>Peso</th></tr></thead><tbody>{result.valuedFlows.map((flow) => <tr key={flow.id}><td>{new Intl.DateTimeFormat('es-AR').format(new Date(`${flow.date}T12:00:00`))}</td><td>{flow.days}</td><td>{fmt(flow.yearFraction, 4)}</td><td>{fmt(flow.coupon, 4)}</td><td>{fmt(flow.amortization, 4)}</td><td>{fmt(flow.total, 4)}</td><td>{fmt(flow.presentValue, 4)}</td><td>{fmtPct(flow.pvWeight)}</td></tr>)}</tbody></table></div>
      </section>
    </> : <section className="panel-card bond-no-result">
      {validInputsPresent && analysis.error ? <><AlertTriangle size={20} /><strong>No se pueden calcular todavía los indicadores</strong><span>{analysis.error}</span></> : <><TrendingUp size={22} /><strong>Completá precio y flujos para calcular el bono</strong><span>La TIR, duration, convexidad y DV01 se derivan de los pagos futuros. La paridad requiere además residual e interés corrido.</span></>}
    </section>}

    <div className="bond-method-note"><Info size={15} /><div><strong>Alcance y cautelas metodológicas</strong><p>El endpoint de bonos de Data912 aporta precios y puntas, pero no los términos de emisión ni los flujos contractuales. Por eso este módulo no inventa calendarios: los flujos se ingresan manualmente o se generan solo para el caso simplificado de un bono bullet con cupón constante. Para bonos CER, dollar-linked, amortizables, tasa variable o con períodos irregulares, cargá los pagos ya expresados en la unidad de valuación y verificá el ajuste del capital, el interés corrido y la base de días. La TIR es una tasa implícita bajo el supuesto de cobro íntegro de los flujos; no incorpora default, impuestos, comisiones, reinversión a otra tasa ni riesgo cambiario. El cupón corriente se calcula sobre precio limpio. No se calculan TIRs directamente desde un precio sin cronograma.</p></div>
    </div>
  </>;
}
