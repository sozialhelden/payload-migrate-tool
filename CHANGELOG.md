# @sozialhelden/payload-migrate-tool

## 0.3.0

### Minor Changes

- Tables an app manages with its own SQL can be listed under `payload-migrate-tool.externalTables` in its `package.json`, or passed with `--external <re>`. The drift checks and `propose` leave them out, and `doctor` says how many it skipped.
- The migration scan follows CREATE and DROP statements in source order and reads names behind a runtime schema, like `${schema}."pages"`. Statements whose name is computed at runtime are listed by `doctor` instead of showing up as blank entries.

## 0.2.0

### Minor Changes

- First public release on npmjs.org, now in its own repository. The README explains setup from npm and reads more plainly.

## 0.2.0-next.0

### Minor Changes

- 9f25533: Non-interactive, chunked Payload/Drizzle migration generator — diff as data, generate migrations in selectable chunks via CLI args.
