import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'FINANZAS AR | EconSur',
  description: 'Tablero de investigación del mercado financiero argentino. Datos Data912, series históricas y herramientas de análisis.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es"><body>{children}</body></html>;
}
