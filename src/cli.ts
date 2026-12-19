#!/usr/bin/env node
import { parseArgs } from "node:util";
import type { Kind } from "./changes.js";
import { createSnapshot } from "./commands/create-snapshot.js";
import { doctor } from "./commands/doctor.js";
import { generate } from "./commands/generate.js";
import { propose } from "./commands/propose.js";
import { refreshSnapshot } from "./commands/refresh-snapshot.js";
import { resolveConfig } from "./config.js";
import { prunedDiff, selectTableKeys } from "./diff.js";
import { buildCurrentSnapshot, loadSchemaExports } from "./schema-source.js";
import { readLatestSnapshot } from "./snapshot.js";

const KINDS: Kind[] = [
	"table",
	"enum",
	"index",
	"constraint",
	"sequence",
	"schema",
	"view",
];

function usage(code = 1): never {
	console.log(`payload-migrate-tool — non-interactive, chunked Payload/Drizzle migration generator

Usage:
  payload-migrate-tool doctor [--journals-root <path>] [--skip-journals]
  payload-migrate-tool propose [--kind <k>...] [--include <re>] [--exclude <re>]
  payload-migrate-tool generate --name <n> --table <re>... [--kind <k>...] [--dry-run]
  payload-migrate-tool create-snapshot [--name <n>] [--in-place] [--dry-run]
  payload-migrate-tool refresh-snapshot [--probe-db]
  payload-migrate-tool diff-statements --table <re>...   (debug: dump raw up SQL)

Commands:
  doctor          health check: drift analysis + index integrity + snapshots + journal migration notes
  propose         summarize what could be migrated (no SQL, no TTY); surfaces snapshot desync loudly
  generate        write a self-contained migration for selected tables (pruned additive diff)
  create-snapshot rebuild the baseline snapshot from the live schema (fixes a stale snapshot)
  refresh-snapshot fold DB-already-has tables into the snapshot (clears push-created staleness)
  diff-statements  debug: print the raw up SQL for selected tables

Common flags:
  --migrations-dir <path>   default: ./src/migrations
  --schema-module <path>    default: ./src/payload-generated-schema
  --schema <name>           schema filter (e.g. wheelmap)
  --external <re>           table managed outside Payload; leave it out of drift checks and
                            propose (repeatable, adds to "payload-migrate-tool.externalTables"
                            in package.json)

Commands compute the diff non-interactively (no TTY). \`generate\` builds a PRUNED additive
diff (prev snapshot + only the selected tables) so drizzle-kit never prompts. Use \`refresh-snapshot --probe-db\`
to align the snapshot for tables the DB already has (clears stale-snapshot noise like localization).`);
	process.exit(code);
}

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		name: { type: "string" },
		table: { type: "string", multiple: true, default: [] },
		kind: { type: "string", multiple: true, default: [] },
		include: { type: "string", multiple: true, default: [] },
		exclude: { type: "string", multiple: true, default: [] },
		"dry-run": { type: "boolean", default: false },
		"in-place": { type: "boolean", default: false },
		"probe-db": { type: "boolean", default: false },
		"journals-root": { type: "string" },
		"skip-journals": { type: "boolean", default: false },
		"migrations-dir": { type: "string" },
		"schema-module": { type: "string" },
		schema: { type: "string" },
		external: { type: "string", multiple: true, default: [] },
		help: { type: "boolean", short: "h", default: false },
	},
});

const cmd = positionals[0];
if (values.help || cmd === "help") usage(0);
if (!cmd) usage();

const cfg = resolveConfig({
	migrationsDir: values["migrations-dir"],
	schemaModule: values["schema-module"],
	schemaName: values.schema,
	externalTables: (values.external as string[]).map((s) => new RegExp(s)),
});

const kinds = (values.kind as Kind[]).filter((k) => KINDS.includes(k));
const include = (values.include as string[]).map((s) => new RegExp(s));
const exclude = (values.exclude as string[]).map((s) => new RegExp(s));

try {
	switch (cmd) {
		case "doctor":
			await doctor(cfg, {
				journalsRoot: values["journals-root"],
				skipJournals: values["skip-journals"],
				journalCap: 12,
			});
			break;
		case "propose":
			await propose(cfg, { kind: kinds, include, exclude });
			break;
		case "generate":
			if (!values.name) {
				console.log("--name <n> is required for generate");
				process.exit(1);
			}
			await generate(cfg, {
				name: values.name,
				table: values.table as string[],
				kind: kinds,
				dryRun: values["dry-run"],
			});
			break;
		case "create-snapshot":
			await createSnapshot(cfg, {
				name: values.name ?? "baseline",
				inPlace: values["in-place"],
				dryRun: values["dry-run"],
			});
			break;
		case "refresh-snapshot":
			await refreshSnapshot(cfg, values["probe-db"]);
			break;
		case "diff-statements": {
			const extracted = await loadSchemaExports(cfg);
			const current = buildCurrentSnapshot(extracted, cfg);
			const latest = readLatestSnapshot(cfg.migrationsDir);
			if (!latest) throw new Error("No snapshot found");
			const keys = selectTableKeys(
				current as never,
				values.table as string[],
				latest.snapshot as never,
			);
			const { up } = await prunedDiff(
				latest.snapshot as never,
				current as never,
				keys,
			);
			console.log(up.join("\n;\n"));
			break;
		}
		default:
			usage();
	}
} catch (e) {
	console.error(`\n✗ ${(e as Error).message}`);
	process.exit(1);
}
