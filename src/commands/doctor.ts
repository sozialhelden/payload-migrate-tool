import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AppConfig, isExternalTable } from "../config.js";
import {
	type JournalMatch,
	scanJournalsForMigrations,
} from "../journal-scan.js";
import { scanMigrations } from "../migration-scan.js";
import { buildCurrentSnapshot, loadSchemaExports } from "../schema-source.js";
import { type DrizzleSnapshot, readLatestSnapshot } from "../snapshot.js";
import {
	analyzeDrift,
	renderDrift,
	renderDriftNotes,
} from "../snapshot-drift.js";

export interface DoctorOptions {
	/** Root to scan for journal markdown (default: the current project root). */
	journalsRoot?: string;
	/** Skip the journal scan. */
	skipJournals: boolean;
	/** Max journal-match lines to print per file. */
	journalCap: number;
}

/** Shorten an absolute path to a `~`-relative one for readable output. */
function tilde(p: string): string {
	const home = os.homedir();
	return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

function heading(n: number, title: string): void {
	console.log(
		`\n─── ${n}. ${title} ${"─".repeat(Math.max(0, 56 - title.length))}`,
	);
}

/** Section 1: snapshot ↔ migration-chain ↔ code drift. Returns the number of CRITICAL issues. */
async function checkDrift(cfg: AppConfig): Promise<number> {
	heading(1, "Snapshot ↔ migration-chain ↔ code drift");
	const latest = readLatestSnapshot(cfg.migrationsDir);
	if (!latest) {
		console.log("  ✗ no snapshot .json found in the migrations dir.");
		return 1;
	}
	const extracted = await loadSchemaExports(cfg);
	const current = buildCurrentSnapshot(
		extracted,
		cfg,
	) as unknown as DrizzleSnapshot;
	const produced = scanMigrations(cfg.migrationsDir);
	const report = analyzeDrift(
		latest.snapshot,
		latest.file,
		produced,
		current,
		(t) => isExternalTable(cfg, t),
	);
	const rendered = renderDrift(report);
	if (rendered.length === 0)
		console.log(
			"  ✓ snapshot is consistent with the migration chain and the code.",
		);
	for (const line of rendered) console.log(line);
	for (const line of renderDriftNotes(report)) console.log(line);
	return (
		report.staleInSnapshot.tables.length +
		report.staleInSnapshot.enums.length +
		report.orphanedInMigrations.tables.length +
		report.orphanedInMigrations.enums.length
	);
}

/** Section 2: every migration `.ts` is registered in index.ts and vice-versa. Returns issue count. */
function checkIndexIntegrity(cfg: AppConfig): number {
	heading(2, "Migration index integrity");
	const onDisk = fs
		.readdirSync(cfg.migrationsDir)
		.filter((f) => f.endsWith(".ts") && f !== "index.ts")
		.map((f) => f.replace(/\.ts$/, ""))
		.sort();
	const indexPath = path.join(cfg.migrationsDir, "index.ts");
	if (!fs.existsSync(indexPath)) {
		console.log("  ✗ no index.ts in the migrations dir.");
		return 1;
	}
	const src = fs.readFileSync(indexPath, "utf8");
	const registered = [...src.matchAll(/name:\s*["']([^"']+)["']/g)]
		.map((m) => m[1])
		.sort();
	const unregistered = onDisk.filter((f) => !registered.includes(f));
	const missing = registered.filter((r) => !onDisk.includes(r));
	if (unregistered.length === 0 && missing.length === 0) {
		console.log(
			`  ✓ all ${onDisk.length} migration files are registered in index.ts.`,
		);
		return 0;
	}
	for (const f of unregistered)
		console.log(`  ✗ ${f}.ts exists on disk but is NOT registered in index.ts`);
	for (const m of missing)
		console.log(`  ✗ index.ts registers "${m}" but ${m}.ts is missing on disk`);
	return unregistered.length + missing.length;
}

/** Section 3: snapshot files present + which migration the latest is named after. */
function checkSnapshots(cfg: AppConfig): void {
	heading(3, "Snapshot files");
	const snaps = fs
		.readdirSync(cfg.migrationsDir)
		.filter((f) => f.endsWith(".json"))
		.sort();
	console.log(`  ${snaps.length} snapshot file(s); latest: ${snaps.at(-1)}`);
	if (snaps.length > 1)
		console.log(
			"  (multiple snapshots are normal — drizzle keeps one per migration; the latest wins)",
		);
}

/** Section 4: surface migration notes recorded in THIS project's journal. */
function checkJournals(opts: DoctorOptions, projectRoot: string): void {
	const root = opts.journalsRoot ?? projectRoot;
	heading(4, "Migration notes in journals");
	if (opts.skipJournals) {
		console.log("  (skipped — --skip-journals)");
		return;
	}
	console.log(
		`  scanning markdown in journal/ dirs under ${tilde(root)} for /migrat*/i …`,
	);
	const { matches, filesScanned, journalDirs } =
		scanJournalsForMigrations(root);
	console.log(
		`  ${journalDirs} journal dir(s), ${filesScanned} markdown file(s), ${matches.length} matching line(s).`,
	);
	if (matches.length === 0) return;

	// Group by file, newest-named files last (timestamped journal names sort lexically).
	const byFile = new Map<string, JournalMatch[]>();
	for (const m of matches) {
		const arr = byFile.get(m.file) ?? [];
		arr.push(m);
		byFile.set(m.file, arr);
	}
	for (const file of [...byFile.keys()].sort()) {
		const hits = byFile.get(file) as JournalMatch[];
		console.log(`\n  ${tilde(file)}  (${hits.length})`);
		for (const h of hits.slice(0, opts.journalCap)) {
			const text = h.text.length > 120 ? `${h.text.slice(0, 117)}…` : h.text;
			console.log(`    L${h.line}: ${text}`);
		}
		if (hits.length > opts.journalCap)
			console.log(
				`    … and ${hits.length - opts.journalCap} more in this file`,
			);
	}
}

/**
 * `doctor` — one-shot health check for a Payload/Drizzle migrations dir. Runs the structural drift
 * analysis, verifies the index↔files mapping, lists snapshots, and greps THIS project's journal for
 * migration notes so prior decisions/known issues surface in one place. Exits with a pass/fail summary.
 */
export async function doctor(
	cfg: AppConfig,
	opts: DoctorOptions,
): Promise<void> {
	console.log("payload-migrate-tool doctor");
	console.log(`  migrations dir: ${tilde(cfg.migrationsDir)}`);
	console.log(`  schema module:  ${tilde(cfg.schemaModule)}`);

	const driftIssues = await checkDrift(cfg);
	const indexIssues = checkIndexIntegrity(cfg);
	checkSnapshots(cfg);
	checkJournals(opts, cfg.root);

	const total = driftIssues + indexIssues;
	console.log(
		`\n─── summary ${"─".repeat(50)}\n  ${
			total === 0
				? "✓ no structural issues found."
				: `✗ ${total} structural issue(s) found — see sections above.`
		}`,
	);
}
