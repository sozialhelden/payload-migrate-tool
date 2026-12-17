import { pathToFileURL } from "node:url";
import { generateDrizzleJson } from "drizzle-kit/api";
import type { AppConfig } from "./config.js";

/** Marks from drizzle-orm that identify table vs enum exports. */
const DRIZZLE_NAME = Symbol.for("drizzle:Name");
const IS_PG_ENUM = Symbol.for("drizzle:isPgEnum");

export interface ExtractedSchema {
	/** drizzle table exports keyed by their variable name. */
	tables: Record<string, unknown>;
	/** drizzle pg-enum exports keyed by their variable name. */
	enums: Record<string, unknown>;
}

/** Dynamically import the app's generated schema module and split tables from enums. */
export async function loadSchemaExports(
	cfg: AppConfig,
): Promise<ExtractedSchema> {
	const url = pathToFileURL(cfg.schemaModule).href;
	const mod: Record<string, unknown> = await import(url);
	const tables: Record<string, unknown> = {};
	const enums: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(mod)) {
		// pg enums are callable Functions (marked drizzle:isPgEnum); tables are objects
		// (marked drizzle:Name). Check both object and function exports.
		if (!v || (typeof v !== "object" && typeof v !== "function")) continue;
		if (IS_PG_ENUM in (v as Record<symbol, unknown>)) enums[k] = v;
		else if (DRIZZLE_NAME in (v as Record<symbol, unknown>)) tables[k] = v;
	}
	return { tables, enums };
}

/**
 * Build the CURRENT drizzle snapshot (DrizzleSnapshotJSON) from the live schema.
 * generateDrizzleJson derives enums from the table columns, so passing tables suffices.
 */
export function buildCurrentSnapshot(
	extracted: ExtractedSchema,
	cfg: AppConfig,
): Record<string, unknown> {
	const schemaFilters = cfg.schemaName ? [cfg.schemaName] : undefined;
	// Pass tables AND enums — generateDrizzleJson only populates snapshot.enums when the enum
	// objects are in the imports (columns reference enums by type name, but the definitions must
	// be supplied too, or generated migrations omit the CREATE TYPE).
	const imports = { ...extracted.tables, ...extracted.enums };
	// generateDrizzleJson: (imports, prevId?, schemaFilters?, casing?)
	const snap = generateDrizzleJson(imports, undefined, schemaFilters as never);
	return snap as unknown as Record<string, unknown>;
}
