import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scanMigrations } from "./src/migration-scan";

it("applies only the forward migrations in chronological order", () => {
	const dir = mkdtempSync(join(tmpdir(), "migration-test-"));
	try {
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
	} finally {
		rmSync(dir, { recursive: true });
	}
});
