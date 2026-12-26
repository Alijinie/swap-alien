import { createAuthClient } from '@alien-id/miniapps-auth-client';
import {
  getAdminAlienIds,
  getMiniappAddress,
  getSsoBaseUrl,
} from './config.js';

let cachedClient = null;
let cachedKey = '';

function getAudiences(env) {
  const audiences = [
    env?.ALIEN_MINIAPP_ADDRESS || '',
    env?.ALIEN_SSO_PROVIDER_ADDRESS || '',
  ]
    .map((value) => String(value).trim())
    .filter(Boolean);
  return [...new Set(audiences)];
}

function getAuthClient(env) {
  const audiences = getAudiences(env);
  if (audiences.length === 0) {
    const err = new Error('ALIEN_MINIAPP_ADDRESS is not configured');
    err.status = 500;
    throw err;
  }
  const issuer = getSsoBaseUrl(env);
  const key = `${issuer}|${audiences.join(',')}`;

  if (!cachedClient || cachedKey !== key) {
    cachedClient = createAuthClient({
      audience: audiences,
      issuer,
      jwksUrl: `${issuer}/oauth/jwks`,
    });
    cachedKey = key;
  }
  return cachedClient;
}

export async function verifyBearerRequest(request, env) {
  const header = request.headers.get('Authorization') ?? '';
  if (!header.startsWith('Bearer ')) {
    const err = new Error('Missing Authorization Bearer token');
    err.status = 401;
    throw err;
  }
  const token = header.slice(7).trim();
  if (!token) {
    const err = new Error('Empty Authorization Bearer token');
    err.status = 401;
    throw err;
  }

  try {
    const client = getAuthClient(env);
    const claims = await client.verifyToken(token);
    const subject = String(claims.sub ?? '').trim();
    if (!subject) {
      const err = new Error('Alien token is missing the subject claim');
      err.status = 401;
      throw err;
    }
    const miniAppAddress = getMiniappAddress(env);
    const rawAud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const providerAud = rawAud.includes(miniAppAddress)
      ? miniAppAddress
      : rawAud[0];
    return {
      subject,
      issuer: claims.iss,
      providerAud,
      isMiniApp: providerAud === miniAppAddress,
      claims,
    };
  } catch (cause) {
    if (cause?.status === 401) throw cause;
    const err = new Error('Invalid or expired Alien token');
    err.status = 401;
    err.cause = cause;
    throw err;
  }
}

export function isAdminIdentity(identity, env) {
  const admins = getAdminAlienIds(env);
  if (admins.length === 0) return false;
  return admins.includes(String(identity?.subject ?? '').trim().toLowerCase());
}
