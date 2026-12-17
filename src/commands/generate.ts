import type { Kind } from "../changes.js";
import type { AppConfig } from "../config.js";
import { prunedDiff, selectTableKeys } from "../diff.js";
import { registerInIndex, writeMigration } from "../emit.js";
import { filterSqlByKind } from "../filter.js";
import { buildCurrentSnapshot, loadSchemaExports } from "../schema-source.js";
import { readLatestSnapshot, writeSnapshot } from "../snapshot.js";

export interface GenerateOptions {
	name: string;
	table: string[];
	kind: Kind[];
	dryRun: boolean;
}

export async function generate(
	cfg: AppConfig,
	opts: GenerateOptions,
): Promise<void> {
	const extracted = await loadSchemaExports(cfg);
	const current = buildCurrentSnapshot(extracted, cfg);
	const latest = readLatestSnapshot(cfg.migrationsDir);
	if (!latest) throw new Error("No snapshot .json found in migrations dir.");

	const keys = selectTableKeys(
		current as never,
		opts.table,
		latest.snapshot as never,
	);
	if (keys.length === 0) {
		console.log("No snapshot table keys matched --table", opts.table);
		console.log(
			'Tip: --table takes a regex tested against snapshot keys, e.g. "bar_chart" or "pages_blocks_bar_chart".',
		);
		return;
	}
	console.log("matched snapshot table keys:");
	for (const k of keys) console.log(`  • ${k}`);

	const { up, down, nextSnapshot } = await prunedDiff(
		latest.snapshot as never,
		current as never,
		keys,
	);
	const upF = filterSqlByKind(up, opts.kind);
	const downF = filterSqlByKind(down, opts.kind);

	if (opts.kind.length) {
		console.log(
			`\n(--kind ${opts.kind.join(",")} kept ${upF.length}/${up.length} up statements — note: dropping kinds can break the migration)`,
		);
	}
	console.log(
		`\nup: ${upF.length} statement(s)  down: ${downF.length} statement(s)`,
	);

	if (opts.dryRun) {
		console.log("\n--- up ---\n" + upF.join("\n;\n"));
		console.log("\n--- down ---\n" + downF.join("\n;\n"));
		return;
	}

	const file = writeMigration({
		migrationsDir: cfg.migrationsDir,
		name: opts.name,
		up: upF,
		down: downF,
	});
	const base = file.replace(/\.ts$/, "");
	registerInIndex(cfg.migrationsDir, base);
	const snapFile = writeSnapshot(
		cfg.migrationsDir,
		`${opts.name}_snapshot`,
		nextSnapshot as never,
	);
	console.log(`\nwritten:`);
	console.log(`  migration: src/migrations/${file}`);
	console.log(`  registered: src/migrations/index.ts`);
	console.log(`  snapshot:   src/migrations/${snapFile}`);
	console.log(`\nNext: apply with  PAYLOAD_DB_PUSH=false pnpm payload migrate`);
}
