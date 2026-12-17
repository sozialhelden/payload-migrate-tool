import type { AppConfig } from "../config.js";
import { buildCurrentSnapshot, loadSchemaExports } from "../schema-source.js";
import {
	type DrizzleSnapshot,
	mergeTablesIntoSnapshot,
	readLatestSnapshot,
	writeSnapshot,
} from "../snapshot.js";

function detectSchema(
	prev: DrizzleSnapshot,
	cfg: AppConfig,
): string | undefined {
	if (cfg.schemaName) return cfg.schemaName;
	const firstKey = Object.keys(prev.tables ?? {})[0];
	return firstKey?.split(".")[0];
}

async function dbTables(schema: string): Promise<Set<string> | null> {
	const url = process.env.DATABASE_URL;
	if (!url) return null;
	try {
		// `pg` is a transitive dep of the consuming app, not a direct dep of this tool, so a bare
		// `import('pg')` from the tool's own resolution scope fails. Resolve it from the app (CWD).
		const { createRequire } = await import("node:module");
		const require = createRequire(`${process.cwd()}/`);
		const pg = require("pg") as {
			Client: new (cfg: {
				connectionString?: string;
			}) => {
				connect: () => Promise<void>;
				query: (
					t: string,
					p: unknown[],
				) => Promise<{ rows: { table_name: string }[] }>;
				end: () => Promise<void>;
			};
		};
		const client = new pg.Client({ connectionString: url });
		await client.connect();
		const res = await client.query(
			`SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
			[schema],
		);
		await client.end();
		return new Set(res.rows.map((r) => r.table_name));
	} catch (e) {
		console.log(
			`(DB probe failed: ${(e as Error).message}; treating as no probe)`,
		);
		return null;
	}
}

export async function refreshSnapshot(
	cfg: AppConfig,
	probeDb: boolean,
): Promise<void> {
	const extracted = await loadSchemaExports(cfg);
	const current = buildCurrentSnapshot(
		extracted,
		cfg,
	) as unknown as DrizzleSnapshot;
	const latest = readLatestSnapshot(cfg.migrationsDir);
	if (!latest) throw new Error("No snapshot .json found in migrations dir.");

	const schema = detectSchema(latest.snapshot, cfg);
	const curTables = current.tables ?? {};
	const prevTableKeys = new Set(Object.keys(latest.snapshot.tables ?? {}));

	// current table keys not yet in the prev snapshot → candidates to refresh
	const candidateKeys = Object.keys(curTables).filter(
		(k) => !prevTableKeys.has(k),
	);
	const bare = (k: string) => k.split(".").pop() ?? k;

	let keysToAdd: string[];
	if (probeDb && schema) {
		const inDb = (await dbTables(schema)) ?? null;
		if (inDb === null) {
			console.log(
				"DATABASE_URL not set or unreachable. Aborting refresh (use --probe-db with a reachable DB).",
			);
			return;
		}
		// Add only candidates that ALREADY EXIST in the DB (push-created, e.g. localization).
		// Tables missing from the DB stay OUT of the snapshot so they remain as a real migration diff.
		keysToAdd = candidateKeys.filter((k) => inDb.has(bare(k)));
		const keepAsDiff = candidateKeys.filter((k) => !inDb.has(bare(k)));
		console.log(
			`refresh (probe-db, schema=${schema}): adding ${keysToAdd.length} tables the DB already has.`,
		);
		if (keepAsDiff.length) {
			console.log(
				`Keeping ${keepAsDiff.length} as migration diffs (missing in DB):`,
			);
			for (const k of keepAsDiff) console.log(`  • ${bare(k)}`);
		}
	} else {
		console.log(
			"Refreshing snapshot WITHOUT --probe-db: adds ALL current tables not in the snapshot.",
		);
		console.log(
			"This hides genuinely-missing tables (run `propose` before/after to check). Re-run with --probe-db to be safe.\n",
		);
		keysToAdd = candidateKeys;
	}

	if (keysToAdd.length === 0) {
		console.log(
			"Nothing to refresh (snapshot already aligned with the schema for the chosen set).",
		);
		return;
	}

	const next = mergeTablesIntoSnapshot(latest.snapshot, current, keysToAdd);
	const snapFile = writeSnapshot(cfg.migrationsDir, "snapshot_refresh", next);
	console.log(`\nwritten snapshot: src/migrations/${snapFile}`);
	console.log(
		"Re-run `propose` to see the remaining (genuinely-missing) diff.",
	);
}
