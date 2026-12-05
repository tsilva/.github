import { appendFile } from 'node:fs/promises';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import puppeteer from 'puppeteer-core';
import { identityToken, isProtectionResponse, rejectionDetails, requestHeaders, targetFor, trustedSourceHeader } from './access.mjs';

const repository = process.env.GITHUB_REPOSITORY;
const audience = targetFor(repository);
const site = targetFor(repository, process.env.USE_VERCEL_PRODUCTION_ALIAS === 'true');
const config = {
  ...desktopConfig,
  settings: {
    ...desktopConfig.settings,
    blockedUrlPatterns: [
      'https://www.googletagmanager.com/gtag/js*',
      'https://www.googletagmanager.com/gtm.js*',
      'https://*.google-analytics.com/*',
      'https://analytics.google.com/g/collect*',
      'https://stats.g.doubleclick.net/g/collect*',
    ],
  },
};

async function verifyProtection(url, token) {
  const check = async (headers) => {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    await response.body?.cancel();
    return response;
  };
  const anonymous = await check({});
  if (!isProtectionResponse(anonymous, url)) {
    throw new Error('The anonymous request did not encounter the expected protection response.');
  }
  const authenticated = await check({ [trustedSourceHeader]: token });
  if (!authenticated.ok) {
    console.error(`Protected Lighthouse authentication diagnostics ${JSON.stringify(rejectionDetails(authenticated, token, audience))}`);
    throw new Error(`Vercel Trusted Sources did not grant access (HTTP ${authenticated.status}).`);
  }
}

async function sample(browser, token) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.isInterceptResolutionHandled()) return;
      const headers = requestHeaders(request.url(), site.origin, request.headers(), token);
      // Requests cancelled by the page while an interception is resolving are normal.
      void request.continue({ headers }).catch(() => {});
    });

    const { lhr } = await lighthouse(site.href, { logLevel: 'silent', output: 'json' }, config, page);
    if (lhr.runtimeError || new URL(lhr.finalDisplayedUrl).origin !== site.origin ||
        lhr.audits['http-status-code']?.score !== 1) {
      throw new Error('Lighthouse did not audit a successful page on the protected Production origin.');
    }
    const scores = Object.fromEntries(
      Object.entries(lhr.categories).filter(([, category]) => typeof category.score === 'number')
        .map(([name, category]) => [name, Math.round(category.score * 100)]),
    );
    if (typeof scores.performance !== 'number') throw new Error('Lighthouse omitted the performance score.');
    const timings = lhr.audits.metrics?.details?.items?.[0] ?? {};
    return { scores, timings };
  } finally {
    await context.close();
  }
}

async function run() {
  await verifyProtection(site, await identityToken(audience.origin));
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: true,
    args: ['--disable-dev-shm-usage'],
  });
  try {
    const results = [];
    for (let index = 0; index < 3; index++) {
      results.push(await sample(browser, await identityToken(audience.origin)));
    }
    const scores = Object.keys(results[0].scores).map((category) => {
      const values = results.map((result) => result.scores[category]);
      return `| ${category} | ${values.join(' | ')} |`;
    });
    const timings = process.env.SAMPLE_TIMINGS === 'true' ? [
      '',
      '| Timing (ms) | Run 1 | Run 2 | Run 3 |',
      '| --- | ---: | ---: | ---: |',
      ...['timeToFirstByte', 'firstContentfulPaint', 'largestContentfulPaint', 'totalBlockingTime', 'speedIndex']
        .map((metric) => `| ${metric} | ${results.map(({ timings }) => {
          const value = timings[metric];
          return Number.isFinite(value) ? Math.round(value) : 'Unavailable';
        }).join(' | ')} |`),
    ] : [];
    await appendFile(process.env.GITHUB_STEP_SUMMARY, [
      '## Protected Production Lighthouse',
      '',
      `The protected site at ${site.origin} passed three authenticated desktop audits.`,
      '',
      '| Category | Run 1 | Run 2 | Run 3 |',
      '| --- | ---: | ---: | ---: |',
      ...scores,
      ...timings,
      '',
    ].join('\n'));
    console.log('Verified three authenticated Lighthouse audits on the expected Production origin.');
  } finally {
    await browser.close();
  }
}

try {
  await run();
} catch (error) {
  // Lighthouse and the browser can include credential-bearing request details in errors.
  const expected = new Set([
    'GitHub Actions OIDC credentials are unavailable.',
    'GitHub Actions could not issue an audit identity.',
    'GitHub Actions returned an invalid audit identity.',
    'The anonymous request did not encounter the expected protection response.',
    'Lighthouse did not audit a successful page on the protected Production origin.',
    'Lighthouse omitted the performance score.',
  ]);
  const message = error?.message;
  if (expected.has(message) || /^Vercel Trusted Sources did not grant access \(HTTP \d{3}\)\.$/.test(message)) {
    console.error(message);
  } else {
    console.error('Protected Lighthouse failed while accessing the origin, starting Chrome, or auditing the page.');
  }
  process.exitCode = 1;
}
