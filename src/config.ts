import fs from "node:fs";
import path from "node:path";

export interface AppConfig {
	/** App root (CWD by default). Schema module + migrations dir resolve from here. */
	root: string;
	/** Path (relative to root) to the Payload-generated drizzle schema module. */
	schemaModule: string;
	/** Path (relative to root) to the migrations directory. */
	migrationsDir: string;
	/** Optional schema name filter passed to generateDrizzleJson (e.g. 'wheelmap'). */
	schemaName?: string;
	/**
	 * Tables the app creates and changes with its own SQL instead of through Payload, matched
	 * against the bare table name. The drift checks and `propose` leave them out.
	 */
	externalTables: RegExp[];
}

export const defaultConfig: AppConfig = {
	root: process.cwd(),
	schemaModule: "./src/payload-generated-schema",
	migrationsDir: "./src/migrations",
	externalTables: [],
};

/** The key in the app's `package.json` that holds settings for this tool. */
export const PACKAGE_JSON_KEY = "payload-migrate-tool";

interface PackageJsonSettings {
	externalTables?: unknown;
}

/** Read `externalTables` from the `payload-migrate-tool` key of `<root>/package.json`. */
export function readPackageJsonSettings(root: string): { externalTables: RegExp[] } {
	const file = path.join(root, "package.json");
	if (!fs.existsSync(file)) return { externalTables: [] };
	const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
	const settings = (pkg[PACKAGE_JSON_KEY] ?? {}) as PackageJsonSettings;
	const patterns = settings.externalTables ?? [];
	if (
		!Array.isArray(patterns) ||
		patterns.some((p) => typeof p !== "string")
	) {
		throw new Error(
			`"${PACKAGE_JSON_KEY}.externalTables" in ${file} must be an array of regular expression strings.`,
		);
	}
	return { externalTables: patterns.map((p: string) => new RegExp(p)) };
}

/** True when `table` (a bare or schema-qualified name) matches one of the external patterns. */
export function isExternalTable(cfg: Pick<AppConfig, "externalTables">, table: string): boolean {
	const bare = table.split(".").pop() ?? table;
	return cfg.externalTables.some((re) => re.test(bare));
}

/**
 * Merge defaults, the app's `package.json` settings and CLI overrides (all paths relative to CWD
 * unless absolute). External table patterns from `package.json` and the CLI add up.
 */
export function resolveConfig(
	overrides: Partial<AppConfig> = {},
): AppConfig {
	const clean = Object.fromEntries(
		Object.entries(overrides).filter(([, v]) => v !== undefined),
	) as Partial<AppConfig>;
	const cfg = { ...defaultConfig, ...clean };
	const fromPackageJson = readPackageJsonSettings(cfg.root);
	return {
		...cfg,
		schemaModule: path.resolve(cfg.root, cfg.schemaModule),
		migrationsDir: path.resolve(cfg.root, cfg.migrationsDir),
		externalTables: [
			...fromPackageJson.externalTables,
			...(overrides.externalTables ?? []),
		],
	};
}
