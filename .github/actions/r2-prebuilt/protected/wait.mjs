import assert from "node:assert/strict";
import { projectFor } from "../../publish-r2-assets/projects.mjs";
import { waitForReceipt } from "../../publish-r2-assets/publish.mjs";

const project = projectFor(process.env);
assert.equal(project.repository, "tsilva/reshoot");
assert.match(process.env.DIGEST, /^[a-f0-9]{64}$/);
await waitForReceipt(process.env.DIGEST, project);
