import type { Metadata } from 'next';

export const siteUrl = 'https://fundacioncamada.cl/';
const title = 'V.A.C.A. — Resiliencia humanitaria sobre Stellar';
const description =
  'Plataforma de logística humanitaria post-catástrofe: tokeniza necesidades, distribuye USDC con Claimable Balances y emite Proof of Aid verificable en Stellar Testnet. Simulación enfocada en las regiones de Chile.';

export const siteMetadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title,
  description,
  applicationName: 'V.A.C.A.',
  alternates: { canonical: siteUrl },
  openGraph: {
    type: 'website',
    locale: 'es_CL',
    url: siteUrl,
    siteName: 'V.A.C.A.',
    title,
    description,
  },
  twitter: { card: 'summary', title, description },
};
