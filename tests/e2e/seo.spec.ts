import { test, expect } from '@playwright/test';

const origin = 'https://fundacioncamada.cl';
const title = 'V.A.C.A. — Resiliencia humanitaria sobre Stellar';
const description = 'Plataforma de logística humanitaria post-catástrofe: tokeniza necesidades, distribuye USDC con Claimable Balances y emite Proof of Aid verificable en Stellar Testnet. Simulación enfocada en las regiones de Chile.';

// Request-only checks: never initialize wallets, the map, or Testnet flows.
test('robots permits public rendering and advertises the canonical sitemap', async ({ request }) => {
  const response = await request.get('/robots.txt');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('text/plain');
  const body = await response.text();
  expect(body).toContain('User-Agent: *');
  expect(body).toContain('Allow: /');
  expect(body).toContain('Disallow: /api/');
  expect(body).not.toContain('/_next/');
  expect(body).toContain(`Sitemap: ${origin}/sitemap.xml`);
});

test('sitemap lists only the public canonical homepage without invented dates', async ({ request }) => {
  const response = await request.get('/sitemap.xml');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('xml');
  const body = await response.text();
  expect(body).toContain('http://www.sitemaps.org/schemas/sitemap/0.9');
  expect([...body.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([`${origin}/`]);
  expect(body).not.toContain('<lastmod>');
});

test('homepage preserves its identity and emits canonical and social metadata', async ({ request }) => {
  const response = await request.get('/');
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('<html lang="es" dir="ltr">');
  expect(html).toContain(`<title>${title}</title>`);
  expect(html).toContain(`<meta name="description" content="${description}"`);
  expect(html).toContain('<meta name="application-name" content="V.A.C.A."');
  // Next normalizes the root URL without its trailing slash; compare URL identity.
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/);
  expect(new URL(canonical?.[1] ?? '').href).toBe(`${origin}/`);
  expect(html).toContain(`<meta property="og:title" content="${title}"`);
  expect(html).toContain(`<meta property="og:description" content="${description}"`);
  const openGraphUrl = html.match(/<meta property="og:url" content="([^"]+)"/);
  expect(new URL(openGraphUrl?.[1] ?? '').href).toBe(`${origin}/`);
  expect(html).toContain('<meta property="og:type" content="website"');
  expect(html).toContain('<meta property="og:locale" content="es_CL"');
  expect(html).toContain('<meta name="twitter:card" content="summary"');
  expect(html).toContain(`<meta name="twitter:title" content="${title}"`);
  expect(html).toContain(`<meta name="twitter:description" content="${description}"`);
  expect(html).not.toMatch(/<meta[^>]+name="robots"[^>]+content="[^"]*noindex/);
  expect(html).not.toContain('name="google-site-verification"');
});
