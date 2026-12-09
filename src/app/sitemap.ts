import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-metadata';

export default function sitemap(): MetadataRoute.Sitemap {
  // Map/query states are not separate pages. No fabricated modification date.
  return [{ url: siteUrl }];
}
