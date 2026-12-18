import {withObserver} from "./observer.mjs";
import assert from "node:assert/strict";
import { readFile, appendFile, realpath } from "node:fs/promises";
import { projectFor } from "./projects.mjs";
import { finishPublication } from "./publish.mjs";

const {FILE, STORED, DIGEST, RUNNER_TEMP, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY} = process.env;
const project = projectFor(process.env);
assert.equal(await realpath(FILE), FILE);
assert(FILE.startsWith(RUNNER_TEMP + "/"));
assert.match(FILE.slice(RUNNER_TEMP.length), /^\/r2-release\.[a-zA-Z0-9]{8}\/publication\.json$/);
const stored = JSON.parse(STORED);
const result = await withObserver(project, async read =>
  finishPublication(await readFile(FILE), stored, DIGEST, project, read));
const json = JSON.stringify(result);
console.log(json);
await appendFile(GITHUB_OUTPUT, "receipt=" + json + "\n");
await appendFile(GITHUB_STEP_SUMMARY, "### Public verification\n\n    " + json + "\n");
