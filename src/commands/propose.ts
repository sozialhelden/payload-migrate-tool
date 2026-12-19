import type { Kind } from "../changes.js";
import { type AppConfig, isExternalTable } from "../config.js";
import { computeProposed } from "../diff.js";
import { filterSummaryByKind, filterSummaryByName } from "../filter.js";
import { scanMigrations } from "../migration-scan.js";
import { buildCurrentSnapshot, loadSchemaExports } from "../schema-source.js";
import { readLatestSnapshot } from "../snapshot.js";
import { analyzeDrift, renderDrift } from "../snapshot-drift.js";

export interface ProposeOptions {
	kind: Kind[];
	include: RegExp[];
	exclude: RegExp[];
}

export async function propose(
	cfg: AppConfig,
	opts: ProposeOptions,
): Promise<void> {
	const extracted = await loadSchemaExports(cfg);
	const current = buildCurrentSnapshot(extracted, cfg);
	const latest = readLatestSnapshot(cfg.migrationsDir);
	if (!latest) {
		console.log(
			"No snapshot .json found in migrations dir. Nothing to diff against.",
		);
		return;
	}

	// Surface a structural snapshot↔migration-chain desync FIRST and loudly — a desynced baseline
	// makes every other number below untrustworthy (tables show as "new" that migrations already make).
	const produced = scanMigrations(cfg.migrationsDir);
	const drift = analyzeDrift(
		latest.snapshot as never,
		latest.file,
		produced,
		current as never,
		(t) => isExternalTable(cfg, t),
	);
	for (const line of renderDrift(drift)) console.log(line);
	if (renderDrift(drift).length) console.log("");

	let changes = computeProposed(latest.snapshot as never, current as never);
	changes = filterSummaryByKind(changes, opts.kind);
	changes = filterSummaryByName(changes, opts.include, opts.exclude);
	changes = changes.filter(
		(c) => c.kind !== "table" || !isExternalTable(cfg, c.name),
	);

	const news = changes.filter((c) => c.status === "new");
	const removed = changes.filter((c) => c.status === "removed");
	const newTables = news.filter((c) => c.kind === "table");
	const newEnums = news.filter((c) => c.kind === "enum");

	console.log(`snapshot: ${latest.file}`);
	console.log(
		`proposed changes: ${news.length} new (${newTables.length} tables, ${newEnums.length} enums), ${removed.length} removed\n`,
	);

	if (newTables.length) {
		console.log("NEW TABLES (generate with: --table <pattern>)");
		for (const c of newTables) console.log(`  + ${c.name}  [${c.key}]`);
		console.log();
	}
	if (newEnums.length) {
		console.log("NEW ENUMS");
		for (const c of newEnums.slice(0, 40)) console.log(`  + ${c.name}`);
		if (newEnums.length > 40)
			console.log(`  … and ${newEnums.length - 40} more`);
		console.log();
	}
	if (removed.length) {
		console.log("REMOVED (in snapshot, not in current schema)");
		for (const c of removed.slice(0, 20))
			console.log(`  - ${c.name}  [${c.kind}]`);
		console.log();
	}

	// Staleness banner: a large diff (esp. localization _locales tables) usually means the
	// snapshot is behind, not that all of these need a migration. Suggest refresh-snapshot.
	const looksLocalized =
		newEnums.some((c) => c.name === "_locales") ||
		newTables.some((c) => c.name.endsWith("_locales"));
	if (newTables.length + newEnums.length > 15 || looksLocalized) {
		console.log(
			"⚠  Large diff detected — the snapshot likely predates config changes (e.g. localization).",
		);
		console.log(
			"   Run `refresh-snapshot --probe-db` to align the snapshot for tables the DB already has,",
		);
		console.log("   leaving only genuinely-missing tables to migrate.");
	}
	if (news.length === 0)
		console.log("Schema is in sync with the snapshot — nothing to migrate.");
}
