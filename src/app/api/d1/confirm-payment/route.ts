import { confirmPayment } from '@/lib/d1/issuance-notification-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request): Promise<Response> {
  return confirmPayment(request, {
    D1_CUSTODY_SUPABASE_URL: process.env.D1_CUSTODY_SUPABASE_URL,
    D1_CUSTODY_ANON_KEY: process.env.D1_CUSTODY_ANON_KEY,
    D1_CUSTODY_NAMESPACE: process.env.D1_CUSTODY_NAMESPACE,
    D1_ISSUANCE_NOTIFICATION_TOKEN: process.env.D1_ISSUANCE_NOTIFICATION_TOKEN,
  }, (...args) => fetch(...args));
}
