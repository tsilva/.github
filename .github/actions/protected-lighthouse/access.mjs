export const trustedSourceHeader = 'x-vercel-trusted-oidc-idp-token';

export function targetFor(repository, useVercelProductionAlias = false) {
  const caller = /^tsilva\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/.exec(repository);
  if (!caller) throw new Error('Invalid repository for protected Lighthouse.');
  const suffix = useVercelProductionAlias ? '-tsilvas-projects.vercel.app' : '.tsilva.eu';
  return new URL(`https://${caller[1]}${suffix}/`);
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

export function rejectionDetails(response, token, site, environment = process.env) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    claims = null;
  }
  const expectedJob = `tsilva/.github/.github/workflows/protected-lighthouse-ci.yml@${environment.AUDIT_WORKFLOW_SHA}`;
  const workflow = `${environment.GITHUB_REPOSITORY}/.github/workflows/lighthouse-ci.yml@refs/heads/main`;
  const [owner, name] = (environment.GITHUB_REPOSITORY ?? '').split('/');
  const subjects = [
    `repo:${environment.GITHUB_REPOSITORY}:ref:refs/heads/main`,
    `repo:${owner}@${environment.GITHUB_REPOSITORY_OWNER_ID}/${name}@${environment.GITHUB_REPOSITORY_ID}:ref:refs/heads/main`,
  ].flatMap(subject => [subject, `${subject}:job_workflow_ref:${expectedJob}`]);
  const candidate = response.headers.get('x-vercel-error') ?? '';
  return {
    status: response.status,
    vercelError: /^(?:TRUSTED_SOURCES_[A-Z0-9_]{1,60}|AUTHENTICATION_REQUIRED|DEPLOYMENT_NOT_FOUND|FORBIDDEN)$/.test(candidate)
      ? candidate : null,
    cloudflareChallenge: response.headers.get('cf-mitigated') === 'challenge',
    matchesExpected: {
      audience: claims?.aud === site.origin || (Array.isArray(claims?.aud) && claims.aud.includes(site.origin)),
      issuer: claims?.iss === 'https://token.actions.githubusercontent.com',
      repository: claims?.repository === environment.GITHUB_REPOSITORY,
      repositoryId: claims?.repository_id === environment.GITHUB_REPOSITORY_ID,
      branch: claims?.ref === 'refs/heads/main',
      workflow: claims?.workflow_ref === workflow,
      reusableWorkflow: claims?.job_workflow_ref === expectedJob,
      event: ['workflow_dispatch', 'workflow_run'].includes(claims?.event_name),
      subject: subjects.includes(claims?.sub),
    },
  };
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
