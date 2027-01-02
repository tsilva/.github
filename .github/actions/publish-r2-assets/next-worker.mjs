import {render} from "./publisher.mjs";

export async function renderWorker(project, pin, mode = "legacy") {
  return render(project, "next", pin, mode);
}
if (import.meta.main) process.stdout.write(await renderWorker(...process.argv.slice(2)));
