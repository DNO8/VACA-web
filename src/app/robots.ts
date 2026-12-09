import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-metadata';

export default function robots(): MetadataRoute.Robots {
  return {
    // Crawl guidance only: API authorization remains independent of robots.txt.
    rules: { userAgent: '*', allow: '/', disallow: '/api/' },
    sitemap: new URL('sitemap.xml', siteUrl).href,
  };
}
