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
	/**
	 * Migration files with CREATE/DROP statements whose entity name is computed at runtime, such as
	 * `CREATE TYPE ${enumName(…)}`. The scan can't know what those statements create.
	 */
	unresolved: string[];
}

/**
 * One CREATE/DROP TABLE/TYPE statement. The identifier may mix quoted or bare SQL names, dots and
 * template interpolations like `${schema}`, which can contain spaces, commas and parentheses.
 */
const STATEMENT =
	/\b(CREATE|DROP)\s+(TABLE|TYPE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?((?:\$\{[^}]*\}|[\w".])+)/gi;

/**
 * The bare entity name of a matched identifier, or undefined when the name itself is computed at
 * runtime. A runtime schema with a literal name, like `${schema}."pages"`, resolves to `pages`.
 */
function resolveName(ident: string): string | undefined {
	const name = bareName(ident).replace(/"/g, "");
	if (name === "" || name.includes("${")) return undefined;
	return name;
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
 * order) and accumulate the net created tables/enums from each migration's `up()`, statement by
 * statement in source order. A later DROP removes an earlier CREATE.
 */
export function scanMigrations(migrationsDir: string): MigrationProduced {
	const files = fs
		.readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".ts") && f !== "index.ts")
		.sort();
	const tables = new Set<string>();
	const enums = new Set<string>();
	const unresolved: string[] = [];
	for (const file of files) {
		const sql = upBody(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
		let fileUnresolved = false;
		for (const [, verb, kind, ident] of sql.matchAll(STATEMENT)) {
			const name = resolveName(ident);
			if (name === undefined) {
				fileUnresolved = true;
				continue;
			}
			const set = kind.toUpperCase() === "TABLE" ? tables : enums;
			if (verb.toUpperCase() === "CREATE") set.add(name);
			else set.delete(name);
		}
		if (fileUnresolved) unresolved.push(file);
	}
	return { tables, enums, files, unresolved };
}
