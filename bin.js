#!/usr/bin/env node
// Register the TS loader for the application's generated Drizzle schema.
import { register } from "tsx/esm/api";

register();
await import("./dist/cli.js");
