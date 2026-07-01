#!/usr/bin/env node
// Boot the TypeScript CLI under tsx.
//
// The tool dynamically imports the consuming app's generated schema — a `.ts` module
// (e.g. `src/payload-generated-schema.ts`) — at runtime, so its compiled entry cannot run
// under plain `node`. Registering tsx here makes the whole process (including that import)
// resolve TypeScript, so this `bin` is runnable directly / via `pnpm exec`.
import { tsImport } from "tsx/esm/api";

await tsImport("./src/cli.ts", import.meta.url);
