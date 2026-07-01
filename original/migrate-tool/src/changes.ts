export type Kind =
	| "table"
	| "enum"
	| "index"
	| "constraint"
	| "sequence"
	| "schema"
	| "view";

/** A proposed change at the snapshot level (used by `propose`). */
export interface ChangeRecord {
	kind: Kind;
	/** Snapshot key, e.g. 'wheelmap.pages_blocks_bar_chart' or 'wheelmap.enum_…'. */
	key: string;
	/** Bare entity name (last path segment). */
	name: string;
	status: "new" | "removed";
}

/** The bare entity name, dropping any '<schema>.' prefix. */
export function bareName(key: string): string {
	return key.split(".").pop() ?? key;
}

/**
 * Diff two snapshot key-sets BY BARE NAME → new/removed records (no SQL, no prompts).
 * Comparing on bare names makes the diff robust to schema-prefix drift between snapshots
 * (wheelmap's legacy snapshots key tables 'public.*' while the current schema keys them
 * 'wheelmap.*'; both refer to the same table).
 */
export function keyDiff(
	prevKeys: string[],
	curKeys: string[],
	kind: Kind,
): ChangeRecord[] {
	const prev = new Set(prevKeys.map(bareName));
	const cur = new Set(curKeys.map(bareName));
	const out: ChangeRecord[] = [];
	for (const k of curKeys)
		if (!prev.has(bareName(k)))
			out.push({ kind, key: k, name: bareName(k), status: "new" });
	for (const k of prevKeys)
		if (!cur.has(bareName(k)))
			out.push({ kind, key: k, name: bareName(k), status: "removed" });
	return out;
}

/**
 * Classify a generated SQL statement by leading keyword → kind.
 * Used to filter the generated migration with --kind.
 */
export function classifySql(sql: string): Kind {
	const s = sql.trimStart().toUpperCase();
	if (s.startsWith("CREATE TYPE") || s.startsWith("CREATE ENUM")) return "enum";
	if (s.startsWith("CREATE INDEX") || s.startsWith("CREATE UNIQUE INDEX"))
		return "index";
	if (s.startsWith("ALTER TABLE")) return "constraint";
	if (s.startsWith("CREATE SEQUENCE")) return "sequence";
	if (s.startsWith("CREATE VIEW") || s.startsWith("CREATE MATERIALIZED VIEW"))
		return "view";
	if (s.startsWith("CREATE SCHEMA")) return "schema";
	if (s.startsWith("CREATE TABLE")) return "table";
	// drops / defaults
	if (s.startsWith("DROP TABLE")) return "table";
	if (s.startsWith("DROP TYPE")) return "enum";
	if (s.startsWith("DROP INDEX")) return "index";
	if (s.startsWith("DROP SEQUENCE")) return "sequence";
	if (s.startsWith("DROP VIEW")) return "view";
	if (s.startsWith("DROP SCHEMA")) return "schema";
	return "constraint";
}

/** Extract the primary table/entity name a SQL statement touches (for grouping/filtering). */
export function extractEntity(sql: string): string | undefined {
	const s = sql.trimStart();
	const m =
		s.match(
			/^(?:CREATE TABLE|DROP TABLE(?:\s+IF EXISTS)?)\s+(?:IF NOT EXISTS\s+)?"?[\w.]+"?\."?([\w.]+)"?/i,
		) ||
		s.match(
			/^CREATE (?:UNIQUE )?INDEX\s+"?[\w.]+"?\s+ON\s+"?[\w.]+"?\."?([\w.]+)"?/i,
		) ||
		s.match(/^ALTER TABLE\s+"?[\w.]+"?\."?([\w.]+)"?/i) ||
		s.match(/^(?:CREATE TYPE|DROP TYPE)\s+"?[\w.]+"?\."?([\w.]+)"?/i);
	return m ? bareName(m[1]) : undefined;
}
