import { type ChangeRecord, classifySql, type Kind } from "./changes.js";

/** Filter summary ChangeRecords by requested kinds (table/enum). */
export function filterSummaryByKind(
	changes: ChangeRecord[],
	kinds: Kind[],
): ChangeRecord[] {
	if (kinds.length === 0) return changes;
	return changes.filter((c) => kinds.includes(c.kind));
}

/** Filter summary ChangeRecords by --include / --exclude regex on the entity name. */
export function filterSummaryByName(
	changes: ChangeRecord[],
	include: RegExp[],
	exclude: RegExp[],
): ChangeRecord[] {
	return changes.filter((c) => {
		if (exclude.some((re) => re.test(c.name) || re.test(c.key))) return false;
		if (
			include.length > 0 &&
			!include.some((re) => re.test(c.name) || re.test(c.key))
		)
			return false;
		return true;
	});
}

/**
 * Filter generated SQL statements by kind. NOTE: removing a kind (e.g. the CREATE TYPE for a
 * table's enum) can leave a migration that won't apply. Primarily useful for inspection or for
 * emitting a targeted subset when you know what you're doing.
 */
export function filterSqlByKind(statements: string[], kinds: Kind[]): string[] {
	if (kinds.length === 0) return statements;
	return statements.filter((sql) => kinds.includes(classifySql(sql)));
}
