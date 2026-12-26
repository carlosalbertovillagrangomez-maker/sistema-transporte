import { pathToFileURL } from 'node:url';

const appId = '1476496503937682';
const businessAccountId = '1323577319923956';

export async function checkWhatsAppMeta(env = process.env, request = fetch) {
  if (env.VERCEL_ENV !== 'production') return { status: 'skipped' };
  const { WHATSAPP_ACCESS_TOKEN: token, WHATSAPP_GRAPH_API_VERSION: version } = env;
  if (!token || !/^v\d+\.\d+$/.test(version || '') ||
      env.WHATSAPP_BUSINESS_ACCOUNT_ID !== businessAccountId) return { status: 'configuration_required' };
  try {
    const response = await request(`https://graph.facebook.com/${version}/${businessAccountId}/subscribed_apps?limit=100`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return { status: 'unavailable', http: response.status };
    const payload = await response.json();
    if (!Array.isArray(payload?.data)) return { status: 'unavailable' };
    const found = payload.data.some(row => String(row?.whatsapp_business_api_data?.id ?? row?.id) === appId);
    return { status: found ? 'subscribed' : payload.paging?.next ? 'inconclusive' : 'not_subscribed' };
  } catch {
    return { status: 'unavailable' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify({ whatsappMetaSubscription: await checkWhatsAppMeta() }));
}
