import fs from "node:fs";
import path from "node:path";

/** A single line in a journal markdown file that mentions migrations. */
export interface JournalMatch {
	/** Absolute file path. */
	file: string;
	/** 1-indexed line number. */
	line: number;
	/** Trimmed line text. */
	text: string;
}

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	".next",
	"dist",
	"build",
	".turbo",
	"coverage",
	".cache",
]);

/** Recursively find directories named `journal` (skipping vendor/build dirs), bounded in depth. */
function findJournalDirs(
	root: string,
	depth = 0,
	acc: string[] = [],
): string[] {
	if (depth > 5) return acc;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch {
		return acc;
	}
	for (const e of entries) {
		if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue;
		const full = path.join(root, e.name);
		if (e.name === "journal") acc.push(full);
		else findJournalDirs(full, depth + 1, acc);
	}
	return acc;
}

/** Collect every `.md` file under a directory tree. */
function walkMarkdown(dir: string, acc: string[] = []): string[] {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return acc;
	}
	for (const e of entries) {
		if (e.isDirectory()) {
			if (!SKIP_DIRS.has(e.name)) walkMarkdown(path.join(dir, e.name), acc);
		} else if (e.name.toLowerCase().endsWith(".md")) {
			acc.push(path.join(dir, e.name));
		}
	}
	return acc;
}

/**
 * Scan every markdown file inside `journal/` directories under `root` (the current project by
 * default) for lines matching `pattern` (default: the word "migrat*" — migration, migrate,
 * migrating, …). Returns the matching lines so `doctor` can surface migration notes/decisions
 * recorded in this project's journal.
 */
export function scanJournalsForMigrations(
	root: string = process.cwd(),
	pattern: RegExp = /migrat\w*/i,
): { matches: JournalMatch[]; filesScanned: number; journalDirs: number } {
	const dirs = findJournalDirs(root);
	const matches: JournalMatch[] = [];
	let filesScanned = 0;
	for (const dir of dirs) {
		for (const file of walkMarkdown(dir)) {
			filesScanned++;
			let content: string;
			try {
				content = fs.readFileSync(file, "utf8");
			} catch {
				continue;
			}
			const lines = content.split("\n");
			for (let i = 0; i < lines.length; i++) {
				if (pattern.test(lines[i]))
					matches.push({ file, line: i + 1, text: lines[i].trim() });
			}
		}
	}
	return { matches, filesScanned, journalDirs: dirs.length };
}
