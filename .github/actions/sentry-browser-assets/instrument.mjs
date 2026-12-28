import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import { gameError } from "./onlyfans.mjs";
import { analyticsBootstrap } from "./analytics.mjs";

const cli = fileURLToPath(new URL("./node_modules/.bin/sentry-cli", import.meta.url));

export async function resolveSources(root, sourceFiles) {
  const resolvedRoot = await realpath(root);
  if (!Array.isArray(sourceFiles) || !sourceFiles.length || sourceFiles.length > 32 ||
      new Set(sourceFiles).size !== sourceFiles.length) {
    throw new Error("Provide between one and 32 distinct browser JavaScript files");
  }
  return Promise.all(sourceFiles.map(async (relative) => {
    if (typeof relative !== "string" ||
        !/^(?:[\w-]+(?:\.[\w-]+)*\/)*[\w-]+(?:\.[\w-]+)*\.m?js$/.test(relative)) {
      throw new Error("Browser source paths must name JavaScript files relative to the application root");
    }
    const absolute = path.join(resolvedRoot, relative);
    if (await realpath(absolute) !== absolute) throw new Error("Browser sources must not use symlinks");
    return { absolute, relative, source: await readFile(absolute, "utf8") };
  }));
}

export function verifyProjectSettings(dsn, release, project) {
  if (typeof dsn !== "string" ||
      !/^https:\/\/[a-f0-9]+@o[0-9]+\.ingest(?:\.(?:us|de))?\.sentry\.io\/[0-9]+$/i.test(dsn) ||
      !/^[0-9a-f]{40}$/.test(release) || !/^[a-z0-9-]+$/.test(project)) {
    throw new Error("A public Sentry DSN, Git commit, and Sentry project are required");
  }
}

async function monitoringBootstrap(dsn, release, project) {
  const result = await build({
    stdin: {
      contents: `
        import { init } from "@sentry/browser";
        init({
          dsn: ${JSON.stringify(dsn)},
          release: ${JSON.stringify(release)},
          environment: "production",
          dataCollection: {
            userInfo: false, cookies: false, httpHeaders: false,
            httpBodies: [], urlQueryParams: false
          },
          ${project === "onlyfans" ? "beforeSend: " + gameError.toString() + ", autoSessionTracking: false," : ""}
          beforeBreadcrumb: () => null
        });
      `,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    },
    format: "iife",
    platform: "browser",
    bundle: true,
    minify: true,
    write: false,
    define: { "__SENTRY_DEBUG__": "false" },
  });
  return result.outputFiles[0].text;
}

export async function prepareBrowserAssets({
  root, sources, dsn, release, project, scratch, measurementId, productionHosts,
}) {
  verifyProjectSettings(dsn, release, project);
  const files = await resolveSources(root, sources);
  const sdk = await monitoringBootstrap(dsn, release, project);
  const header = sdk + analyticsBootstrap(measurementId, productionHosts);
  for (const [index, file] of files.entries()) {
    const target = path.join(scratch, file.relative);
    await mkdir(path.dirname(target), { recursive: true });
    const isStrictScript = /^\s*["']use strict["']/.test(file.source);
    const result = await transform(file.source, {
      sourcefile: file.relative,
      sourcemap: "external",
      banner: index === 0 ? (isStrictScript ? '"use strict";\n' : "") + header : undefined,
    });
    await writeFile(target, result.code);
    await writeFile(target + ".map", result.map);
  }
  return files;
}

function runSentryCli(args, environment) {
  execFileSync(cli, args, { env: environment, stdio: "inherit", timeout: 180_000 });
}

async function main() {
  const { APP_ROOT, PUBLIC_SENTRY_DSN, SENTRY_AUTH_TOKEN, GITHUB_SHA, VERCEL_PROJECT_NAME } = process.env;
  const sources = JSON.parse(process.env.SENTRY_BROWSER_SOURCES);
  verifyProjectSettings(PUBLIC_SENTRY_DSN, GITHUB_SHA, VERCEL_PROJECT_NAME);
  const handoff = process.env.SENTRY_BROWSER_HANDOFF === "true";
  if (!handoff && !SENTRY_AUTH_TOKEN) throw new Error("Missing GitHub Production SENTRY_AUTH_TOKEN");
  if (handoff && SENTRY_AUTH_TOKEN) throw new Error("Sentry handoff must run without a release credential");
  const scratch = handoff
    ? path.join(process.env.RUNNER_TEMP, "sentry-browser-assets")
    : await mkdtemp(path.join(tmpdir(), "sentry-browser-"));
  if (handoff) await mkdir(scratch, { mode: 0o700 });
  try {
    const files = await prepareBrowserAssets({
      root: APP_ROOT, sources, dsn: PUBLIC_SENTRY_DSN, release: GITHUB_SHA,
      project: VERCEL_PROJECT_NAME, scratch, measurementId: process.env.PUBLIC_GA_MEASUREMENT_ID,
      productionHosts: process.env.PUBLIC_GA_MEASUREMENT_ID ? JSON.parse(process.env.PRODUCTION_DOMAINS) : undefined,
    });
    const environment = {
      PATH: process.env.PATH,
      HOME: process.env.RUNNER_TEMP || scratch,
      SENTRY_AUTH_TOKEN,
      SENTRY_ORG: "tsilva",
      SENTRY_PROJECT: VERCEL_PROJECT_NAME,
      SENTRY_URL: "https://sentry.io/",
    };
    runSentryCli(["sourcemaps", "inject", scratch], { PATH: environment.PATH, HOME: environment.HOME });
    if (!handoff) {
      runSentryCli(["releases", "new", GITHUB_SHA], environment);
      runSentryCli(["sourcemaps", "upload", "--strict", "--wait-for", "90", "--release", GITHUB_SHA, scratch], environment);
      runSentryCli(["releases", "finalize", GITHUB_SHA], environment);
    }
    for (const file of files) {
      await writeFile(file.absolute, await readFile(path.join(scratch, file.relative)));
    }
    console.log(handoff ? "Prepared browser assets for the encrypted Sentry handoff" : "Successfully uploaded source maps to Sentry");
  } finally {
    if (!handoff) await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
