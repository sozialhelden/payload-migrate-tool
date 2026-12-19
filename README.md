# `@sozialhelden/payload-migrate-tool`

This tool writes Payload CMS and Drizzle migrations without ever asking you a question, and it comes with a `doctor` command that checks how healthy your migrations are. It works out the schema diff as plain data, so there's no terminal UI and no prompts. It shows you where your snapshot and your migrations have drifted apart, and it generates self-contained migrations in chunks you choose, by table name or by kind. That makes it usable in CI, from coding agents and in projects whose snapshot is out of date.

## Why this exists

`payload migrate:create` doesn't work when nobody is sitting at a terminal:

- It runs an interactive prompt from drizzle-kit. Whenever something was created and something else deleted, it asks whether that was a rename, and without a TTY the process just hangs. There's no `--yes` or `--non-interactive` flag (see the feature request `payloadcms/payload#14941`).
- Those prompts live inside drizzle-kit, not Payload, so no Payload flag gets you past them.
- On older Node versions it crashes right away with an `ENOENT node:crypto` error.
- If the committed snapshot is older than your config changes, for example after adding localization or keeping the schema in sync with `db push`, the diff it proposes is huge and wrong. It will want to rename half your schema.

This tool avoids all of that and only uses drizzle-kit's public API, `generateDrizzleJson` and `generateMigration`. It never touches unexported internals.

### The trick that makes it work

`generateMigration(prev, cur)` only prompts when it can't tell whether something was created and deleted or renamed. For a diff that only adds things and removes nothing, it returns clean SQL without needing a TTY. So `generate` builds a trimmed pair of snapshots, the previous one plus only the tables you picked, and diffs those. Because that diff can only ever add things, there's never a prompt.

## Three views of the schema

Every command compares three views of your schema, and knowing them makes the output much easier to read:

- The migration chain is what `payload migrate` builds on a fresh database. The tool reads it from the `up()` SQL of each `src/migrations/*.ts` file.
- The snapshot is what the tool diffs against. It's the newest `src/migrations/*.json` file.
- The live code is what Payload currently defines, read from `src/payload-generated-schema.ts`.

In a healthy repository, the snapshot matches what the migrations produce, and the code equals the snapshot plus whatever changes are still pending. If someone edits a snapshot by hand or keeps the database in sync with `db push`, the three drift apart, and migrating a fresh database then fails with "already exists" or "does not exist" errors. The tool sorts that drift into three kinds:

- A stale snapshot is missing something that both the migrations and the code have. Rebuilding the baseline fixes it.
- An orphan migration creates something that neither the snapshot nor the code has any more, usually a table that has since been dropped or renamed. Rebuilding can't fix that. You need to adjust the migration SQL or bring the collection back.
- A push-created entry is in the snapshot, but no migration creates it. That's expected in a project synced with `db push`, so it's only reported for your information.

## Setup

Install the tool together with its peer dependencies `drizzle-kit` and `tsx` as development dependencies of your Payload app:

```sh
pnpm add --save-dev @sozialhelden/payload-migrate-tool drizzle-kit tsx
```

The package ships a compiled CLI. Its small [`bin.js`](bin.js) registers tsx first, because the tool imports your app's generated schema at runtime, and that's a TypeScript module such as `src/payload-generated-schema.ts`, which plain `node` can't load. So your app also needs a generated schema module, which you get from `pnpm generate:types` or Payload's Drizzle code generation.

Run `pnpm exec payload-migrate-tool --help` from your app's root to see the usage. For the shorter commands below, add a script to your `package.json`:

```jsonc
"scripts": {
  "migrate:tool": "payload-migrate-tool"
}
```

Then run it as `pnpm migrate:tool <command>`. Without a command, or with `--help` or `help`, it prints its usage.

## Commands

```text
payload-migrate-tool doctor           [--journals-root <path>] [--skip-journals]
payload-migrate-tool propose          [--kind <k>...] [--include <re>] [--exclude <re>]
payload-migrate-tool generate         --name <n> --table <re>... [--kind <k>...] [--dry-run]
payload-migrate-tool create-snapshot  [--name <n>] [--in-place] [--dry-run]
payload-migrate-tool refresh-snapshot [--probe-db]
payload-migrate-tool diff-statements  --table <re>...
```

Every command also accepts `--migrations-dir <path>` (default `./src/migrations`), `--schema-module <path>` (default `./src/payload-generated-schema`) and `--schema <name>` to filter by database schema, for example `wheelmap`.

### Tables managed outside Payload

Some apps create tables with their own SQL, for caches, queues or materialized results, and keep them out of Payload's schema on purpose. The migration chain creates those tables, but the code and the snapshot don't have them, so the drift check would report each one as an orphan migration. List them in your app's `package.json` and the drift checks and `propose` leave them out:

```jsonc
"payload-migrate-tool": {
  "externalTables": ["^cache_", "^score_refresh_queue$"]
}
```

Each entry is a regular expression matched against the bare table name, without the schema. For a one-off run, `--external <re>` adds a pattern on the command line, and you can repeat it. `doctor` tells you how many tables it left out, so a pattern that matches too much doesn't go unnoticed.

The drift check reads table and enum names straight from the migration SQL. A name built at runtime, such as `CREATE TYPE ${enumName(prefix, field)}`, can't be read that way, so `doctor` lists the migrations that contain such statements instead of guessing. A runtime schema with a literal name, like `${schema}."pages"`, works fine.

### `doctor` checks the health of your migrations

`doctor` runs the drift analysis, checks that every migration file is registered in `index.ts` and lists the snapshots. It also searches all `journal/` directories under the project for Markdown lines that mention migrations, so earlier decisions and known problems show up in the same place.

```bash
pnpm migrate:tool doctor
pnpm migrate:tool doctor --skip-journals               # structural checks only
pnpm migrate:tool doctor --journals-root ~/other/repo  # scan a different tree
```

```text
payload-migrate-tool doctor
  migrations dir: ~/code/wheelmap/src/migrations
  schema module:  ~/code/wheelmap/src/payload-generated-schema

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
  scanning markdown in journal/ dirs under ~/code/wheelmap for /migrat*/i …
  1 journal dir(s), 12 markdown file(s), 3 matching line(s).

  ~/code/wheelmap/journal/days/2026/06/2026-06-30.md  (3)
    L25: `payload migrate:create` crashes with an ENOENT `node:crypto` error.
    …

─── summary ──────────────────────────────────────────────────────
  ✗ 1 structural issue(s) found — see sections above.
```

### `propose` summarises what could be migrated

`propose` compares the snapshot with the live code without any prompts and groups the differences by kind. It doesn't print SQL. If the snapshot is out of sync, it shows the drift warning first, so you know not to trust the numbers that follow.

```bash
pnpm migrate:tool propose
pnpm migrate:tool propose --kind table --include bar_chart   # narrow down the summary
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

### `generate` writes a migration for the tables you pick

`generate` picks snapshot tables whose keys match your `--table` regular expression. It then adds every parent table they reference through a foreign key that isn't in the snapshot yet. From that, it computes the trimmed, add-only diff, writes `<timestamp>_<name>.ts` with `up` and `down`, registers it in `index.ts` and moves the snapshot forward. Add `--dry-run` to see what would happen first.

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

With `--kind enum|table|index|constraint|sequence|schema|view`, you can limit the statements to certain kinds. `--kind table --kind enum` leaves out indexes, for example. Leaving kinds out can produce a migration that doesn't apply cleanly, and the tool warns you whenever it drops something.

### `create-snapshot` rebuilds the baseline from the live schema

`create-snapshot` fixes a stale snapshot by capturing the whole current schema from the code as a fresh baseline. Along the way it tells you the counts, which drift the rebuild resolves and which tables in the code aren't created by any migration. Folding those in assumes your database already has them from `db push`. By default it writes a new snapshot with a timestamp. `--in-place` overwrites the latest snapshot file instead and keeps its file name and chain ID.

```bash
pnpm migrate:tool create-snapshot --dry-run     # preview, change nothing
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

Snapshots are only bookkeeping for this tool. `payload migrate` runs `index.ts` and never reads the `.json` files, so rebuilding a snapshot doesn't change your database or your running app, and you can always undo it with Git.

### `refresh-snapshot` adds tables the database already has

This one is for projects that used localization or `db push`. It updates the snapshot for tables that already exist in the database, so they stop showing up as pending, and keeps the tables that are really missing as a proper diff. `--probe-db` uses `DATABASE_URL` to tell the two apart. If it can't reach a database, it refuses to guess.

```bash
DATABASE_URL=postgres://… pnpm migrate:tool refresh-snapshot --probe-db
```

### `diff-statements` helps with debugging

`diff-statements` prints the raw `up` SQL for the tables you pick and doesn't write any files.

```bash
pnpm migrate:tool diff-statements --table pages_blocks_bar_chart
```

## Typical workflows

When you've added a new block or collection, you usually want one migration for it:

```bash
pnpm generate:types                                             # regenerate the schema module
pnpm migrate:tool propose                                       # confirm what's new
pnpm migrate:tool generate --name add_x --table x --dry-run     # preview
pnpm migrate:tool generate --name add_x --table x               # write it
PAYLOAD_DB_PUSH=false pnpm payload migrate                      # apply it to a throwaway database
```

When you've inherited a project whose snapshot has drifted, start with a diagnosis:

```bash
pnpm migrate:tool doctor                       # tell stale, orphan and push-created apart
pnpm migrate:tool create-snapshot --in-place   # rebuild the baseline, which fixes "stale"
pnpm migrate:tool doctor                       # any orphans left need a fix in the migration
```

## Design notes and limitations

- Diffs compare table and enum names without their `<schema>.` prefix, so an old `public.*` snapshot and a `wheelmap.*` schema in the code aren't treated as completely different.
- `generate` only adds things: new tables, enums, indexes and foreign keys. Renames and destructive changes would bring the rename prompt back, so they're out of scope for now and need to be written by hand.
- The migration scanner only reads the `up()` body of each migration. If it read the whole file, every `CREATE` would cancel out against the matching `DROP` in `down()`.
- The tool depends only on drizzle-kit's public `generateDrizzleJson` and `generateMigration`, so it always behaves like the drizzle-kit version your app pins.

## Development

You need Node.js 20 or newer and pnpm. Install the dependencies with `pnpm install`, then run `pnpm typecheck`, `pnpm test` and `pnpm build`. The source is organised like this:

```text
src/
  cli.ts              parseArgs entry → command dispatch (+ self-documenting usage)
  config.ts           resolve app paths from CWD/flags
  schema-source.ts    load the app's generated schema; build the current snapshot
  snapshot.ts         read/merge/write drizzle snapshot JSON
  migration-scan.ts   scan migration up() SQL → net created tables/enums
  snapshot-drift.ts   classify snapshot ↔ migration ↔ code drift (stale/orphan/push-created)
  journal-scan.ts     find journal/ dirs and grep their markdown for migration notes
  changes.ts diff.ts filter.ts emit.ts   key-diff, pruned diff + FK closure, kind filter, file writer
  commands/           doctor · propose · generate · create-snapshot · refresh-snapshot
```

## License

MIT, see [LICENSE](LICENSE). Made by [Sozialhelden e.V.](https://sozialhelden.de) for [Wheelmap](https://wheelmap.org).
