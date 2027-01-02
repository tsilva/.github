import {render} from "./publisher.mjs";

export async function renderWorker() {
  return render("dontflinch", "direct");
}
if (import.meta.main) process.stdout.write(await renderWorker());
