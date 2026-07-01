import { generateMigration } from "drizzle-kit/api";
import { type ChangeRecord, keyDiff } from "./changes.js";
import { type DrizzleSnapshot, mergeTablesIntoSnapshot } from "./snapshot.js";

/** Snapshot-level diff for the `propose` summary (no SQL, no prompts). */
export function computeProposed(
	prev: DrizzleSnapshot,
	current: DrizzleSnapshot,
): ChangeRecord[] {
	return [
		...keyDiff(
			Object.keys(prev.tables ?? {}),
			Object.keys(current.tables ?? {}),
			"table",
		),
		...keyDiff(
			Object.keys(prev.enums ?? {}),
			Object.keys(current.enums ?? {}),
			"enum",
		),
	].sort((a, b) => a.name.localeCompare(b.name));
}

interface SnapshotTable {
	schema?: string;
	name?: string;
	foreignKeys?: Record<string, { tableTo?: string; schemaTo?: string }>;
}

/** Build a map from bare table name → snapshot key, for FK resolution. */
function bareNameIndex(current: DrizzleSnapshot): Map<string, string> {
	const idx = new Map<string, string>();
	for (const key of Object.keys(current.tables ?? {}))
		idx.set(key.split(".").pop() ?? key, key);
	return idx;
}

/**
 * Match --table patterns (regex) against current snapshot table keys, then EXPAND the selection
 * to its FK-dependency closure: any table an included table references (foreignKeys[].tableTo)
 * that is NOT already present in `prev` is pulled in too (transitively). This keeps a generated
 * chunk self-contained — a selected block table drags in its parent table(s) when those parents
 * aren't yet in the snapshot. Tables already in `prev` are assumed to exist and are not re-added.
 */
export function selectTableKeys(
	current: DrizzleSnapshot,
	patterns: string[],
	prev?: DrizzleSnapshot,
): string[] {
	if (patterns.length === 0) return [];
	const regexes = patterns.map((p) => new RegExp(p));
	// Compare presence BY BARE NAME — prev snapshots may use a different schema prefix
	// ('public.*') than the current schema ('wheelmap.*') for the same table.
	const prevBare = new Set(
		Object.keys(prev?.tables ?? {}).map((k) => k.split(".").pop()),
	);
	const byBare = bareNameIndex(current);

	const selected = new Set<string>(
		Object.keys(current.tables ?? {}).filter((key) =>
			regexes.some((re) => re.test(key)),
		),
	);

	// Transitive FK closure: add referenced parents whose table isn't already in prev.
	const queue = [...selected];
	while (queue.length) {
		const key = queue.shift() as string;
		const tbl = (current.tables ?? {})[key] as SnapshotTable | undefined;
		for (const fk of Object.values(tbl?.foreignKeys ?? {})) {
			const parentKey = fk.tableTo ? byBare.get(fk.tableTo) : undefined;
			if (!parentKey) continue;
			if (prevBare.has(fk.tableTo) || selected.has(parentKey)) continue; // already present
			selected.add(parentKey);
			queue.push(parentKey);
		}
	}
	return [...selected];
}

export interface PrunedDiffResult {
	up: string[];
	down: string[];
	/** The post-migration snapshot (prev + the selected tables). Advance to this. */
	nextSnapshot: DrizzleSnapshot;
	/** The snapshot table keys that were added (for snapshot advancement + reporting). */
	addedTableKeys: string[];
}

/**
 * Compute additive SQL for a CHUNK (the selected tables) via PUBLIC generateMigration on a
 * PRUNED snapshot pair. Because the pruned diff is purely additive (prev + new tables, nothing
 * removed), generateMigration returns clean SQL WITHOUT its interactive rename prompts.
 *
 * `up`   = generateMigration(prev, prev + selected)
 * `down` = generateMigration(prev + selected, prev)   (inverse, purely destructive → no prompts)
 */
export async function prunedDiff(
	prev: DrizzleSnapshot,
	current: DrizzleSnapshot,
	tableKeys: string[],
): Promise<PrunedDiffResult> {
	if (tableKeys.length === 0) {
		throw new Error(
			'No tables selected. Pass --table <pattern> (matches snapshot keys, e.g. "bar_chart").',
		);
	}
	const nextSnapshot = mergeTablesIntoSnapshot(prev, current, tableKeys);
	const up = await generateMigration(prev as never, nextSnapshot as never);
	const down = await generateMigration(nextSnapshot as never, prev as never);
	return { up, down, nextSnapshot, addedTableKeys: tableKeys };
}
