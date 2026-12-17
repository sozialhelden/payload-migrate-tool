import fs from "node:fs";
import path from "node:path";

/** Escape a SQL string for safe embedding inside a JS template literal. */
function escForTemplateLiteral(s: string): string {
	return s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

/** Ensure a statement ends with a semicolon. */
function withSemi(s: string): string {
	const t = s.trim().replace(/;+\s*$/, "");
	return `${t};`;
}

export interface EmitOptions {
	migrationsDir: string;
	name: string;
	up: string[];
	down: string[];
}

/** Write `<timestamp>_<name>.ts` matching the Payload migration template. Returns the filename. */
export function writeMigration({
	migrationsDir,
	name,
	up,
	down,
}: EmitOptions): string {
	const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
	// payload uses YYYYMMDD_HHMMSS
	const stamp = `${ts.slice(0, 8)}_${ts.slice(8)}`;
	const file = `${stamp}_${name}.ts`;

	const upLines = up.map(
		(s) =>
			`  await db.execute(sql\`\n${escForTemplateLiteral(withSemi(s))}\n  \`);`,
	);
	const downLines = down.map(
		(s) =>
			`  await db.execute(sql\`\n${escForTemplateLiteral(withSemi(s))}\n  \`);`,
	);

	const body = `import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
${upLines.join("\n")}
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
${downLines.join("\n")}
}
`;
	fs.writeFileSync(path.join(migrationsDir, file), body);
	return file;
}

/**
 * Append the new migration to src/migrations/index.ts:
 *  - add `import * as migration_<base> from './<base>';`
 *  - add an entry to the `migrations` array.
 * `<base>` is the filename without extension (e.g. '20260630_101530_add_foo').
 */
export function registerInIndex(migrationsDir: string, base: string): void {
	const indexFile = path.join(migrationsDir, "index.ts");
	let src = fs.readFileSync(indexFile, "utf8");
	const ident = `migration_${base.replace(/-/g, "_")}`;

	// import line after the last existing import
	const importLine = `import * as ${ident} from './${base}';\n`;
	if (!src.includes(importLine.trim())) {
		src = src.replace(/(import .*\n)(?=\n*export)/, `$1${importLine}`);
	}

	// array entry before the closing `];` (leading \n: the regex consumes the \n before ];)
	const entry = `\n  {
    up: ${ident}.up,
    down: ${ident}.down,
    name: '${base}',
  },`;
	if (!src.includes(`name: '${base}'`)) {
		src = src.replace(/(\n\];)/, `${entry}$1`);
	}

	fs.writeFileSync(indexFile, src);
}
