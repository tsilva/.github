// A successful redirect inside the Cloudflare challenge iframe is independent
// of the top-level page. Every loaded application response must be successful.
export function verifyViteAudit(report) {
  const resources = report.audits["network-requests"].details.items.filter(r =>
    ["https://assets-yomiru.tsilva.eu","https://yomiru.tsilva.eu"].includes(new URL(r.url).origin) &&
    !(new URL(r.url).origin === "https://yomiru.tsilva.eu" &&
      new URL(r.url).pathname.startsWith("/cdn-cgi/challenge-platform/") &&
      new URL(r.url).pathname.endsWith(".js")) &&
    /\.(js|css)$/.test(new URL(r.url).pathname));
  if (!/^gha-\d+-\d+$/.test(report.releaseId) ||
      ![".js",".css"].every(ext => resources.some(r => new URL(r.url).pathname.endsWith(ext))) ||
      resources.some(r => r.statusCode !== 200)) throw Error("Invalid Vite release or asset");
}
