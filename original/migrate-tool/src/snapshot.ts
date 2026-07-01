import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface DrizzleSnapshot {
	version: string;
	dialect: string;
	tables: Record<string, unknown>;
	enums: Record<string, unknown>;
	schemas: Record<string, unknown>;
	sequences: Record<string, unknown>;
	policies?: Record<string, unknown>;
	roles?: Record<string, unknown>;
	views?: Record<string, unknown>;
	_meta?: {
		tables?: Record<string, string>;
		columns?: Record<string, string>;
		id: string;
		prevId: string;
	};
	id?: string;
	prevId?: string;
}

/** Find and parse the newest snapshot .json in the migrations dir (timestamp-prefixed names sort lexically). */
export function readLatestSnapshot(
	migrationsDir: string,
): { snapshot: DrizzleSnapshot; file: string } | null {
	const files = fs
		.readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".json"))
		.sort();
	if (files.length === 0) return null;
	const file = files[files.length - 1];
	const snapshot = JSON.parse(
		fs.readFileSync(path.join(migrationsDir, file), "utf8"),
	) as DrizzleSnapshot;
	return { snapshot, file };
}

/** A fresh drizzle-kit snapshot id (random, like drizzle uses). */
function newSnapshotId(): string {
	return crypto.randomBytes(8).toString("hex");
}

/** Ensure a snapshot has the journal id fields drizzle expects. */
function withIds(snap: DrizzleSnapshot, prevId: string): DrizzleSnapshot {
	const id = newSnapshotId();
	return {
		...snap,
		id,
		prevId,
		_meta: { ...(snap._meta ?? ({} as Record<string, unknown>)), id, prevId },
	};
}

/**
 * Merge selected table entries (from the current snapshot) into the prev snapshot,
 * producing the post-migration snapshot state. Only the selected tables (and the
 * enums/indexes they carry) are applied — un-selected changes stay out (so we don't
 * silently "apply" localization or anything else).
 */
export function mergeTablesIntoSnapshot(
	prev: DrizzleSnapshot,
	current: DrizzleSnapshot,
	tableKeys: string[],
): DrizzleSnapshot {
	const next: DrizzleSnapshot = {
		...JSON.parse(JSON.stringify(prev)),
		tables: { ...prev.tables },
		enums: { ...prev.enums },
	};
	const selectedTables: Record<string, unknown> = {};
	for (const key of tableKeys) {
		if (current.tables[key]) {
			next.tables[key] = current.tables[key];
			selectedTables[key] = current.tables[key];
		}
	}
	// Carry ONLY the enums referenced by the SELECTED tables' columns (not by pre-existing
	// tables). Scan just the selected tables so an unrelated stale-snapshot enum isn't pulled in.
	const want = JSON.stringify(selectedTables);
	for (const [ek, ev] of Object.entries(current.enums)) {
		if (next.enums[ek]) continue;
		const bare = ek.split(".").pop() ?? ek;
		// snapshot enum keys are '<schema>.enum_X'; table column JSON references bare 'enum_X'
		if (want.includes(`"${bare}"`)) next.enums[ek] = ev;
	}
	const prevId = prev._meta?.id ?? prev.id ?? newSnapshotId();
	return withIds(next, prevId);
}

/** Write a snapshot file `<timestamp>_<name>.json`. Returns the filename. */
export function writeSnapshot(
	migrationsDir: string,
	name: string,
	snap: DrizzleSnapshot,
): string {
	const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
	const file = `${ts}_${name}.json`;
	fs.writeFileSync(
		path.join(migrationsDir, file),
		`${JSON.stringify(snap, null, 2)}\n`,
	);
	return file;
}
