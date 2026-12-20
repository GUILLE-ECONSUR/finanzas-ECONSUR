export type MarketPanel = {
  id: string;
  label: string;
  group: 'Dólares' | 'Argentina' | 'Exterior';
  endpoint: string;
  description: string;
  tickerField: string;
  fields: { key: string; label: string; format?: 'price' | 'number' | 'percent' | 'date' }[];
};

const quoteFields = [
  { key: 'symbol', label: 'Especie' },
  { key: 'c', label: 'Último', format: 'price' as const },
  { key: 'pct_change', label: 'Variación', format: 'percent' as const },
  { key: 'px_bid', label: 'Bid', format: 'price' as const },
  { key: 'px_ask', label: 'Ask', format: 'price' as const },
  { key: 'v', label: 'Volumen', format: 'number' as const },
  { key: 'q_op', label: 'Operaciones', format: 'number' as const },
];

export const marketPanels: MarketPanel[] = [
  { id: 'mep', label: 'Dólar MEP', group: 'Dólares', endpoint: '/live/mep', description: 'Puntas, mark y volúmenes del mercado MEP.', tickerField: 'ticker', fields: [
    { key: 'ticker', label: 'Especie' }, { key: 'bid', label: 'Bid', format: 'price' }, { key: 'ask', label: 'Ask', format: 'price' },
    { key: 'close', label: 'Cierre', format: 'price' }, { key: 'mark', label: 'Mark', format: 'price' },
    { key: 'v_ars', label: 'Volumen ARS', format: 'number' }, { key: 'v_usd', label: 'Volumen USD', format: 'number' }, { key: 'panel', label: 'Panel' },
  ] },
  { id: 'ccl', label: 'Dólar CCL', group: 'Dólares', endpoint: '/live/ccl', description: 'Contado con liquidación calculado mediante pares de activos.', tickerField: 'ticker_ar', fields: [
    { key: 'ticker_ar', label: 'Especie AR' }, { key: 'ticker_usa', label: 'Especie USA' },
    { key: 'CCL_bid', label: 'Bid CCL', format: 'price' }, { key: 'CCL_ask', label: 'Ask CCL', format: 'price' },
    { key: 'CCL_close', label: 'Cierre CCL', format: 'price' }, { key: 'CCL_mark', label: 'Mark CCL', format: 'price' },
    { key: 'ars_volume', label: 'Volumen ARS', format: 'number' }, { key: 'volume_rank', label: 'Ranking', format: 'number' },
  ] },
  ...[
    ['arg_stocks', 'Acciones argentinas', 'Argentina', 'Renta variable local.'],
    ['arg_options', 'Opciones argentinas', 'Argentina', 'Contratos de opciones listados en el mercado local.'],
    ['arg_cedears', 'CEDEARs', 'Argentina', 'Certificados de depósito argentinos sobre activos del exterior.'],
    ['arg_notes', 'Letras del Tesoro', 'Argentina', 'Instrumentos de deuda de corto plazo del Tesoro.'],
    ['arg_corp', 'Obligaciones negociables', 'Argentina', 'Deuda corporativa negociable.'],
    ['arg_bonds', 'Bonos soberanos', 'Argentina', 'Títulos públicos argentinos.'],
    ['usa_adrs', 'ADRs argentinos', 'Exterior', 'Acciones argentinas negociadas en Estados Unidos.'],
    ['usa_stocks', 'Acciones USA', 'Exterior', 'Acciones listadas en mercados estadounidenses.'],
  ].map(([id, label, group, description]) => ({
    id, label, group: group as MarketPanel['group'], endpoint: `/live/${id}`, description, tickerField: 'symbol', fields: quoteFields,
  })),
];

export const historicalTypes = [
  { id: 'stocks', label: 'Acciones argentinas', endpoint: '/historical/stocks/' },
  { id: 'cedears', label: 'CEDEARs', endpoint: '/historical/cedears/' },
  { id: 'bonds', label: 'Bonos argentinos', endpoint: '/historical/bonds/' },
] as const;

export type HistoricalType = (typeof historicalTypes)[number]['id'];
export const riskEndpoints = {
  volatility: '/eod/volatilities/',
  options: '/eod/option_chain/',
} as const;
