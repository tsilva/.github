// Keep the original, Vite-only entry point for pinned callers.
import assert from "node:assert/strict";
import { projectFor } from "../projects.mjs";
assert(projectFor(process.env).allowVite);
await import("../finish.mjs");
