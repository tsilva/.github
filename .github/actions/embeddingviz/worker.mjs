import {render} from "../publish-r2-assets/publisher.mjs";

export async function renderWorker(pin) {
  return render("embeddingviz", "special", pin);
}
if (import.meta.main) process.stdout.write(await renderWorker(process.argv[2]));
