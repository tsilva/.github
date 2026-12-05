import assert from 'node:assert/strict';
import test from 'node:test';
import { isProtectionResponse, requestHeaders, targetFor, trustedSourceHeader } from './access.mjs';

const origin = 'https://example-app.tsilva.eu';
const token = 'synthetic.audit.token';

test('only an owned repository slug can derive its protected site origin', () => {
  assert.equal(targetFor('tsilva/example-app').origin, origin);
  assert.throws(() => targetFor('unrelated/example-app'));
  assert.throws(() => targetFor('tsilva/example-app.example.org'));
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
