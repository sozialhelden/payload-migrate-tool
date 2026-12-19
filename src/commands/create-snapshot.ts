import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type AppConfig, isExternalTable } from "../config.js";
import { scanMigrations } from "../migration-scan.js";
import { buildCurrentSnapshot, loadSchemaExports } from "../schema-source.js";
import {
	type DrizzleSnapshot,
	readLatestSnapshot,
	writeSnapshot,
} from "../snapshot.js";
import { analyzeDrift, renderDrift } from "../snapshot-drift.js";

export interface CreateSnapshotOptions {
	/** Snapshot file base name (default: 'baseline'). Ignored when --in-place. */
	name: string;
	/** Overwrite the existing latest snapshot file in place (same filename) instead of adding a new one. */
	inPlace: boolean;
	/** Print what would be written without touching disk. */
	dryRun: boolean;
}

/**
 * Rebuild the baseline snapshot from the LIVE code schema and write it as the new latest snapshot.
 * This is the fix for a desynced snapshot (one that disagrees with the migration chain): it captures
 * the full current schema as a single consistent baseline so future `propose`/`generate` runs diff
 * against truth. It writes ONLY the snapshot — it does not create or run any migration.
 *
 * IMPORTANT: a baseline records state, it does not apply anything. Any table that is in the code but
 * not yet in a target DB still needs a real migration; folding it into the baseline HIDES it. This
 * command reports that set so you can decide. Safe to use when the DB was kept in sync via `db push`
 * (every env's DB already matches the code), which is the case that produced the desync.
 */
export async function createSnapshot(
	cfg: AppConfig,
	opts: CreateSnapshotOptions,
): Promise<void> {
	const extracted = await loadSchemaExports(cfg);
	const current = buildCurrentSnapshot(
		extracted,
		cfg,
	) as unknown as DrizzleSnapshot;
	const latest = readLatestSnapshot(cfg.migrationsDir);
	const produced = scanMigrations(cfg.migrationsDir);

	const codeTables = Object.keys(current.tables ?? {}).length;
	const codeEnums = Object.keys(current.enums ?? {}).length;
	const codeSchemas = Object.keys(current.schemas ?? {}).length;

	console.log(
		"create-snapshot — rebuild the baseline from the live code schema\n",
	);
	console.log(`  source schema module: ${cfg.schemaModule}`);
	console.log(
		`  live schema captured:  ${codeTables} tables, ${codeEnums} enums, ${codeSchemas} schema(s)`,
	);
	console.log(
		`  migration chain scanned: ${produced.files.length} files → ${produced.tables.size} tables, ${produced.enums.size} enums`,
	);

	if (latest) {
		const report = analyzeDrift(
			latest.snapshot,
			latest.file,
			produced,
			current,
			(t) => isExternalTable(cfg, t),
		);
		console.log(`  previous snapshot:     ${latest.file}\n`);
		const rendered = renderDrift(report);
		if (rendered.length) {
			console.log("  This rebuild RESOLVES the following desync:");
			for (const line of rendered) console.log(line);
			console.log("");
		} else {
			console.log(
				"  Previous snapshot is already consistent with the migration chain — rebuilding anyway.\n",
			);
		}

		// The footgun: code tables that no migration creates AND that aren't in the old snapshot
		// either. Folding them into the baseline hides them from future `generate`. List them.
		const snapBare = new Set(
			Object.keys(latest.snapshot.tables ?? {}).map(
				(k) => k.split(".").pop() ?? k,
			),
		);
		const hiddenIfBaselined = Object.keys(current.tables ?? {})
			.map((k) => k.split(".").pop() ?? k)
			.filter(
				(t) =>
					!produced.tables.has(t) &&
					!snapBare.has(t) &&
					!isExternalTable(cfg, t),
			)
			.sort();
		if (hiddenIfBaselined.length) {
			console.log(
				`  ⚠  ${hiddenIfBaselined.length} table(s) are in the code but created by NO migration and absent`,
			);
			console.log(
				"     from the old snapshot. Folding them into the baseline assumes the target DB ALREADY",
			);
			console.log(
				"     has them (true when the DB was kept in sync via `db push`). If a DB does NOT have one,",
			);
			console.log(
				"     generate a migration for it BEFORE relying on this baseline:",
			);
			for (const t of hiddenIfBaselined) console.log(`       • ${t}`);
			console.log("");
		}
	} else {
		console.log(
			"  previous snapshot:     (none — writing the first snapshot)\n",
		);
	}

	// Stamp drizzle journal ids. In-place: keep the old file's identity (stable chain position).
	// New file: chain prevId → old snapshot's id, fresh id.
	const freshId = crypto.randomBytes(8).toString("hex");
	const prevSnap = latest?.snapshot;
	const id = opts.inPlace ? (prevSnap?.id ?? freshId) : freshId;
	const prevId = opts.inPlace
		? (prevSnap?.prevId ?? "00000000-0000-0000-0000-000000000000")
		: (prevSnap?.id ?? "00000000-0000-0000-0000-000000000000");
	const stamped: DrizzleSnapshot = {
		...current,
		id,
		prevId,
		_meta: { tables: {}, columns: {}, ...current._meta, id, prevId },
	};

	if (opts.dryRun) {
		console.log("(--dry-run) would write the baseline; no files changed.");
		return;
	}

	if (opts.inPlace) {
		if (!latest)
			throw new Error("--in-place needs an existing snapshot to overwrite.");
		fs.writeFileSync(
			path.join(cfg.migrationsDir, latest.file),
			`${JSON.stringify(stamped, null, 2)}\n`,
		);
		console.log(`✓ overwrote in place: src/migrations/${latest.file}`);
		console.log(
			`  (${codeTables} tables / ${codeEnums} enums, keyed ${stamped.tables ? (Object.keys(stamped.tables)[0]?.split(".")[0] ?? "?") : "?"}.*)`,
		);
	} else {
		const file = writeSnapshot(
			cfg.migrationsDir,
			`${opts.name}_snapshot`,
			stamped,
		);
		console.log(`✓ wrote new baseline: src/migrations/${file}`);
	}
	console.log(
		"\nRe-run `propose` — it should now report no spurious migration-created tables.",
	);
}
