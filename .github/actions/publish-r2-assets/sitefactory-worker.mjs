import {render} from "./publisher.mjs";

export async function renderSiteFactory(pin) {
  return render("sitefactory", "special", pin);
}
if (import.meta.main) process.stdout.write(await renderSiteFactory(process.argv[2]));
