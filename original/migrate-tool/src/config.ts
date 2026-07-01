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
}

export const defaultConfig: AppConfig = {
	root: process.cwd(),
	schemaModule: "./src/payload-generated-schema",
	migrationsDir: "./src/migrations",
};

/** Merge defaults with CLI overrides (all paths relative to CWD unless absolute). */
export function resolveConfig(overrides: Partial<AppConfig> = {}): AppConfig {
	const clean = Object.fromEntries(
		Object.entries(overrides).filter(([, v]) => v !== undefined),
	) as Partial<AppConfig>;
	const cfg = { ...defaultConfig, ...clean };
	return {
		...cfg,
		schemaModule: path.resolve(cfg.root, cfg.schemaModule),
		migrationsDir: path.resolve(cfg.root, cfg.migrationsDir),
	};
}
