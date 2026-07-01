import fs from "node:fs";
import path from "node:path";
import { bareName } from "./changes.js";

/**
 * The net set of tables/enums the committed migration `.ts` chain CREATEs (minus any it DROPs).
 * Derived by scanning the raw SQL in the migration files for CREATE/DROP TABLE and CREATE/DROP TYPE
 * statements. This is "what a fresh DB will have after `payload migrate` runs the whole chain" —
 * the ground truth a snapshot is supposed to mirror. Names are bare (schema prefix stripped) so
 * the comparison is robust to 'public.*' vs 'wheelmap.*' prefix drift.
 */
export interface MigrationProduced {
	/** Bare table names the chain creates and does not drop. */
	tables: Set<string>;
	/** Bare enum names the chain creates and does not drop. */
	enums: Set<string>;
	/** Migration files scanned, in chain order. */
	files: string[];
}

const CREATE_TABLE = /CREATE TABLE (?:IF NOT EXISTS\s+)?"?[\w".]+"?/gi;
const DROP_TABLE = /DROP TABLE (?:IF EXISTS\s+)?"?[\w".]+"?/gi;
const CREATE_TYPE = /CREATE TYPE "?[\w".]+"?/gi;
const DROP_TYPE = /DROP TYPE (?:IF EXISTS\s+)?"?[\w".]+"?/gi;

/** Pull the (bare) entity name out of a matched `CREATE/DROP TABLE|TYPE <name>` fragment. */
function lastIdent(fragment: string): string {
	const ident = fragment.trim().split(/\s+/).pop() ?? fragment;
	return bareName(ident.replace(/"/g, ""));
}

/**
 * Isolate the `up()` body of a Payload migration. The `down()` half mirrors every CREATE with a
 * DROP, so scanning the whole file would cancel out to nothing — we must look at `up()` only.
 * Falls back to the whole file if the expected `export … function up/down` markers aren't found.
 */
function upBody(source: string): string {
	const up = source.search(/export\s+(?:async\s+)?(?:const|function)\s+up\b/);
	const down = source.search(
		/export\s+(?:async\s+)?(?:const|function)\s+down\b/,
	);
	if (up === -1) return source;
	const end = down > up ? down : source.length;
	return source.slice(up, end);
}

/**
 * Scan every migration `.ts` file in `migrationsDir` (timestamp-sorted, matching the index.ts chain
 * order) and accumulate the net created tables/enums from each migration's `up()`. A later up()
 * DROP removes an earlier CREATE.
 */
export function scanMigrations(migrationsDir: string): MigrationProduced {
	const files = fs
		.readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".ts") && f !== "index.ts")
		.sort();
	const tables = new Set<string>();
	const enums = new Set<string>();
	for (const file of files) {
		const sql = upBody(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
		for (const m of sql.match(CREATE_TABLE) ?? []) tables.add(lastIdent(m));
		for (const m of sql.match(DROP_TABLE) ?? []) tables.delete(lastIdent(m));
		for (const m of sql.match(CREATE_TYPE) ?? []) enums.add(lastIdent(m));
		for (const m of sql.match(DROP_TYPE) ?? []) enums.delete(lastIdent(m));
	}
	return { tables, enums, files };
}
