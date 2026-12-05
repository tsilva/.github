export const trustedSourceHeader = 'x-vercel-trusted-oidc-idp-token';

export function targetFor(repository) {
  const caller = /^tsilva\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/.exec(repository);
  if (!caller) throw new Error('Invalid repository for protected Lighthouse.');
  return new URL(`https://${caller[1]}.tsilva.eu/`);
}

export function requestHeaders(url, loadOrigin, headers, token) {
  const sanitized = Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.toLowerCase() !== trustedSourceHeader),
  );
  if (new URL(url).origin === loadOrigin) sanitized[trustedSourceHeader] = token;
  return sanitized;
}

export function isProtectionResponse(response, url) {
  if ([401, 403].includes(response.status)) return true;
  const destination = new URL(response.headers.get('location') ?? '', url);
  return response.status >= 300 && response.status < 400 &&
    destination.origin === 'https://vercel.com' && ['/login', '/sso-api'].includes(destination.pathname);
}

export async function identityToken(origin, fetcher = fetch) {
  const issuanceUrl = URL.parse(process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? '');
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (issuanceUrl?.protocol !== 'https:' || !requestToken) {
    throw new Error('GitHub Actions OIDC credentials are unavailable.');
  }
  issuanceUrl.searchParams.set('audience', origin);
  const response = await fetcher(issuanceUrl, {
    headers: { authorization: `Bearer ${requestToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('GitHub Actions could not issue an audit identity.');
  const { value } = await response.json();
  if (typeof value !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) {
    throw new Error('GitHub Actions returned an invalid audit identity.');
  }
  return value;
}
