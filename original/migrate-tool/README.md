# `@sozialhelden/payload-migrate-tool`

Non-interactive, chunked **Payload CMS / Drizzle** migration generator and migrations-health
`doctor`. It computes the schema diff **as data** (no TTY, no prompts), surfaces snapshot/migration
drift structurally, and generates self-contained migrations in **selectable chunks** (by table name
or kind) — so it works in CI, in agentic contexts, and when a project's snapshot has drifted.

---

## Why this exists

`payload migrate:create` is unusable in non-interactive / CI / agentic contexts:

- **It runs an interactive TUI** (drizzle-kit's `hanji` prompts). Any created+deleted pair is
  treated as a possible rename and asks "created or renamed?" — the process hangs with no TTY.
  There is no `--yes` / `--non-interactive` flag (feature request: `payloadcms/payload#14941`).
- **Those prompts live in drizzle-kit internals**, not Payload, so you can't flag your way past them.
- **On older Node it crashes outright** with an `ENOENT node:crypto` error (see the transit journal).
- **Stale snapshots produce enormous, wrong diffs.** If the committed snapshot predates config
  changes (e.g. localization, or a schema that was maintained via `db push`), `migrate:create`
  proposes to rename half the schema.

This tool sidesteps all of that. It uses **only drizzle-kit's public API**
(`generateDrizzleJson` + `generateMigration`) — never unexported internals.

### The one decisive trick

`generateMigration(prev, cur)` only prompts on **created+deleted ambiguity**. For a **purely
additive** diff (new items, nothing removed) it returns clean SQL with **no TTY**. So `generate`
builds a *pruned* snapshot pair — `prev` plus **only the tables you selected** — and diffs that.
Additive by construction ⇒ no prompts, ever.

---

## The three sources of truth

Every command reasons about three views of the schema. Understanding them explains all the output:

| Source | What it is | Read from |
| --- | --- | --- |
| **migration chain** | what `payload migrate` builds on a fresh DB | the `up()` SQL of each `src/migrations/*.ts` |
| **snapshot** | what this tool diffs against | the newest `src/migrations/*.json` |
| **live code** | what Payload currently defines | `src/payload-generated-schema.ts` |

A healthy repo has **snapshot == migration output**, and **code == snapshot + pending changes**.
When a snapshot is hand-edited or the DB was kept in sync via `db push`, these desync — and a
fresh-DB migrate then fails with `"already exists"` / `"does not exist"`. The tool classifies drift
into three kinds:

- **stale snapshot** — migrations *and* code have it, snapshot doesn't → **rebuild the baseline fixes it**.
- **orphan migration** — a migration creates it, but **neither** snapshot **nor** code has it → the
  migration builds a table the code has since dropped/renamed. Rebuilding can't fix this; reconcile
  the migration SQL or restore the collection.
- **push-created** — snapshot has it, no migration creates it → expected for a push-synced project;
  informational only.

---

## Setup

The tool is a **private pnpm package** (`@sozialhelden/payload-migrate-tool`, `"private": true`) that
lives in-repo at [`migrate-tool/`](.). It is embedded in the consuming app as a local dependency and
exposes the `payload-migrate-tool` **bin**.

The `bin` is a tiny shim ([`bin.js`](bin.js)) that boots the CLI under **tsx** — required because the
tool dynamically imports the consuming app's generated schema (a `.ts` module, e.g.
`src/payload-generated-schema.ts`) at runtime, which plain `node` cannot load. There is no build
step; the package runs from source.

Requirements in the consuming app:

- `drizzle-kit` and `tsx` resolvable — required peer deps (wheelmap pins `drizzle-kit@0.31.7`, `tsx@4.21.0`).
- A generated schema module (`pnpm generate:types` / Payload's drizzle codegen).
- The package wired in via the `link:` protocol so the bin resolves:

```jsonc
"devDependencies": {
  "@sozialhelden/payload-migrate-tool": "link:./migrate-tool"
},
"scripts": {
  "migrate:tool": "cross-env NODE_OPTIONS=--no-deprecation payload-migrate-tool",
  "migrate:tool:typecheck": "pnpm exec tsc -p migrate-tool/tsconfig.json --noEmit"
}
```

Run as `pnpm migrate:tool <command>` (the bin resolves through the `link:` dependency). No command
(or `--help` / `help`) prints usage.

---

## Commands

```
payload-migrate-tool doctor           [--journals-root <path>] [--skip-journals]
payload-migrate-tool propose          [--kind <k>...] [--include <re>] [--exclude <re>]
payload-migrate-tool generate         --name <n> --table <re>... [--kind <k>...] [--dry-run]
payload-migrate-tool create-snapshot  [--name <n>] [--in-place] [--dry-run]
payload-migrate-tool refresh-snapshot [--probe-db]
payload-migrate-tool diff-statements  --table <re>...
```

Common flags (all commands): `--migrations-dir <path>` (default `./src/migrations`),
`--schema-module <path>` (default `./src/payload-generated-schema`), `--schema <name>` (schema
filter, e.g. `wheelmap`).

### `doctor` — one-shot migrations health check

Runs the drift analysis, verifies the `index.ts` ↔ migration-files mapping, lists snapshots, and
greps **this project's journal** (`<project>/journal/**/*.md`) for `migrat*` so prior migration
decisions and known issues surface in one place.

```bash
pnpm migrate:tool doctor
pnpm migrate:tool doctor --skip-journals               # structural checks only
pnpm migrate:tool doctor --journals-root ~/other/repo  # scan a different tree
```

```text
payload-migrate-tool doctor
  migrations dir: ~/code/sozialhelden/apps/wheelmap/src/migrations
  schema module:  ~/code/sozialhelden/apps/wheelmap/src/payload-generated-schema

─── 1. Snapshot ↔ migration-chain ↔ code drift ─────────────────
════════════════════════════════════════════════════════════════════
⚠  SNAPSHOT DESYNC DETECTED — the snapshot does not match the migration chain.
   snapshot file: 20260506_162956_add_dimension_combinations.json
════════════════════════════════════════════════════════════════════

  ✗ CRITICAL (orphan migration) — migrations CREATE these, but NEITHER the snapshot NOR
    the live code has them. A migration builds a table/enum the code has dropped or renamed.
  tables (1):
    • scoring_global_config

  • 69 table(s) / 34 enum(s) are in the snapshot but created by NO
    migration (push-created / baselined). Expected for a push-synced project — informational.
════════════════════════════════════════════════════════════════════

─── 2. Migration index integrity ───────────────────────────────
  ✓ all 5 migration files are registered in index.ts.

─── 3. Snapshot files ──────────────────────────────────────────
  1 snapshot file(s); latest: 20260506_162956_add_dimension_combinations.json

─── 4. Migration notes in journals ─────────────────────────────
  scanning markdown in journal/ dirs under ~/code/sozialhelden for /migrat*/i …
  7 journal dir(s), 81 markdown file(s), 139 matching line(s).

  ~/code/sozialhelden/apps/transit/journal/days/2026/06/2026-06-30.md  (10)
    L25: `payload migrate:create` crashes with an ENOENT `node:crypto` error.
    L69: (`DRIZZLE_PUSH`), 186 statements of FK/index drift vs config — `migrate:create`
    …

─── summary ──────────────────────────────────────────────────────
  ✗ 1 structural issue(s) found — see sections above.
```

### `propose` — what could be migrated (summary, no SQL)

A non-interactive key-diff between the snapshot and the live code, grouped by kind. Prints the drift
banner first when the snapshot is desynced (so you don't trust the numbers below a broken baseline).

```bash
pnpm migrate:tool propose
pnpm migrate:tool propose --kind table --include bar_chart   # focus the summary
```

```text
snapshot: 20260506_162956_add_dimension_combinations.json
proposed changes: 3 new (1 tables, 2 enums), 0 removed

NEW TABLES (generate with: --table <pattern>)
  + pages_blocks_bar_chart  [wheelmap.pages_blocks_bar_chart]

NEW ENUMS
  + enum_pages_blocks_bar_chart_orientation
  + enum_pages_blocks_bar_chart_color
```

### `generate` — write a self-contained migration for selected tables

Selects snapshot table keys by `--table` **regex**, expands the selection to its **FK-dependency
closure** (a selected table drags in any parent table it references that isn't already in the
snapshot), computes the **pruned additive diff**, writes `<timestamp>_<name>.ts` (with `up`/`down`),
registers it in `index.ts`, and advances the snapshot. Use `--dry-run` to preview.

```bash
pnpm migrate:tool generate --name add_bar_chart --table pages_blocks_bar_chart --dry-run
pnpm migrate:tool generate --name add_bar_chart --table pages_blocks_bar_chart
```

```text
matched snapshot table keys:
  • wheelmap.pages_blocks_bar_chart

up: 9 statement(s)  down: 4 statement(s)

written:
  migration: src/migrations/20260701_101500_add_bar_chart.ts
  registered: src/migrations/index.ts
  snapshot:   src/migrations/20260701_101500_add_bar_chart_snapshot.json

Next: apply with  PAYLOAD_DB_PUSH=false pnpm payload migrate
```

`--kind enum|table|index|constraint|sequence|schema|view` filters the emitted statements by kind
(e.g. `--kind table --kind enum` to omit indexes). Dropping kinds can make a migration inapplicable —
the tool warns when it prunes.

### `create-snapshot` — rebuild the baseline from the live schema

Fixes a **stale** snapshot. Captures the full current code schema as a fresh baseline, narrating the
counts, the desync it resolves, and which code tables are created by no migration (folding them in
assumes the DB already has them via `db push`). Writes a new timestamped snapshot by default;
`--in-place` overwrites the current latest snapshot file (keeping its filename + chain id).

```bash
pnpm migrate:tool create-snapshot --dry-run     # preview, touch nothing
pnpm migrate:tool create-snapshot --in-place    # overwrite the stale baseline
```

```text
create-snapshot — rebuild the baseline from the live code schema

  live schema captured:  114 tables, 74 enums, 0 schema(s)
  migration chain scanned: 5 files → 46 tables, 40 enums
  previous snapshot:     20260506_162956_add_dimension_combinations.json

  This rebuild RESOLVES the following desync:
  ✗ CRITICAL — the migrations CREATE these, but the snapshot is MISSING them.
    tables (10): payload_folders, scoring_dimension_dag_nodes, scoring_osm_tags, …

✓ overwrote in place: src/migrations/20260506_162956_add_dimension_combinations.json
  (114 tables / 74 enums, keyed wheelmap.*)
```

> **Note:** snapshots are tool-only bookkeeping. `payload migrate` runs `index.ts`, **not** the
> `.json` — so rebuilding a snapshot has **zero DB/runtime effect** and is fully git-reversible.

### `refresh-snapshot` — fold "DB already has it" tables into the snapshot

For the localization/push case: aligns the snapshot for tables the DB already has (so they stop
showing as pending), while **keeping** genuinely-missing tables as a real diff. `--probe-db` uses
`DATABASE_URL` to split the two; without a reachable DB it refuses to guess.

```bash
DATABASE_URL=postgres://… pnpm migrate:tool refresh-snapshot --probe-db
```

### `diff-statements` — debug

Dumps the raw `up` SQL for the selected tables (no files written).

```bash
pnpm migrate:tool diff-statements --table pages_blocks_bar_chart
```

---

## Typical workflows

**New block/collection → one migration**

```bash
pnpm generate:types                                             # regenerate the schema module
pnpm migrate:tool propose                                       # confirm what's new
pnpm migrate:tool generate --name add_x --table x --dry-run     # preview
pnpm migrate:tool generate --name add_x --table x               # write it
PAYLOAD_DB_PUSH=false pnpm payload migrate                      # apply to a disposable DB
```

**Inherited a project whose snapshot has drifted**

```bash
pnpm migrate:tool doctor                       # see stale vs orphan vs push-created
pnpm migrate:tool create-snapshot --in-place   # rebuild the baseline (fixes "stale")
pnpm migrate:tool doctor                        # orphans remain → reconcile the migration
```

---

## Design notes & limitations

- **Bare-name normalization.** Diffs compare table/enum names with the `<schema>.` prefix stripped,
  so a legacy `public.*` snapshot and a `wheelmap.*` code schema aren't seen as entirely different.
- **Additive only.** `generate` handles new tables/enums/indexes/FKs. Renames and destructive
  changes are out of scope for v1 (they'd reintroduce the rename prompt) — handle those by hand.
- **`up()`-only scan.** The migration scanner reads each migration's `up()` body only; scanning the
  whole file would cancel every `CREATE` against its mirrored `down()` `DROP`.
- **Public API only.** No dependency on unexported drizzle-kit internals — just `generateDrizzleJson`
  and `generateMigration`, so it tracks the app's pinned drizzle-kit exactly.

## Layout

```
migrate-tool/src/
  cli.ts              parseArgs entry → command dispatch (+ self-documenting usage)
  config.ts           resolve app paths from CWD/flags
  schema-source.ts    load the app's generated schema; build the current snapshot
  snapshot.ts         read/merge/write drizzle snapshot JSON
  migration-scan.ts   scan migration up() SQL → net created tables/enums
  snapshot-drift.ts   classify snapshot ↔ migration ↔ code drift (stale/orphan/push-created)
  journal-scan.ts     grep SozialHelden journals for migration notes
  changes.ts diff.ts filter.ts emit.ts   key-diff, pruned diff + FK closure, kind filter, file writer
  commands/           doctor · propose · generate · create-snapshot · refresh-snapshot
```
