import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isExternalTable, resolveConfig } from "./src/config";
import { scanMigrations } from "./src/migration-scan";
import type { DrizzleSnapshot } from "./src/snapshot";
import { analyzeDrift, renderDriftNotes } from "./src/snapshot-drift";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "migration-test-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true });
});

describe("scanMigrations", () => {
	it("applies only the forward migrations in chronological order", () => {
		writeFileSync(
			join(dir, "20260410_100000_one.ts"),
			'export function up(){/* CREATE TABLE "app"."pages"; CREATE TYPE role; */} export function down(){/* DROP TABLE pages; */}',
		);
		writeFileSync(
			join(dir, "20260411_100000_two.ts"),
			"export function up(){/* DROP TYPE role; */}",
		);
		const result = scanMigrations(dir);
		expect([...result.tables]).toEqual(["pages"]);
		expect(result.enums.size).toBe(0);
		expect(result.unresolved).toEqual([]);
	});

	it("follows statements in source order within one migration", () => {
		writeFileSync(
			join(dir, "20260410_100000_one.ts"),
			"export function up(){/* DROP TABLE IF EXISTS tmp; CREATE TABLE tmp; */}",
		);
		expect([...scanMigrations(dir).tables]).toEqual(["tmp"]);
	});

	it("resolves a literal table name behind a runtime schema", () => {
		writeFileSync(
			join(dir, "20260410_100000_one.ts"),
			'export function up(){ sql`CREATE TABLE IF NOT EXISTS ${schema}."pages" (); CREATE TABLE ${schema}.posts ();` }',
		);
		expect([...scanMigrations(dir).tables].sort()).toEqual(["pages", "posts"]);
	});

	it("reports statements whose name is computed at runtime instead of inventing one", () => {
		writeFileSync(
			join(dir, "20260410_100000_one.ts"),
			"export function up(){ sql`CREATE TYPE ${enumType(prefix, name)} AS ENUM ();` }",
		);
		const result = scanMigrations(dir);
		expect(result.enums.size).toBe(0);
		expect(result.unresolved).toEqual(["20260410_100000_one.ts"]);
	});
});

describe("externalTables", () => {
	it("reads patterns from package.json and adds the CLI ones", () => {
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				"payload-migrate-tool": { externalTables: ["^cache_"] },
			}),
		);
		const cfg = resolveConfig({ root: dir, externalTables: [/^queue$/] });
		expect(isExternalTable(cfg, "wheelmap.cache_tiles")).toBe(true);
		expect(isExternalTable(cfg, "queue")).toBe(true);
		expect(isExternalTable(cfg, "pages")).toBe(false);
	});

	it("rejects a setting that isn't a list of strings", () => {
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ "payload-migrate-tool": { externalTables: "^cache_" } }),
		);
		expect(() => resolveConfig({ root: dir })).toThrow(/array/);
	});

	it("leaves external tables out of the drift report", () => {
		const snapshot = { tables: { "app.pages": {} } } as unknown as DrizzleSnapshot;
		const produced = {
			tables: new Set(["pages", "cache_tiles", "old_config"]),
			enums: new Set<string>(),
			files: [],
			unresolved: [],
		};
		const report = analyzeDrift(snapshot, "s.json", produced, snapshot, (t) =>
			t.startsWith("cache_"),
		);
		expect(report.orphanedInMigrations.tables).toEqual(["old_config"]);
		expect(report.externalTables).toEqual(["cache_tiles"]);
		expect(renderDriftNotes(report).join("\n")).toMatch(/1 table\(s\) match/);
	});
});
