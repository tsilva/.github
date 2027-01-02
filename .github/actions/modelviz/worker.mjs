import {render} from "../publish-r2-assets/publisher.mjs";

export async function renderWorker(pin) {
  return render("modelviz", "special", pin);
}
// Retain the old helper for its two registered callers only.
export async function renderPublisher(pin, site, id, job, publicFiles) {
  const expected = new Map([["modelviz", ["1238743750","modelviz"]],
    ["embeddingviz", ["1228841811","embeddingviz-delivery"]]]).get(site);
  if (!expected || expected[0] !== id || expected[1] !== job ||
      JSON.stringify(publicFiles) !== JSON.stringify((await import("../" + site + "/package.mjs")).files)) {
    throw Error("Unregistered model publisher");
  }
  return render(site, "special", pin);
}
if (import.meta.main) process.stdout.write(await renderWorker(process.argv[2]));
