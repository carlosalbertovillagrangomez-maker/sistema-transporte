// Server only. Google validates the Vercel assertion against the configured IAM trust.
// No private key, refresh token, or subject token is persisted by this module.
export const FIREBASE_PROJECT = 'sistema-transporte-dec9d';
export const FIREBASE_PROJECT_NUMBER = '779301031888';
const id = value => typeof value === 'string' && /^[a-z][a-z0-9-]{2,62}$/.test(value);
const unavailable = () => Object.assign(new Error('Federación Firebase no disponible.'), {status:503});

export function federationConfig(env = process.env) {
  if (env.WHATSAPP_FIREBASE_AUTH_MODE !== 'wif') return null;
  const pool = env.GCP_WORKLOAD_IDENTITY_POOL_ID;
  const provider = env.GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID;
  const email = env.GCP_SERVICE_ACCOUNT_EMAIL;
  const valid = env.GCP_PROJECT_ID === FIREBASE_PROJECT &&
    env.GCP_PROJECT_NUMBER === FIREBASE_PROJECT_NUMBER && id(pool) && id(provider) &&
    typeof email === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]@sistema-transporte-dec9d\.iam\.gserviceaccount\.com$/.test(email);
  return {valid:Boolean(valid), pool, provider, email};
}

export async function federatedAccessToken(settings, dependencies = {}) {
  if (!settings?.valid) throw unavailable();
  try {
    // Imports and assertion retrieval happen inside the request, never at module load.
    const factory = dependencies.createClient || (await import('google-auth-library')).ExternalAccountClient.fromJSON;
    const subject = dependencies.getSubjectToken || (await import('@vercel/oidc')).getVercelOidcToken;
    const audience = `https://iam.googleapis.com/projects/${FIREBASE_PROJECT_NUMBER}/locations/global/workloadIdentityPools/${settings.pool}/providers/${settings.provider}`;
    const client = factory({
      type:'external_account',
      audience:`//iam.googleapis.com/projects/${FIREBASE_PROJECT_NUMBER}/locations/global/workloadIdentityPools/${settings.pool}/providers/${settings.provider}`,
      subject_token_type:'urn:ietf:params:oauth:token-type:jwt',
      token_url:'https://sts.googleapis.com/v1/token',
      service_account_impersonation_url:`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${settings.email}:generateAccessToken`,
      service_account_impersonation:{token_lifetime_seconds:900},
      scopes:['https://www.googleapis.com/auth/datastore','https://www.googleapis.com/auth/identitytoolkit'],
      subject_token_supplier:{getSubjectToken:() => subject({audience})},
    });
    if (!client) throw unavailable();
    const result = await client.getAccessToken();
    if (!result?.token || typeof result.token !== 'string') throw unavailable();
    return result.token;
  } catch {
    // Upstream errors can contain credentials or request details. Never return them.
    throw unavailable();
  }
}
