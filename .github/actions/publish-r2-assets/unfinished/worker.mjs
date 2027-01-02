import {render} from "../publisher.mjs";

export async function publisher(name, pin) {
  return render(name, "protected", pin);
}
if (import.meta.main) process.stdout.write(await publisher(...process.argv.slice(2)));
