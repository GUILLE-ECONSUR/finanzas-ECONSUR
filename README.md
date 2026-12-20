# FINANZAS AR · EconSur

Tablero web de investigación del mercado financiero argentino, preparado para GitHub y despliegue en Vercel. La aplicación utiliza Next.js, TypeScript y Recharts, y consulta la API pública de Data912 a través de un proxy del lado del servidor. El proxy se implementa en `app/api/data/route.ts` (ruta fija, sin carpetas con corchetes).

## Qué incluye

- **Resumen:** indicadores MEP y CCL, cantidad de acciones en alza y baja, panel de bonos, principales variaciones y brecha relativa entre las referencias mark MEP y CCL.
- **Explorador de mercados:** diez paneles de datos: MEP, CCL, acciones argentinas, opciones argentinas, CEDEARs, letras del Tesoro, obligaciones negociables, bonos soberanos, ADRs y acciones de Estados Unidos. Permite buscar, ordenar y exportar a CSV.
- **Series históricas:** consulta OHLCV de acciones argentinas, CEDEARs y bonos por ticker. Gráficos de precio de cierre, base 100 y retorno diario. Calcula retorno acumulado, volatilidad anualizada, máximo drawdown, extremos y cantidad de observaciones.
- **Comparador:** superpone hasta cinco series históricas de la misma categoría, con base 100 individual para comparar trayectorias relativas.
- **Riesgo EOD:** métricas de volatilidad implícita e histórica, percentiles, ratios IV/HV y cadena de opciones cuando el proveedor dispone de datos para el ticker.
- **Actualización configurable:** consultas automáticas en el navegador cada 1, 5 o 15 minutos, además de actualización manual. No modifica ni invalida la caché del proveedor.
- **Exportación:** descarga en CSV de paneles, históricos y comparación.

## Fuente y limitaciones importantes

La fuente de datos es Data912: https://data912.com/ y https://data912.apidocs.ar/. El esquema OpenAPI compartido para el desarrollo se conserva en `docs/data912-openapi.json`.

**Data912 declara expresamente que la API tiene fines educativos, que sus datos no son estrictamente en tiempo real y que puede aplicar una caché de Cloudflare cercana a dos horas.** Por eso, aunque el tablero vuelva a consultar el endpoint cada cinco minutos por defecto, el dato recibido puede ser anterior. La marca de tiempo de la interfaz indica cuándo respondió el proxy, no el momento exacto de formación del precio ni la hora de la última operación.

Los valores deben tratarse como referencias para investigación y exploración. No son precios garantizados de ejecución, asesoramiento ni recomendaciones de inversión. El proveedor puede cambiar endpoints, disponibilidad, cobertura y estructura de respuesta.

## Metodología de los indicadores propios

- **Retorno acumulado:** último cierre dividido por el primer cierre de la muestra, menos uno.
- **Volatilidad anualizada:** desvío estándar muestral de los retornos aritméticos diarios multiplicado por la raíz cuadrada de 252 ruedas. No se anualiza una frecuencia distinta de la diaria.
- **Máximo drawdown:** mayor caída porcentual entre un máximo acumulado previo y un cierre posterior dentro de la muestra consultada.
- **Base 100:** cada serie se divide por su primer cierre disponible y se multiplica por 100. Sirve para comparar trayectorias relativas, no niveles monetarios ni rendimientos en una moneda común.
- **Brecha MEP/CCL:** diferencia relativa entre los valores mark disponibles en los endpoints MEP y CCL. Puede estar basada en instrumentos, paneles, puntas y momentos de captura diferentes.
- **Retorno diario en históricos:** se calcula a partir de cierres consecutivos. El campo `dr` del proveedor también se muestra en la tabla como variación diaria cuando está informado.

### Advertencias de interpretación

Las series históricas no se ajustan automáticamente por dividendos, splits, cupones, amortizaciones, inflación, tipo de cambio ni cambios en el ratio de conversión de CEDEARs. Los bonos no tienen cálculo de TIR: para hacerlo correctamente hacen falta los flujos contractuales completos, fechas, convenciones, precio limpio/sucio y criterios de liquidación. La volatilidad y el drawdown dependen del período efectivamente devuelto; no deben compararse sin controlar la ventana muestral y la frecuencia.

Los valores `iv`, `hv`, `fair_iv` y sus percentiles se interpretan según la documentación del proveedor. La cadena de opciones se presenta como dato EOD y no como cotización operable en tiempo real.

## Ejecutar en local

Requisitos: Node.js 20 o superior y npm.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Abrir http://localhost:3000.

Para verificar tipos y compilar:

```bash
npm run typecheck
npm run build
```

## Variables de entorno

| Variable | Uso | Valor sugerido |
|---|---|---|
| `DATA912_BASE_URL` | URL base usada por el proxy backend | `https://data912.com` |
| `NEXT_PUBLIC_REFRESH_MS` | Frecuencia de consulta de la interfaz, en ms | `300000` |

No se necesita exponer claves privadas al navegador. La API documentada es pública. Si el proveedor incorpora autenticación en el futuro, agregarla exclusivamente en el route handler del servidor, nunca mediante variables `NEXT_PUBLIC_`.

## Deploy en Vercel y publicación en GitHub

1. Crear un repositorio vacío en GitHub, por ejemplo `finanzas-ar`.
2. Desde esta carpeta, ejecutar:

   ```bash
   git init
   git add .
   git commit -m "Initial FINANZAS AR dashboard"
   git branch -M main
   git remote add origin https://github.com/USUARIO/finanzas-ar.git
   git push -u origin main
   ```

3. En Vercel, elegir **Add New → Project**, importar el repositorio y mantener el preset **Next.js**. Al importar este ZIP a un repositorio, subir el contenido de esta carpeta directamente a la raíz del repositorio (deben quedar `app/` y `package.json` al mismo nivel). En **Settings → General → Root Directory**, dejar `.`. Si el repositorio conserva una carpeta contenedora llamada `finanzas-ar/`, configurar Root Directory como `finanzas-ar` en lugar de `.`.
4. En **Settings → Environment Variables**, cargar `DATA912_BASE_URL=https://data912.com` y, opcionalmente, `NEXT_PUBLIC_REFRESH_MS=300000`.
5. Ejecutar el primer deployment. Los siguientes `git push` a la rama configurada disparan despliegues automáticos.

También se incluye `vercel.json` y un workflow de GitHub Actions para validar tipos y build en cada push y pull request.

## Proxy y seguridad

El navegador no consulta directamente un host arbitrario. Todas las llamadas pasan por la ruta fija `/api/data?path=...`, que recibe el endpoint de Data912 como parámetro, mantiene una lista explícita de endpoints permitidos, valida el patrón de los tickers, exige HTTPS, aplica un timeout y normaliza los errores del proveedor. Esta ruta fija evita nombres de carpetas dinámicas con corchetes y facilita la carga desde GitHub web. No existe un proxy abierto para URLs de terceros.

## Agregar o modificar paneles

Editar `lib/catalog.ts` para incorporar el endpoint, el grupo, el campo ticker y las columnas. Verificar primero el esquema vigente en `docs/data912-openapi.json` o la documentación oficial. Para endpoints con autenticación, campos o parámetros nuevos, actualizar también `app/api/data/route.ts` y no inferir estructuras que no estén documentadas.

## Licencia

Código propio del tablero: MIT. El archivo `docs/data912-openapi.json` reproduce el esquema de la API aportado para integrar el servicio y no queda cubierto por la licencia del código propio. Los datos y servicios pertenecen a Data912 y quedan sujetos a sus condiciones de uso y documentación.
