# FINANZAS AR · Metodología del módulo de bonos

## Alcance de la fuente

El endpoint `GET /live/arg_bonds` de Data912 entrega el símbolo, precio, volumen, cantidades y precios bid/ask y variación diaria. El endpoint `GET /historical/bonds/{ticker}` entrega barras OHLCV. La documentación no publica en esos recursos los prospectos, cronogramas contractuales, intereses corridos, valor residual ajustado ni convenciones específicas de cada emisión. En consecuencia, el módulo importa la cotización como dato de mercado, pero requiere que el usuario verifique y cargue los términos del bono.

## Unidad de cálculo

El módulo trabaja por cada 100 unidades de valor nominal original. Precio, cupones, amortizaciones, interés corrido y valor residual deben expresarse en la misma moneda o unidad. En bonos ajustables, el valor residual ingresado debe estar ya expresado en la unidad ajustada elegida. El ticker no determina automáticamente la moneda ni el ajuste.

## Precio limpio y precio sucio

- Precio limpio: precio de mercado sin interés corrido.
- Precio sucio: precio limpio más interés corrido.
- Si el usuario selecciona precio limpio, el módulo suma el interés corrido para descontar los flujos.
- Si selecciona precio sucio, utiliza el dato ingresado y resta el interés corrido únicamente para mostrar el precio limpio.

## Indicadores

Sea `CF_i` cada flujo futuro (cupón más amortización), `t_i` el plazo en años según la base seleccionada, `y` la TIR efectiva anual y `P_s` el precio sucio.

**TIR efectiva anual**: se resuelve numéricamente la ecuación:

`P_s = Σ CF_i / (1 + y) ^ t_i`

**Duration Macaulay**:

`DMac = Σ [t_i × VP(CF_i)] / P_s`

**Duration modificada**:

`DMod = DMac / (1 + y)`

**Convexidad** (convención de capitalización efectiva anual):

`Conv = Σ [t_i × (t_i + 1) × VP(CF_i)] / [P_s × (1 + y)^2]`

**DV01** (aproximación absoluta del cambio de precio ante un punto básico):

`DV01 = P_s × DMod × 0,0001`

**Valor técnico**:

`VT = valor residual ajustado + interés corrido`

**Paridad**:

`Paridad (%) = P_s / VT × 100`

**Current yield**:

`Current yield (%) = cupón anual vigente / precio limpio × 100`

Los escenarios de ±25, ±50, ±100 y ±200 puntos básicos se calculan revaluando los flujos a la nueva TIR. No son una mera aproximación lineal con duration.

## Convenciones de días

El usuario puede elegir ACT/365, ACT/360 o 30/360 Bond Basis. La convención efectiva debe coincidir con los términos de emisión. La implementación 30/360 incorpora los ajustes ordinarios de fin de mes de Bond Basis, pero no sustituye una convención contractual especial.

## Generador bullet

El generador automático es solo un atajo para un bono bullet simple: cupón constante por período y amortización completa de 100 al vencimiento. La primera fecha futura, el vencimiento, la tasa anual y la frecuencia los aporta el usuario. No calcula períodos partidos, calendario hábil, feriados, cortes ex-cupón, amortizaciones intermedias ni escalones de cupón. Para esos casos hay que editar o cargar todos los flujos contractuales.

## Interpretación

La TIR calculada es condicional a los flujos ingresados y al precio utilizado. No es una predicción ni incorpora probabilidad de incumplimiento, impuestos, comisiones, costos de transacción o iliquidez. Para instrumentos CER, la TIR será real únicamente si el capital y los flujos se expresan en unidades CER consistentes. Para instrumentos dollar-linked, será una tasa a tipo de cambio constante si se utilizan flujos en esa unidad. Para deuda de tasa variable, la TIR depende de las proyecciones de cupones futuras ingresadas.

## Fuentes metodológicas

- [Data912 · Bonos Argentinos](https://data912.apidocs.ar/operations/getLiveArgBonds)
- [Data912 · Histórico de Bonos AR](https://data912.apidocs.ar/operations/getHistoricalBonds)
- [BYMA Educa · Calculadora de bonos, conceptos y construcción de flujos](https://data-widgets.byma.com.ar/wp-content/uploads/2023/05/BYMA-Educa-Calculadora-de-Bonos-Taller-1-Presentacion.pdf)
- [IAMC / BYMA · Calculadora y convenciones de renta fija](https://www.iamc.com.ar/informecedear/)
