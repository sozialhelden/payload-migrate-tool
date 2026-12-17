import { bareName } from "./changes.js";
import type { MigrationProduced } from "./migration-scan.js";
import type { DrizzleSnapshot } from "./snapshot.js";

/**
 * A structural comparison of the three sources of schema truth:
 *   • the committed migration `.ts` chain (what `payload migrate` builds on a fresh DB),
 *   • the latest snapshot `.json` (what this tool diffs against),
 *   • the live code schema (`payload-generated-schema.ts`).
 * A healthy repo has snapshot == migration output, and code == snapshot + pending changes.
 * When the snapshot was hand-edited or refreshed via `db push`, it desyncs — and a fresh-DB
 * `payload migrate` of any tool-generated chunk then hits "already exists" / "does not exist".
 */
interface Entities {
	tables: string[];
	enums: string[];
}

export interface DriftReport {
	snapshotFile: string;
	/** Distinct schema prefixes in the snapshot keys (e.g. ['public'] while code uses 'wheelmap'). */
	snapshotPrefixes: string[];
	codePrefixes: string[];
	/**
	 * CRITICAL / fixable: migrations create these and the live code STILL has them, but the snapshot
	 * lacks them → the snapshot is simply stale. Rebuilding the baseline (`create-snapshot`) fixes it.
	 */
	staleInSnapshot: Entities;
	/**
	 * CRITICAL / structural: migrations create these but NEITHER the snapshot NOR the live code has
	 * them → the migration builds a table/enum the code has since dropped or renamed (an orphan).
	 * Rebuilding the baseline will NOT clear this — the migration SQL (or the code) must be reconciled.
	 */
	orphanedInMigrations: Entities;
	/** Snapshot has these, but no migration creates them — push-created / hand-added / baselined. */
	snapshotAheadOfMigrations: Entities;
	/** True when the snapshot disagrees with the migration chain in either critical way. */
	isDesynced: boolean;
}

function sortedDiff(have: Set<string>, want: Set<string>): string[] {
	return [...want].filter((x) => !have.has(x)).sort();
}

function prefixesOf(keys: string[]): string[] {
	return [...new Set(keys.map((k) => (k.includes(".") ? k.split(".")[0] : "")))]
		.filter(Boolean)
		.sort();
}

export function analyzeDrift(
	snapshot: DrizzleSnapshot,
	snapshotFile: string,
	produced: MigrationProduced,
	current: DrizzleSnapshot,
): DriftReport {
	const snapTables = new Set(Object.keys(snapshot.tables ?? {}).map(bareName));
	const snapEnums = new Set(Object.keys(snapshot.enums ?? {}).map(bareName));
	const codeTables = new Set(Object.keys(current.tables ?? {}).map(bareName));
	const codeEnums = new Set(Object.keys(current.enums ?? {}).map(bareName));

	// Migration-created entities the snapshot lacks, split by whether the live code still has them:
	//   • still in code  → stale snapshot (rebuild fixes it)
	//   • gone from code → orphan migration (rebuild can't fix; migration/code must be reconciled)
	const missingTables = sortedDiff(snapTables, produced.tables);
	const missingEnums = sortedDiff(snapEnums, produced.enums);
	const staleInSnapshot = {
		tables: missingTables.filter((t) => codeTables.has(t)),
		enums: missingEnums.filter((e) => codeEnums.has(e)),
	};
	const orphanedInMigrations = {
		tables: missingTables.filter((t) => !codeTables.has(t)),
		enums: missingEnums.filter((e) => !codeEnums.has(e)),
	};
	const snapshotAheadOfMigrations = {
		tables: sortedDiff(produced.tables, snapTables),
		enums: sortedDiff(produced.enums, snapEnums),
	};
	const isDesynced =
		staleInSnapshot.tables.length > 0 ||
		staleInSnapshot.enums.length > 0 ||
		orphanedInMigrations.tables.length > 0 ||
		orphanedInMigrations.enums.length > 0;

	return {
		snapshotFile,
		snapshotPrefixes: prefixesOf(Object.keys(snapshot.tables ?? {})),
		codePrefixes: prefixesOf(Object.keys(current.tables ?? {})),
		staleInSnapshot,
		orphanedInMigrations,
		snapshotAheadOfMigrations,
		isDesynced,
	};
}

function listBlock(label: string, names: string[], cap = 40): string[] {
	if (names.length === 0) return [];
	const lines = [`  ${label} (${names.length}):`];
	for (const n of names.slice(0, cap)) lines.push(`    • ${n}`);
	if (names.length > cap) lines.push(`    … and ${names.length - cap} more`);
	return lines;
}

/**
 * Render the drift report. Returns [] when the snapshot is consistent with the migration chain
 * (so callers can stay quiet in the healthy case). The CRITICAL section is printed first and loud.
 */
export function renderDrift(report: DriftReport): string[] {
	const out: string[] = [];
	const prefixDrift =
		report.snapshotPrefixes.join(",") !== report.codePrefixes.join(",");

	if (!report.isDesynced && !prefixDrift) return out;

	out.push(
		"════════════════════════════════════════════════════════════════════",
	);
	out.push(
		"⚠  SNAPSHOT DESYNC DETECTED — the snapshot does not match the migration chain.",
	);
	out.push(`   snapshot file: ${report.snapshotFile}`);
	out.push(
		"════════════════════════════════════════════════════════════════════",
	);

	const stale = report.staleInSnapshot;
	const orphan = report.orphanedInMigrations;

	if (stale.tables.length || stale.enums.length) {
		out.push("");
		out.push(
			"  ✗ CRITICAL (stale snapshot) — migrations CREATE these and the code still has them,",
		);
		out.push(
			"    but the snapshot is MISSING them. A generated chunk would re-create them →",
		);
		out.push(
			'    `payload migrate` fails with "already exists" on a fresh DB.',
		);
		out.push("    FIX: rebuild the baseline → `create-snapshot --in-place`.");
		out.push(...listBlock("tables", stale.tables));
		out.push(...listBlock("enums", stale.enums));
	}

	if (orphan.tables.length || orphan.enums.length) {
		out.push("");
		out.push(
			"  ✗ CRITICAL (orphan migration) — migrations CREATE these, but NEITHER the snapshot NOR",
		);
		out.push(
			"    the live code has them. A migration builds a table/enum the code has dropped or renamed.",
		);
		out.push(
			"    Rebuilding the baseline will NOT clear this — reconcile the migration SQL with the code",
		);
		out.push(
			"    (drop the dead migration object, or restore the collection/global). On a fresh DB these",
		);
		out.push("    become unused tables.");
		out.push(...listBlock("tables", orphan.tables));
		out.push(...listBlock("enums", orphan.enums));
	}

	const ahead = report.snapshotAheadOfMigrations;
	if (ahead.tables.length || ahead.enums.length) {
		out.push("");
		out.push(
			`  • ${ahead.tables.length} table(s) / ${ahead.enums.length} enum(s) are in the snapshot but created by NO`,
		);
		out.push(
			"    migration (push-created / baselined). Expected for a push-synced project — informational.",
		);
	}

	if (prefixDrift) {
		out.push("");
		out.push(
			`  • Schema-prefix drift: snapshot keys use [${report.snapshotPrefixes.join(", ")}] but code uses [${report.codePrefixes.join(", ")}].`,
		);
		out.push(
			"    (The tool normalizes by bare name, but a rebuilt baseline removes the noise.)",
		);
	}

	if (stale.tables.length || stale.enums.length || prefixDrift) {
		out.push("");
		out.push(
			"  → Run `create-snapshot --in-place` to rebuild the baseline from the live schema.",
		);
	}
	out.push(
		"════════════════════════════════════════════════════════════════════",
	);
	return out;
}
