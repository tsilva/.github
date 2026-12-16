// A successful redirect inside the Cloudflare challenge iframe is independent
// of the top-level page. Every loaded application response must be successful.
export function verifyViteAudit(report) {
  const gallery=report.requestedUrl==="https://demolab.tsilva.eu/";
  const origin=gallery?"https://demolab.tsilva.eu":"https://yomiru.tsilva.eu";
  const cdn=gallery?"https://assets-demolab.tsilva.eu":"https://assets-yomiru.tsilva.eu";
  const resources = report.audits["network-requests"].details.items.filter(r =>
    [cdn,origin].includes(new URL(r.url).origin) &&
    !(new URL(r.url).origin === origin &&
      new URL(r.url).pathname.startsWith("/cdn-cgi/challenge-platform/") &&
      new URL(r.url).pathname.endsWith(".js")) &&
    /\.(js|css)$/.test(new URL(r.url).pathname));
  if (gallery && resources.some(r=>new URL(r.url).origin!==cdn)) throw Error("Unexpected gallery origin");
  if (!/^gha-\d+-\d+$/.test(report.releaseId) ||
      ![".js",".css"].every(ext => resources.some(r => new URL(r.url).pathname.endsWith(ext))) ||
      resources.some(r => r.statusCode !== 200)) throw Error("Invalid Vite release or asset");
}
