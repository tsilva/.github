import assert from 'node:assert/strict';
import test from 'node:test';
import { identityToken, isProtectionResponse, rejectionDetails, requestHeaders, targetFor, trustedSourceHeader } from './access.mjs';

const origin = 'https://example-app.tsilva.eu';
const token = 'synthetic.audit.token';

test('authentication diagnostics contain only provider indicators and claim matches', () => {
  const repository = 'tsilva/example-app';
  const sha = 'a'.repeat(40);
  const claims = {
    aud: origin,
    iss: 'https://token.actions.githubusercontent.com',
    repository,
    repository_id: '42',
    ref: 'refs/heads/main',
    workflow_ref: `${repository}/.github/workflows/lighthouse-ci.yml@refs/heads/main`,
    job_workflow_ref: `tsilva/.github/.github/workflows/protected-lighthouse-ci.yml@${sha}`,
    event_name: 'workflow_dispatch',
    sub: 'repo:tsilva@7/example-app@42:ref:refs/heads/main',
    extra_claim: 'synthetic private diagnostic fixture',
  };
  const encoded = `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  const response = new Response('synthetic private response fixture', { status: 403, headers: {
    'cf-mitigated': 'challenge',
    'x-vercel-error': 'UNRECOGNIZED_FIXTURE',
  } });
  const details = rejectionDetails(response, encoded, new URL(origin), {
    GITHUB_REPOSITORY: repository,
    GITHUB_REPOSITORY_ID: '42',
    GITHUB_REPOSITORY_OWNER_ID: '7',
    AUDIT_WORKFLOW_SHA: sha,
  });
  assert.equal(details.status, 403);
  assert.equal(details.cloudflareChallenge, true);
  assert.equal(details.vercelError, null);
  assert.ok(Object.values(details.matchesExpected).every(value => value === true));
  assert.doesNotMatch(JSON.stringify(details), /synthetic private|UNRECOGNIZED_FIXTURE|example-app/);
});

test('only an owned repository slug can derive its protected site origin', () => {
  assert.equal(targetFor('tsilva/example-app').origin, origin);
  assert.equal(targetFor('tsilva/example-app', true).origin, 'https://example-app-tsilvas-projects.vercel.app');
  assert.throws(() => targetFor('unrelated/example-app'));
  assert.throws(() => targetFor('unrelated/example-app', true));
  assert.throws(() => targetFor('tsilva/example-app.example.org'));
});

test('using the Vercel alias confines the identity header to that alias', () => {
  const alias = targetFor('tsilva/example-app', true).origin;
  const headers = { accept: 'text/html' };
  assert.deepEqual(requestHeaders(`${alias}/`, alias, headers, token), { ...headers, [trustedSourceHeader]: token });
  assert.deepEqual(requestHeaders(`${origin}/`, alias, headers, token), headers);
});

test('the anonymous probe recognizes the Vercel SSO redirect and rejects public pages', () => {
  assert.equal(isProtectionResponse(Response.redirect('https://vercel.com/sso-api?url=fixture'), origin), true);
  assert.equal(isProtectionResponse(Response.redirect('https://vercel.com/login'), origin), true);
  assert.equal(isProtectionResponse(new Response(null, { status: 401 }), origin), true);
  assert.equal(isProtectionResponse(new Response(null, { status: 200 }), origin), false);
  assert.equal(isProtectionResponse(Response.redirect(`${origin}/other`), origin), false);
});

test('the token stays on the exact HTTPS origin across requests and redirects', () => {
  const headers = { accept: 'text/html', 'X-Vercel-Trusted-Oidc-Idp-Token': 'stale' };
  const authorized = { accept: 'text/html', [trustedSourceHeader]: token };
  assert.deepEqual(requestHeaders(`${origin}/`, origin, headers, token), authorized);
  assert.deepEqual(requestHeaders(`${origin}/assets/main.js`, origin, headers, token), authorized);
  for (const target of [
    'https://vercel.com/login',
    'https://example-app.tsilva.eu.example.org/',
    'https://other-app.tsilva.eu/',
    'http://example-app.tsilva.eu/',
    'https://example-app.tsilva.eu:444/',
  ]) {
    assert.deepEqual(requestHeaders(target, origin, headers, token), { accept: 'text/html' });
  }
});

test('GitHub issues an identity for the exact Production origin and the issuer cannot redirect', async (t) => {
  const key = 'ACTIONS_ID_TOKEN_REQUEST_URL';
  const credential = 'ACTIONS_ID_TOKEN_REQUEST_TOKEN';
  const previous = [process.env[key], process.env[credential]];
  t.after(() => {
    for (const [name, value] of [[key, previous[0]], [credential, previous[1]]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  delete process.env[key];
  await assert.rejects(identityToken(origin), /OIDC credentials are unavailable/);
  process.env[key] = 'https://issuer.example.test/request?api-version=2.0';
  process.env[credential] = 'fixture';
  const issue = t.mock.fn(async (url, options) => {
    assert.equal(url.origin, 'https://issuer.example.test');
    assert.equal(url.searchParams.get('api-version'), '2.0');
    assert.equal(url.searchParams.get('audience'), origin);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'Bearer fixture');
    return Response.json({ value: token });
  });
  assert.equal(await identityToken(origin, issue), token);
  assert.equal(issue.mock.callCount(), 1);
});
