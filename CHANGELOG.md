# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

Versioning: bug fixes bump the patch, new tools/capabilities bump the minor. While the package is 0.x, a rename or a changed tool surface also bumps the minor, and the section starts with **Breaking**.

## 0.51.1

- Permissions tab: the two buttons became one **All permissions** checkbox per environment. Checked means every capability, unchecked means none, and a partial grant shows the mixed state. It still only edits the draft until "Save permissions".

## 0.51.0

The settings page now follows DSH's language from the first paint, and one click can grant every capability for an environment.

- The page no longer waits for the `locale` service to learn the language: it reads `<html lang>` (then `navigator.language`) at load time, so it starts Chinese when DSH is Chinese instead of rendering English until a callback fires.
- The en/zh dictionaries are fetched once at load — the Host returns both regardless of the requested language — and again whenever the service or the `locale/change` event says the language changed. The translation no longer depends on a single injection surviving.
- Permissions tab: each environment gets **Select all** and **Clear all**. They edit the draft only; nothing is saved until "Save permissions". Both keep the existing meaning of an empty array ("this environment grants nothing"), and a hint states how many high-risk capabilities the selection includes.
- New labels are in both dictionaries; no new capability and no backend change.

## 0.50.0

New `d365_plugin_write`: replace the DLL of an existing plug-in assembly, and nothing else.

- New tool with `plan-update-assembly` plus `list` / `execute` / `cancel`. The plan carries the DLL's base64 content, SHA-256, size and version; `execute` sends exactly what was shown on the confirmation card.
- The assembly must already exist. A missing one is refused (`assembly-not-found`) with a pointer to manual registration — this tool never creates assemblies, types, steps or images. Managed assemblies (`assembly-managed`) and ambiguous names are refused.
- Only `PATCH pluginassemblies(<id>)` with `content` (and `version` when planned). Type and step counts are read before and after and reported unchanged; nothing is published and no backup is kept.
- New capability `plugin.write`, disabled by default and re-checked at execute.
- DLL source: a local DLL the user names, or one built from local source; without either, registration stays manual.

## 0.49.0

`d365_metadata_write` can add existing components to an unmanaged solution, additively.

- New action `plan-add-solution-components`: pass the target `solution` and an explicit `components` list (`componentType`, `objectId`, optional `name`). The plan shows what will be added and why anything was skipped.
- Only unmanaged targets: a managed solution is refused while planning. Entries already in the solution, duplicated in the request, or whose managed flag reads as true are skipped with a reason.
- Execution sends `AddSolutionComponent` with `AddRequiredComponents: false` and `DoNotIncludeSubcomponents: true`; nothing is removed from any solution and no dependency is pulled in silently. A failed item does not stop the rest and is listed in the result.
- New capability `solution.component.add`, disabled by default and re-checked at execute. A plan is capped at 200 components.

## 0.48.1

The troubleshooting skill now makes the DLL-source decision explicit instead of decompiling by default.

- When traces, registration facts and a reproduced message cannot explain a failure, the skill stops and asks the user to choose: A remote Git source, B local source, C decompile — in that order.
- Decompiling is only allowed after the user picks C; it prefers an already-installed `ilspycmd`/`ikdasm`, never downloads a decompiler, never runs the DLL, records the version and SHA-256, and deletes the artifacts when done.
- A version mismatch in A or B goes back to the user; it does not silently become C.
- The troubleshooting guide in both languages mirrors the rule, and a test locks the A → B → C order in the skill text.

## 0.48.0

`d365_data_write` can stage a batch and write it with one approval instead of one card per record.

- New actions `plan-batch` and `execute`. `plan-batch` validates the records, resolves the table, checks update ids and saves an inert plan; `execute` re-checks the plan's environment URL and `data.write`, then shows a single confirmation card before writing.
- One approval covers at most 1000 records, in one environment and one table. Larger jobs must be split into 1000-row batches; past 10000 rows the error recommends Dataverse import or the data migration wizard, while still allowing the split-and-approve route.
- Update ids are checked in bulk with `data.read` at plan time; ids missing from the target are marked and skipped at execute, not allowed to fail the whole batch.
- Plans live under `.d365/data-batches` with an execution lock. `onError` is `abort` (default) or `continue`; a failed link marks that record partial instead of hiding it. Audit records id, action and field names only, never values.
- No new capability: staging reads with `data.read` when there are updates, executing needs `data.write`, and a session with no question surface fails with `approval-required` instead of running silently.

## 0.47.1

`d365_metadata` refused an `entity` on resources that need one to build their URL.

- `attributes`, `keys`, `one_to_many_relationships` and `many_to_many_relationships` are entity-scoped: the table name is part of the path (`EntityDefinitions(LogicalName='…')/Attributes`), not a `$filter`. The guard that rejects a pointless `entity` only looked at `entityFilter`, so these four resources threw `entity-unsupported` when given an entity and `missing-entity` when not — neither call could ever succeed.
- The guard now also accepts `entityScoped`, so the four resources work again; resources that would silently ignore an entity still refuse it.
- `buildRequest` is exported for regression tests; the new `test/metadata.test.js` covers the four scoped resources, the missing-entity case, the entity-ignored case and a keyed attribute read.

## 0.47.0

Many-to-many links can now be written directly, and a migration no longer leaves them behind without a word.

- `d365_data_write` accepts `relationships: [{ relationship, action, targetEntity, targetId }]`. The relationship may be the schema name or the source navigation property; the record is written first and the links follow through `POST …/$ref` (associate) or `DELETE …/$ref?$id=…` (disassociate). Existing links and already-absent links are counted as skips; a failed link reports `relationship-partial` with the written id and each failure, so a partial result never reads as success.
- `d365_data_sync` gains `includeRelationships: ask | include | exclude` (default `ask`) and `maxAssociations` (default 1000). `plan` finds the N:N relationships that touch the selected records and the included child tables, reads their existing links, and asks whether to recreate them; a session with no question surface fails with `approval-required` instead of skipping.
- Links are resolved against the target by the same GUID first, then by an exact unique name. Unresolved links are listed and skipped, or refuse the whole plan under `onMissingLookup: fail` before anything is written. Associations run only after every record is written, use the shared id map, and are reported per association; records are never rolled back and links are never removed.
- The plan, confirmation card and run report state the link decision (included / pending / excluded / none), the counts, and any failures; a plan whose link question is unanswered is refused by `execute` (`relationships-undecided`).
- No new capability: `data.read` and `data.write` keep their meaning; resolving a relationship name is a metadata read and needs `metadata.read`.

## 0.46.0

`d365_data_sync` no longer migrates a parent row and silently leaves its children behind.

- `plan` detects 1:N child tables that reference the selected rows and **asks** whether to include them (`includeChildren: ask`, the default) instead of quietly copying only the table named in the request. The question lists each child table, its referencing column and the row count. `include` takes all of them, `exclude` records the exclusion in the plan. A session with no question surface fails with `approval-required`; it never falls back to skipping.
- Included children become part of the same plan and run parent-first, up to `childDepth` (default 5, the user's ceiling) and `maxChildRecords` (default 1000). The depth is a maximum: the walk stops at the first level with no rows. Exceeding the row cap refuses the plan (`child-record-limit`) instead of truncating it.
- Child rows bind their parent through the source-GUID → target-GUID map, so `keepGuid: false` works without manual reference patching; cross-entity deferred lookups are resolved before each child table runs.
- `activityparty`, `ownerid` and audit/queue tables are skipped as children, and a child table missing from the target is not offered.
- A plan whose child question was never answered is refused by `execute` (`children-undecided`), so a half-migration cannot happen by accident. The confirmation card and run report list the child tables and their per-table counts.

## 0.45.0

Plug-in contract checks: less noise from platform assemblies, scoped and cached reads, duplicate-step detection.

- `d365_contract` now skips Microsoft platform assemblies by default. They are recognised by a managed assembly whose publisher prefix is `Microsoft` (`isPlatform`), so `includeManaged` no longer has to be turned off to keep 800+ platform rows out of the findings. `includeManaged` now defaults to true; `includePlatform: true` opts back in to platform version drift.
- A new `plugin-step-duplicate` warning reports the same handler, message, stage, mode and rank registered more than once per environment, which means the step runs twice. Every finding now carries its `assembly`, and the drift output starts with a per-assembly summary table (assembly, missing types, missing steps, duplicate steps) before the detail list.
- Scoped reads: `assemblies` limits the comparison to named upstream assemblies and reads only those names downstream; `publishers` limits it by publisher unique name or customization prefix. Types and steps are read with batched OR filters rather than the whole table, and `rank`/`name` are selected so duplicates can be detected.
- Plug-in contract facts are cached for 5 minutes under `.d365/cache/<env>/contract-facts.json`; `refresh: true` bypasses the cache. Forms, web resources and site maps are always read live. The cache is served only when `metadata.read` is granted, so revoking the capability also stops cached facts.
- `indexContract` merges duplicate plug-in types instead of overwriting them, which removes the phantom "step missing" findings left by import intermediates.

## 0.44.2

Documentation refresh; no tool, capability or wire-behaviour change.

- Positioning is now "delivery toolkit for Dynamics 365 CE / Dataverse: development, pre-deployment checks, controlled changes and troubleshooting", with a role/benefit table on both READMEs. "Deployment assistant" overstated the kit: it assesses migration risk but does not import or export solutions.
- Both READMEs now list all 19 tools' capabilities (19 capabilities, including `solution.create/update`, `customapi.create/update`, `workflow.write`, `role.admin`, `message.invoke`), the solution-binding rule, all three bundled skills, and three new scenarios: create a solution, create a Custom API, deactivate then rename a classic workflow.
- Install examples are truthful about what is published: npm still serves 0.38.1, and Git installs use `#main` (currently 0.44.2) because the publish workflow is a no-op until `NPM_TRUSTED_PUBLISHING` or `NPM_TOKEN` exists. The same correction is in `INSTALL*.md` and `docs/*/installation.md`.
- Architecture notes list the newer modules (`permission.js`, `confirm.js`, `customapi-actions.js`, `workflow-actions.js`) and the current module count.

## 0.44.1

- Writes no longer fail with `ctx.get is not a function` in sessions that do not inject the question service, such as a session with approval prompts disabled. The tools now receive a context that inherits the host context instead of a spread copy that dropped `get`, `effect` and `inject`.
- A missing or interrupted confirmation card is reported as `approval-required` with a clear "nothing was written" hint. It is never treated as permission to proceed, and it never falls back to executing the write.
- A permission refusal now also states what staying unticked costs: the request changed nothing and later calls with the same missing grant keep failing.
- No change to the permission model itself: the D365 Toolbox → Permissions page remains the only way to grant a capability, and this session approval setting cannot replace a capability.

## 0.44.0

Custom APIs can now be created and updated from `d365_metadata_write`, without the maker portal.

- New `plan-create-custom-api`: one deep insert into `customapis` with request parameters (`CustomAPIRequestParameters`) and response properties (`CustomAPIResponseProperties`). The name must use the target solution publisher's prefix, checked before anything is written.
- New `plan-update-custom-api`: changes the display name, description, privacy, execute privilege and plug-in type, and adds or re-describes parameters. Binding, function flag, processing step type, bound table and existing parameter types are immutable on the platform; they are refused while planning instead of failing mid-write.
- New capabilities `customapi.create` (`POST customapis`) and `customapi.update` (`PATCH customapis`), both disabled by default and re-checked at execute.
- Custom API components are attached to the selected unmanaged solution with the `MSCRM.SolutionUniqueName` header; no publish is issued.
- Deleting a Custom API or a parameter is not supported yet.

## 0.43.1

- A metadata plan whose comparison finds nothing to change no longer requires `solutionUniqueName` and is not carried into any solution. Only a plan that really writes something must be bound to the user's solution.

## 0.43.0

**Breaking** — every metadata plan must now name a solution, and the tool no longer assumes the configured default.

- `d365_metadata_write` refuses a metadata plan without `solutionUniqueName` (`solution-required`). The error asks the agent to get the solution from the user: the configured default, another existing solution, or one created first with `plan-create-solution`.
- Plans record the solution, show it in the plan text and in the confirmation card, and `execute` re-checks that it still exists and is unmanaged.
- The `solutionUniqueName` description, docs and the `d365-changes` skill now state that the value must be chosen by the user in the conversation; the settings default is only a suggestion to ask about, never applied silently.

## 0.42.0

Classic workflows can now be renamed, activated or deactivated, and their custom actions invoked, without touching XAML.

- New `d365_workflow_write` (the 19th tool) with `plan-update`, `plan-setstate` and `plan-invoke-action`, plus `list` / `execute` / `cancel`. It works on classic `workflow` rows (categories 0-3): renaming or re-describing requires an unmanaged, inactive definition; activate/deactivate patches the `type=2` activation row and deliberately ignores `ismanaged`; invoking an action reuses the `d365_invoke` path rules and needs `message.invoke` + `data.write`.
- New capability `workflow.write` (`PATCH workflows`), off by default, re-checked when the plan executes.
- A workflow plan is not followed by a publish: the rows take effect on their own, and a publish would wake the whole organization.
- XAML, scope and mode remain designer work; cloning, structural edits and running a workflow are out of scope for now.

## 0.41.0

Solutions can now be created and updated from `d365_metadata_write`, as the first step of the "every metadata change names its solution" work.

- New actions `plan-create-solution` (uniquename, friendly name, version, description, publisher) and `plan-update-solution` (only fields that actually differ). Both use the existing plan / confirmation / change-ledger path, so `execute` still asks in the chat before writing.
- Only unmanaged solutions are written: a managed name is refused while planning, before any request. Creating requires an existing publisher, and the new solution is bound to it with `publisherid@odata.bind`.
- New capabilities `solution.create` (`POST solutions`) and `solution.update` (`PATCH solutions(id)`), both off by default and re-checked at execute time.
- Validation happens at plan time: `invalid-solution-name`, `invalid-solution-version` (`1.0.0.0` shape), `publisher-required`, `unknown-publisher`, `solution-exists`, `unknown-solution`. Updating with no differences plans nothing.
- Solution delete is deliberately absent for now; classic workflow write and the mandatory solution binding for every metadata plan come later.

## 0.40.0

Delivery rules ship as a bundled skill instead of being re-explained in every session.

- New `skills/d365-delivery/SKILL.md`, registered beside the other two: requirement work starts with a written plan (goal, change surface, risk, verification) and waits for confirmation before any edit; files over 100KB — Dataverse web resources in particular — are patched in place with their encoding, BOM and line endings preserved instead of being rewritten whole by text commands; designs prefer Microsoft out-of-box capabilities and must say why OOB is not enough.
- `lib/skill.js` registers the third skill; the surface test now expects three.

## 0.39.0

A refused D365 call now reads as "a person has to grant this", not as a transient failure — and the route around it is closed.

**The permission configuration is the only way in**

- Every denial from `lib/client.js` (metadata read, business-data read, write, `role.admin`, `message.invoke`) and from the tools that gate a plan now carries `permission: { environment, capability }` and the matching error code. The pre-token gates already existed; the refusal now states what is missing and where it is granted.
- `lib/permission.js` renders one block: required capability with its settings label, the environment, "stopped before acquiring a token, nothing was sent", and "ask the user to tick it under D365 Toolbox → Permissions". `d365_metadata`, `d365_data`, `d365_flows`, `d365_layers`, `d365_refs`, `d365_diagnose`, `d365_snapshot`, `d365_envs` show that block instead of a generic per-environment failure. The hint in `error.message` repeats the no-bypass rule.
- `d365_envs check` and `d365_envs list/check` no longer report a revoked `metadata.read` as an unreachable environment.

**No hand-rolled way around it**

- The plugin adds a system-prompt section (`d365-kit.permissions`): all D365 access goes through the `d365_*` tools, a missing grant is resolved by the user, never by acquiring a token or calling the API directly.
- A `ctx.tools.guard()` refuses shell, script, and web calls aimed at `login.microsoftonline.com`, `login.windows.net`, `Get-AzAccessToken`, `az account get-access-token`, `*.crm*.dynamics.com`, or `dynamics.com/api/data` before dispatch (`direct-access-blocked`), so the model cannot route around a missing grant with `pwsh`, `bash`, `node`, or `web_fetch`.
- `docs/en|zh/permissions.md` and the bundled skills state the same rule; settings-page hints now say "ask the user to tick …" rather than "enable …".

## 0.38.1

Only pushes to `main` publish now. `npm publish` sets the `latest` dist-tag, so pushing an older `v*` tag after a newer release moved `latest` backwards — pushing `v0.36.0` and `v0.37.1` alongside `main` left `latest` on `0.37.1` while `0.38.0` sat published-but-unreachable.

- The publish steps require `refs/heads/main` (or a manual dispatch). A tag push still checks that the tag matches `package.json` and that the files parse, then reports whether the version is on the registry instead of publishing it.
- `README` / `INSTALL` / installation docs describe the same rule: tags are for marking a release, `main` is what publishes.

## 0.38.0

Tool output is no longer hard-coded Chinese, and the write paths stopped trusting the plan file they read a moment ago.

**English output by default, Chinese when asked for**

- Every message a tool prints — table headers, status lines, hints, notes, error text — now comes from `locale/<language>/` (`runtime.json`, `settings.json`, `reports.json`, `client.json`). `lib/i18n.js` resolves the active language per tool call through `AsyncLocalStorage`, so two environments or two conversations can run in different languages without crossing.
- The default is English; the settings page and `state.locale` decide the rest. Tool descriptions are English too, which is what the model routes on.
- Errors carry an `i18nKey` and are rendered through the same table (`localizeError`), so a failure reads in the same language as the report that triggered it.

**A plan cannot be executed twice, or against a different organization**

- `d365_data_sync execute` now takes a `.lock` next to the plan (`claimMigrationPlan` / `releaseMigrationPlan`). A second window gets `plan-busy` instead of writing the same rows twice.
- The plan is re-read **after** the confirmation card and must still be `pending`; the status write is conditional (`pending → running`), so a plan that was cancelled or already executed in another window cannot start.
- Both the source and target URLs are compared against the plan (`environment-changed`). Editing `d365.config.json` to point at another org between review and execute now refuses instead of writing into whatever is configured now.
- A failure before the rows are reached no longer moves the plan to `failed`; only a plan actually marked `running` is failed.

**Fewer ways for a migration to look right and be wrong**

- When records in one batch reference each other, the batch now runs sequentially. Writing them concurrently could bind a child to a parent that had not been created yet, and the run report would still say "0 failed".
- Owner matching collects every candidate and treats more than one match as `ambiguous` instead of taking the first row.
- `onMissingLookup: "null"` really writes `null` (both on create and in the deferred pass) instead of leaving the column unset.
- Batch updates check `IsValidForUpdate`, not `IsValidForCreate`; a create-only field is now refused up front rather than 400 per row.

**Requests stay on the host they were configured for**

- `@odata.nextLink` must stay on the configured origin and path — a page link pointing elsewhere is refused (`unsafe-next-link`).
- GitLab reads are pinned to the configured HTTPS origin; cross-host merge-request links and redirects are refused, because the token travels in a header.
- Authentication failures keep their own message and hint instead of being rewrapped as "network error".
- Retry waits honor an HTTP-date `Retry-After`, add jitter, and abort with the caller's signal.

**Diagnostics that stop overstating themselves**

- `d365_diagnose perf-*` ignores rows without a duration and drops the `NaN` buckets they used to create.
- `trace-stages` handles both `Time Stamp:` lines and a bare clock, day rollovers by date, and millisecond fractions of any length.
- Multi-environment comparisons say which environments were truncated or failed instead of printing "no differences" over an incomplete read.
- `d365_data group` says when the group list was cut at the row limit.

**Smaller**

- `d365_code_check` caps files, findings and questions per report with an explicit "... N more" line, so a large MR no longer produces a wall of text.
- `d365_reports view` matches across chunk boundaries in large artifacts, so a `match` near a 256 KB boundary is found.
- Trace redaction masks quoted values (`"Password": "..."`) as well as unquoted ones.
- `d365_flows show` by name refuses when two flows share the name and points at `flowId`.
- View layout edits handle non-self-closing `<cell>` elements, and switch `default` branches appear in a flow's step list.
- Fixed a missing dictionary key (`csharp.assemblyMissingCandidates`) that printed the raw key in the "no such assembly" finding.

## 0.37.1

A correctness pass over 0.37.0's own surface: one of its changes would have made four tools fail outright, and its "no stale tool name" test was looking in the wrong place.

**A rejected query option no longer kills `$top`-intolerant endpoints**
- 0.37.0 stopped dropping `$orderby` / `$select` when Dataverse answers "the query parameter is not supported" — right, because dropping them answers a different question. But it also stopped dropping `$top`, and `EntityDefinitions` / `RelationshipDefinitions` / `GlobalOptionSetDefinitions` reject `$top` unconditionally. `d365_data`, `d365_data_sync`, `d365_code_check` and `d365_snapshot` (whose default resource is `entities`) would have failed on contact.
- Now one retry drops only `$top` — the page size, which cannot change which rows exist — and reports it; a second rejection still surfaces as `unsupported-query-option` with the remaining options named. The four definition reads also ask without `$top` up front, so the retry is not spent on every call.

**Multi-environment reports keep environment order**
- Dropping the sequential loop for `mapEnvironments` made five tools append sections in completion order (`d365_data`, `d365_flows`, `d365_refs`, `d365_diagnose` trace actions, `d365_diagnose` perf actions). The summary could list `sit` above `dev` simply because `sit` answered faster.
- Each worker now writes its own slot; the report is in the order you asked for. `d365_layers`, `d365_metadata` and `d365_snapshot` already returned values instead of appending.

**`d365_diagnose` stopped naming deleted tools**
- Its empty-window hints still said "look at the `插件跟踪` column of `d365_health`" and "use `d365_trace action=stages`" — both tools no longer exist. They now point at `action=health` and `action=trace-stages`, i.e. the same tool the message comes from.

**Tests that can see the problem**
- The removed-tool-name test walked only the repository root (`readdir`, non-recursive), so `lib/` was never checked — which is how the stale hint above shipped. It now walks `lib/`, `skills/`, `docs/`, `locale/` and `test/`, strips comments (migration notes are allowed to say `(was d365_health)`), and skips the changelogs.
- The skill test checked only each skill's `description`; it now checks the body, where the tool names actually are.
- The query-option test expected a single attempt; it now asserts the retry drops `$top` and keeps `$filter` / `$orderby` / `$select`.

**Locale files stop drifting**
- `locale/en.json` and `locale/zh.json` still listed `d365_configure` and `d365_health` and were missing five shipped tools. They now carry exactly the 18 registered names. (Nothing imports these files; they ship as data.)

**Smaller**
- `d365_data` `count` / `group` do not write an artifact when the answer is short, so the docs no longer promise a file path for every result.
- `d365_code_check` reads `EntityDefinitions` without `$top`; it used to swallow the rejection and report "could not read the table list".

## 0.37.0

Eighteen tools instead of twenty-one, and every description now says what it is *not* for. This release renames and merges tool names, so check anything that hard-codes them (agent presets, saved prompts, your own notes).

**Breaking: renames and merges**

| 0.36.1 | 0.37.0 |
| --- | --- |
| `d365_write` | `d365_metadata_write` |
| `d365_sync` | `d365_snapshot` |
| `d365_access` | `d365_roles` |
| `d365_configure` | `d365_envs` (`action: save` / `remove`; the old `check: true` boolean is `action: check`) |
| `d365_trace` | `d365_diagnose` with `action: trace-list` / `trace-get` / `trace-summary` / `trace-stages` |
| `d365_perf` | `d365_diagnose` with `action: perf-hotspots` / `perf-slowest` / `perf-trend` |
| `d365_health` | `d365_diagnose` with `action: health` |

There are no aliases: an old name is a "tool not found", not a nudge. The merges were chosen where the tools read the same rows — `d365_diagnose` is three views of `plugintracelog`, and the environment registry was split over two tools that wrote the same file.

**Each description ends by naming its neighbour**
- The last sentence of every tool description says where the *other* tool is better: "only metadata; for records use `d365_data_write` (one) or `d365_data_sync` (batch)", "compares local snapshots — take `d365_snapshot` first".
- Action enums are spelled out on the `action` parameter itself, not only in the prose (nine `plan-*` actions were previously described as "plan-*").
- Parameter descriptions are one clause each and carry the rule — range, enum, default, which action it applies to — instead of implementation notes. The descriptions that were in English are in Chinese like the rest.
- What it costs: the whole descriptor (names, descriptions, parameter schemas, output schemas) went from 34.2k characters for 21 tools to 31.6k for 18 — 7.4% smaller, about 900 tokens less on every request that carries the tool list. Parameter text shrank 8.1%; description text is flat, because the routing sentences cost roughly what the removed duplicated sentences were worth.

**Two skills instead of one**
- `d365-troubleshooting` (existing) now uses the new names and actions, and covers `d365_code_check` and the `perf-*` ladder.
- `d365-changes` (new) is the other half: read → plan → confirm → execute, which capabilities are off by default, which operations are irreversible, and why "no blockers" from `d365_migrate` / `d365_code_check` is not a green light.
- Both ship with the package and are registered by the plugin; installing the bundle is enough.

**Tests**
- `npm test` runs `node --test test/` — 22 tests over the plan store (claim lock, single execution, ledger filtering), the shared rules (`recordKey`, `ownerLookup`, `keyedRows`, `compareVersion`, `writeTotals`), and the tool surface itself (18 unique names, every description and parameter described, permission sentences present, locale key parity, both skills load, no source file still names a removed tool).

## 0.36.1

A review of the whole kit, read tool by tool. Three patterns repeat: a write could run without being the plan that was approved, a partial answer could look like a complete one, and a truncation could be read as a fact.

**Writes**
- **A plan executes once, and only if it is still the plan that was approved.** `d365_metadata_write` (and the settings page) now claim the plan with an exclusive lock file before the first call, re-read it from disk, and refuse unless it is still `pending`, still points at the same environment URL, and its operations still pass the capability check — derived from the operation types, not from the `capability` field the plan file carries. Cancelling a plan from the settings page while its card is open now does nothing on approval; before, the card ran the operations it still remembered.
- **The ledger says what was about to happen, not only what happened.** The intent row is written before the first write and the same file is rewritten with the outcome, so a crash mid-plan leaves a `running` row instead of nothing.
- **`d365_roles` can execute at all.** It read the permission policy from the config object, so the lookup silently fell back to the defaults and "Security role" always read as *not granted*. A plan that partly failed is also kept now, instead of being deleted with its failures.
- Security-role plans run only from their own card: the settings page refuses them (the card is where the role, the principal and the privileges are written out), and `d365_metadata_write` refuses to dispatch role operations.
- Approval cards sanitize operation summaries — a label containing newlines could otherwise add lines that looked like extra operations.
- The settings-page write header is described for what it is: a cross-site guard. A local program running as the same user can send it, and the docs no longer claim it proves a person clicked; the plan file, the lock and the execution-time permission check are what constrain a write.

**"Not checked" is no longer reported as "fine"**
- `d365_diff`: a row is added/removed only when the other side was **complete** for that resource. Truncated snapshots, per-entity failures and unreadable files now produce `未确认` rows with the reason, and rows are matched on `name` plus the scope column (`objecttypecode` for forms, `returnedtypecode` for views, `primaryentity` elsewhere) — two forms with the same name used to collapse into one row.
- `d365_snapshot`: an explicit `keep` is honored (the retention policy used to re-trim to `snapshotKeep`, silently discarding snapshots the call was asked to keep); attribute pages read `hasMore`, so a capped attribute list is marked; per-table resources are fetched per table instead of building `LogicalName='undefined'`; the manifest lists only files that were written.
- `d365_migrate`: the verdict is `无法下结论` when any component could not be checked (unmapped layer type, missing name, failed probe), with a `未能核对的组件` section naming them. `d365_code_check`: a C# diff without a class declaration is no longer silently skipped, steps are matched with their message and table (the `$select` fallback used to drop both), attribute lookups that fail count as "unknown → confirm by hand" rather than "missing", assembly versions compare numerically, `+++i;` is no longer eaten as a diff header, `<formLibraries>` is read as a binding, and a diff that could not be downloaded is listed as unverified rather than as "no metadata problems".
- Contract drift compares steps per message, stage, mode **and table**; a missing table is no longer satisfied by any table's step.

**Data migration**
- **Lookups that point at rows the same plan creates are written after the batch**, not reported as "missing" and blocked. References that still cannot be resolved fail their row instead of writing a half-bound record.
- A `fetchXml` plan derives its columns from the fetch (it used to write only what happened to be in the fetch), and a row without its primary id fails loudly (`missing-id`) instead of producing `accountid eq undefined`.
- Write totals no longer go negative; a `since` without an offset means local time (and says so); owner mapping looks teams up by name, using email only when the value looks like an address; a record id must be a GUID or `字段='值'` — a bare quoted alternate key is rejected.

**Fewer silent truncations**
- `d365_trace`: redaction also covers SQL `Password=`, `<Password>` and bare `key=value`, and the output says `样本 N / 共 M` instead of presenting the sample as the window.
- `d365_health`: the failure list pages up to 500 and the indicator shows `10+`; `d365_reports view` streams artifacts larger than 8 MiB instead of parsing a 1 GB JSON into memory.
- Cleanup deletes the `.json` and `.md` of a report together (it deleted one and orphaned the other), and snapshot directories without a readable manifest are pruned after a 10-minute grace period; `d365_perf` only reads a clock stamp at the start of a line; `d365_flows` understands the bare-definition `clientdata` shape.
- Artifacts written in the same millisecond no longer overwrite each other.
- Settings: an environment URL must be an origin (no `/main.aspx?appid=…`, no `/api/data/v9.2`, no query string), saves are serialized through one lock so two tabs cannot drop each other's environments, and the secrets file is created with mode `0600` rather than chmod'ed afterwards.

**Permissions and UI**
- `d365_invoke` validates the message, entity set, record id and GET parameter names; a POST now needs `message.invoke` **and** `data.write` (a `message.invoke` grant used to replace the data-write floor for any POST).
- Settings page: errors show the hint that came with them, a failed poll backs off instead of stopping, only `pending` plans offer Execute, deletions and layer removals are marked unrecoverable, timestamps are formatted, every environment key is validated before saving, and Discard cannot be clicked twice.

Behavior changes worth noting: `d365_data id` no longer accepts a bare quoted alternate key (`'contoso_001'`); `d365_snapshot keep` overrides the retention count; `d365_diff` rows can now be `未确认`; security-role plans execute only from the chat card.

## 0.36.0

New `d365_perf` and `d365_trace action=stages`: troubleshooting grows from "what is the structure" to "where did the time go". Tool count 20 → 21.

A real investigation (an upload that had become slow; about two thirds of 75 minutes went into hand-built scaffolding and 12 one-off scripts) did not show a broken tool. It showed that the kit could not explain duration — every answer needed trace logs read by hand and percentiles computed in a scratch script.

- `d365_perf` (`hotspots` / `slowest` / `trend`): reads `performanceexecutionduration` from `plugintracelogs` and aggregates count, total, p50/p95 and max locally. `hotspots` sorts by total (answering "where did the time go"), `slowest` lists individual calls with their `trace` id, `trend` buckets by hour or day. Every answer states the window, the sample size (capped at 5000) and the trace level — when tracing is off or "exceptions only", successful calls are simply not logged and the distribution only covers what was recorded.
- `d365_trace action=stages`: reads one trace's message block and uses the plug-in's own timestamps (`Time Stamp:- 11/16/2026 06:10:25` or `06:10:25.123`) to compute the gap between adjacent marks, then names the widest one. With fewer than two timestamps it says so instead of printing an empty table.
- Neither adds a permission: traces still count as business data and need "Read business data" (`data.read`).

## 0.35.1

The parts of the same write-up that map straight onto code: one failing environment must not destroy the whole query, and a short result can still be too wide to read.

- **Per-environment isolation**: `d365_metadata`, `d365_data`, `d365_trace`, `d365_refs` and `d365_flows` used to fail as a whole when one environment threw (only `d365_layers` was isolated). The failing environment now reports "query failed" with the reason, the others still answer, and cross-environment comparison only uses the successful ones.
- **Wide cells no longer fall between the cracks**: `INLINE_ROWS` is 12 and cells are cut at 40 characters, while artifacts were only written when rows exceeded 12 or `save: true` — so "two rows, one of them a formxml" was neither inlined nor saved. A wide cell now forces the artifact and prints "truncated here, full value in the file".
- **`entity` is no longer silently ignored**: passing it to a resource that is not per-table (`plugin_steps`) now raises `entity-unsupported` and names the resources that do take it.
- **Counts no longer pretend to be exact**: `d365_data count` is exact through `$apply=aggregate`; only the `$count` fallback can hit the 5000 cap, and that result is now marked. `d365_health` follows the same rule and shows `—` with the reason instead of reporting 0 when it cannot count reliably.
- **`d365_trace get` keeps both ends of the message block**: it used to keep only the first 4000 characters while Dataverse retains the last 10240, cutting both ends. Now it is head 1200 + tail 2400 with the omitted length stated, and `get` no longer spends an extra request on the organization's trace level.
- **`traceId` / `flowId` are validated as GUIDs**: a correlation id or a record id now raises `bad-id` and says what to pass instead.
- **`d365_refs` counts steps across all types** (it still lists only the first 12 types, but the total is complete), and `d365_health` no longer fetches `RetrieveVersion` twice.

## 0.35.0

New `d365_roles`: the whole "role → privilege → table × depth" chain, readable and changeable. Tool count 19 → 20.

- Four reads: `roles` (grouped by name — the same role exists once per business unit), `who-has-role` (direct holders and people who inherit it through a team, listed separately), `user-roles` (a user's direct and inherited roles), `role-privileges` (tables × eight rights, each cell a depth word: User / Business unit / Business unit and below / Organization).
- Four write plans: `plan-assign-role` / `plan-remove-role` / `plan-add-privileges` / `plan-remove-privileges`. Writes stay two-phase: the plan lands in `.d365/pending-writes/`, `execute` checks the capability, asks on a confirmation card, and records the result in `.d365/changes/`.
- New capability `role.admin` (group "Security role", **off by default**). This is a privilege change: one mistake can open data to people who should not see it, so there is no "bulk by filter" mode — you name the role and the principal explicitly.
- Access rights are bit flags, not 1..8 ordinals (measured: `prvReadAccount`=1, `prvWriteAccount`=2, `prvAppendAccount`=4, `prvAppendToAccount`=16, `prvCreateAccount`=32, `prvDeleteAccount`=65536, `prvShareAccount`=262144, `prvAssignAccount`=524288). The old mapping would have shown "create" as "read".
- Entity set names are resolved per environment: `roleprivileges` is actually `roleprivilegescollection`, `privilege` is `privileges`, `privilegeobjecttypecodes` is `privilegeobjecttypecodesset`. No more guessing — the tool reads `EntitySetName` from `EntityDefinitions` and caches it.
- A privilege that covers several tables is listed against all of them (`prvReadAccount` covers `account` and `customeraddress`), instead of keeping only the last one.
- Fixed the 2000-row cap in `role-privileges`: System Administrator has 17816 privilege records; reading only the first 2000 showed "1994 privileges, 0 tables matched".

## 0.34.5

An outside review (looking for users who hold two particular roles) turned up the same class of problem several times: when the tool was **wrong**, it did not fail — it quietly changed the question.

- A wrong attribute name in `$filter` is no longer treated as a `$select` problem. Previously any `0x80060888` triggered a walk down `$select` → `$orderby` → no `$select` at all, so you could get a 200 whose columns were not the ones you asked for, or a retry loop that ended in an error unrelated to the cause. Now a column is dropped only when that name really is in `$select` and is absent from `$filter`/`$orderby`; otherwise it fails as `unknown-property` and says whether it is casing, a lookup (`_<field>_value`) or a missing cast. The degradation ladder (`$top`/`$orderby`/`$select`) now runs only when the service actually says a query parameter is unsupported.
- A lookup in `select` silently came back as an empty column (`businessunitid` empty, the value only in `_businessunitid_value`). The column is now switched to `_businessunitid_value` with a note under the table; a column that genuinely does not exist is named — "`x` was not returned: that name cannot be selected (or its casing is wrong), this is not an empty field".
- `d365_data sample` no longer sends its own `$top` (which defeated the paging probe and made `hasMore` always false), says "(more rows exist, the sample shows only the first few)" when there are, and no longer renders `@odata.etag` as a column header.
- Every per-environment heading now carries "N requests / seconds", so a query slowed down by fallback retries is visible at a glance.
- The definition endpoints (`EntityDefinitions` / `RelationshipDefinitions` / `GlobalOptionSetDefinitions`) no longer get a `$top` they are going to reject: one wasted request per query before, now a clean metadata read is a single request. Dropped columns are named too.
- The `0x80060888` hint was rewritten: it used to promise that the tool would drop columns and retry, which cannot help when the name is in `$filter`.

## 0.34.4

Publishing is now part of the repository: `.github/workflows/publish.yml` publishes to npm whenever the pushed `package.json` version is not on the registry yet.

- Idempotent by design — pushing `main` again without a version bump exits green and touches nothing, so "just push" is safe; a `v*` tag is optional and only validated against `package.json`;
- `node --check` runs before the publish, because a published npm version cannot be withdrawn or overwritten;
- Authentication is opt-in: npm trusted publishing (OIDC, `id-token: write`, `--provenance`) through the `NPM_TRUSTED_PUBLISHING` variable, or a granular `NPM_TOKEN` secret; with neither configured the job prints a notice instead of failing;
- The install docs no longer claim that pushing a tag is what publishes.
- `0.34.2` never shipped: an earlier manual attempt had already put that exact version in the registry's stage queue, and publishing it again is refused with `E409 Cannot publish over previously staged version "0.34.2"`.
- `0.34.3` was published by CI but only into that same stage queue, because the trusted publisher allowed stage publishing but not direct publishing; `npm publish` exits 0 when it stages, so the run looked green. It went live later, when direct publishing was enabled. `0.34.4` is the first version published directly, with nobody approving it by hand.

## 0.34.1

`d365_flows show` now prints the trigger's condition. This is also the first version published to the npm registry (`install_bundle target="dsh-d365-kit@0.34.1"`), and the install page no longer lies about the tool count (`15` / `16 个` → 19).

- It only decoded `subscriptionRequest/filteringattributes` (which columns are watched) and skipped `subscriptionRequest/filterexpression` (the actual condition), so the most important filter — "when a record is created and `statuscode eq 1 and msdyn_activitytype eq 419550000`" — was missing;
- Of the 401 flows in UAT, more than twenty carry a `filterexpression`, e.g. the four `and` conditions on `Contoso Evaluation Flow` and `msdyn_processedstage eq null and msdyn_opportunitypayload ne null` on `Contoso Insights Flow`.

## 0.34.0

New tool `d365_flows`: look at Power Automate cloud flows.

A cloud flow is a `workflow` row with `category = 5` in Dataverse — same table as classic workflows, same permissions, same authentication. No new permission gate, and no Power Automate API permission.

- **`list`** — the catalog (name, state, owner, managed, modified) with an optional `filter`; owner names are resolved in batches from `systemusers`/`teams` (`ownerid` is a polymorphic lookup, so `$expand` is rejected by the service);
- **`show`** — one flow's skeleton: the trigger (including detail such as "when a record is created or updated, scope: organization, filtering columns: …"), action count, tables it touches, connectors, connection references, and the first 40 actions with their nesting path (`(else)`, `(caseName)` mark branches);
- **`refs`** — which flows touch a table. A match on the trigger or any action lists a row: `account` matches 6 of the 274 flows in DEV, `opportunity` 11. The output states "scanned N of M", so a scan cut short by `scanLimit` is never reported as "nothing found";
- **The trap we hit**: `refs` first sent an explicit `$top: 50`. Dataverse treats an explicit `$top` as the total, returns exactly that many rows and no `@odata.nextLink`, so "scanned 50" looked like "scanned everything, nothing matches". It now leaves `$top` to the paging probe;
- **Why `primaryentity` is `none`**: a cloud flow is not bound to one table. The table names live inside each action's parameters in `clientdata`, which is what `refs` parses — and why `d365_metadata resource=workflows` cannot answer "who touches this table";
- **Run history is not here**: which run failed, which action stalled, how long it took only exists on the Power Automate service (separate audience, `Flow.Read.All`). This tool covers the definition layer, and the docs say so;
- Flows outside a solution are included too (they sit in the default solution, `ismanaged = false`).

## 0.33.2

Documentation: a "which tool for which question" table at the top of the tool reference and of the troubleshooting skill.

- **`docs/en/tools.md` / `docs/zh/tools.md` open with a routing table** — sixteen questions, the tool that answers each, and the one people reach for by mistake (change a field on many records → `d365_data_sync plan-update`, not `d365_data_write`; "why is this column not on the form" → `d365_refs` + `d365_layers`, not `attributes`; "what differs between two environments" → `d365_snapshot` + `d365_diff`, not two queries by eye);
- **The troubleshooting skill carries the same table**, so the routing is loaded with the skill rather than looked up;
- The read/write convention now also lists `d365_invoke` (POST) as a call that changes the environment and needs approval.

## 0.33.1

The rest of the self-audit's medium findings — each one a smaller version of the same theme: a plausible answer that the data did not support.

- **`d365_layers solution=` filtered after paging.** A component with more layers than `top` (default 500) could report "this solution has no layer" for a layer that exists just outside the page. The filter is now part of `$filter`, so the server filters before the page is cut (verified against UAT: `solution: "Active"` returns exactly the one Active layer of `contoso_taxcategoryos`);
- **`d365_diff` on `solution_components` compared GUIDs minted per organization**, so a DEV↔Build comparison reported 227k added and 218k removed. The resource is compared by counting rows per `componenttype`, and the report says so. The same DEV↔Build comparison now reads "0 added / 0 removed / 362 changed" at count level;
- **`d365_migrate` listed the imported solution itself and the `Active` pseudo-solution** under "solutions whose layers will be shadowed". Neither loses anything: the imported one replaces those layers, `Active` is not a solution;
- **`d365_code_check`'s uncertain-match branch was unreachable**: a near-miss assembly name returned `assembly: null`, so it was reported as "no such assembly" and the "confirm the mapping" question never fired. A single near miss is now checked with a person; several stay unresolved and are listed;
- **The HTTP timeout stopped at the response headers.** `timedFetch` cleared its timer as soon as `fetch` resolved, so a server that sends headers and then stalls the body hung past the timeout (`response.text()` was outside it). The timer now stays armed until the body is consumed, and a stalled body is reported as a network error;
- **`d365_reports` counted report *files*.** Every analysis writes a `.json` + `.md` pair, so `reportKeep: 20` kept ten reports, and enforcing retention right after a write could delete a pair's sibling. Pairs count as one entry and are deleted together;
- **Option-set plans ignored `language`**: `plan-add-options` / `plan-relabel` always wrote `languageCode: 1033`, and `UpdateOptionValue` sent `MergeLabels: false`, replacing every language's label with the English one. The plans honor `language` (verified: `language: 2052` lands as `languageCode: 2052`) and updating a label now merges into the requested language only.

## 0.33.0

A self-audit of every module (47 under `lib/`, `index.js` and the 1.7k-line `client.js`) turned up a dozen bugs that each produced a confidently wrong answer rather than an error. This release fixes them.

- **Revoking everything in the permissions page did nothing.** Saving dropped an environment whose boxes were all cleared, and a missing entry means "default grants", i.e. metadata reads back on. Empty arrays are now stored, and the page re-reads the policy after saving instead of trusting its own draft;
- **Saving the settings page could erase an environment's credentials source.** The page has no inputs for `tenantIdEnv` / `clientIdEnv` / `note`, and the server treated every omitted field as "delete". The client now round-trips them and the server only touches fields present in the request;
- **The environment-save endpoint had no same-origin guard.** Every other write route requires the `x-d365-meta-write` header; the one that writes URLs and client secrets did not. The page now sends it and the route checks it;
- **The execute confirmation card printed the opposite of what would happen**: `keep GUID`, `keep created time` and `suppress duplicate detection` rendered as "no" because the card was built from the four overridable keys only, while execution merged them from the plan. It now starts from the plan's full option set;
- **The first bulk update would PATCH every record and then fail** writing its own run file (the runs directory was created by the migration path only), so the plan was marked failed and the caller was told nothing was written. It also counts a failed back-reference PATCH as a failed row instead of hiding it, and `onMissingLookup: "fail"` finally refuses: "has an unresolved reference" used to be computed as a function of that same policy, so the guard never fired;
- **Bulk updates accept any spelling of a column** and normalized the field list but not the values, so the preview printed `undefined` and the PATCH sent a key the plan never showed. Values are keyed by the canonical logical name;
- **`update-attribute` / `delete-attribute` / `update-entity` ignored `solutionHint`**: the operations were built without `solutionUniqueName`, so with a default solution configured the change landed in the default layer. The view-column planner now also rejects a non-identifier column name and no longer lets `$&` in the layout be expanded by `String.replace`;
- **`d365_data` interpolated the entity name into `$filter` unescaped** (with `odataString` imported but unused): a quote in the name got a 400 that was reported as "no such entity", and a crafted name could widen the filter. It now rejects anything outside a logical-name shape;
- **`d365_health` reported `0 failures` when it was not allowed to look.** Every job query was `catch(() => null)` then `?? 0`, so a missing `data.read`/403 read as a clean bill of health — on the tool you run when something is wrong. The columns now show `—` with a line saying why;
- **`d365_trace` masked credentials only in `get`**: `list` and `summary` wrote the raw `exceptiondetails` into the artifact and the transcript. All three actions mask now;
- **`d365_snapshot` offered per-entity resources with no entity parameter** (`attributes`, `keys`, `*_relationships`) and built `LogicalName='undefined'`; they are skipped with a note under issues. `d365_contract` now counts expired waivers, and `handler-missing` findings are de-duplicated per environment instead of only being reported for the first one;
- Settings/config JSON is written through a temp file whose name now carries a random suffix: two concurrent saves in one process shared `${path}.tmp-${pid}` and could rename each other's half-written bytes into place.

## 0.32.1

The previous version shipped the skill but told you to copy it into `~/.dsh/skills/` by hand — installing the bundle did not put it there, which is the same as not shipping it. The plugin now registers it itself.

- New `lib/skill.js`: reads the bundled `skills/d365-troubleshooting/SKILL.md`, parses its front matter and hands it to the Host `skills` registry (`source: "bundled"`, both invocation policies true). Registration is late-bound through `ctx.inject(["skills"], …)`: a Host without that service skips it silently and keeps just the tools;
- So after `install_bundle` the skill is in the catalog already, and the agent routes to it by description — nobody has to invoke it by name;
- Disabling or removing the plugin withdraws the registration (it leaves the catalog with the plugin), so there is no leftover skill after an uninstall;
- The INSTALL sections in both languages changed from "copy it" to "it is already there; edit the copy inside the package". `files` in `package.json` already covers `skills/**`, so the published tarball carries it.

## 0.32.0

A skill, not another tool: the toolkit could already read traces, but the ordering was nowhere written down.

- Ships `skills/d365-troubleshooting/SKILL.md` — an agent skill for a plug-in failure: confirm the environment, the `data.read` grant and the trace level first; check async jobs before blaming a plug-in; collapse hundreds of failures into signatures with `d365_trace summary`; pull one full call with `get`; verify where the step is actually registered (message / stage / mode / filtering attributes); reproduce with `d365_invoke`;
- It also carries the error-code table (`0x80048d19` payload shape, `0x80040216` missing record, `0x80040333` duplicate detection, `0x80044150` concurrency, `0x80048423` managed component, `0x8004a0f6` state transition, `0x80060888` unsupported property) and the three traps that cost real time: a successful trace stores an empty string, `$count` caps at 5000, and metadata reads versus business-data reads are two different switches;
- Install copies it to `~/.dsh/skills/d365-troubleshooting/` (see INSTALL). It is plain Markdown, meant to be edited per environment.

## 0.31.0

Bulk edits: change fields on many existing records inside one environment, with the same dry-run-then-approve shape as migration.

- `d365_data_sync` gains `action=plan-update`: one environment, an explicit `ids` list (deduplicated, at most 1000) and a `values` map of attribute → new value. The plan reads the current values, previews **before → after** for the first rows, lists ids that do not exist, and asks you to confirm scope, fields and bypass;
- `filter` and `fetchXml` are refused on purpose: rewriting a batch selected by query has no undo key. Resolve ids with `d365_data action=query` first, then pass them in;
- Scalar columns only — a lookup in `values` is rejected with `lookup-unsupported`, because a lookup has to bind by navigation property name (`d365_data_write` handles that case for a single record);
- Execution keeps the guarantees of the migration path: `plan-update` needs `data.read`, `execute` needs `data.write` and a human approval on the card, writes run at bounded concurrency with `MSCRM.BypassCustomPluginExecution` by default, and a per-id run log lands in `.d365/data-sync/runs`. It updates only, never deletes.

## 0.30.0

This release is about "looking at the scene": read one record, call one message, read the plug-in trace log.

- New tool `d365_trace` (reads the plug-in trace log): `list` shows recent failures, `get` prints one trace's full exception and message block, and `summary` groups by plug-in type + message + entity + the first line of the exception — three hundred failures usually collapse to a handful of signatures, and the same signature means the same bug recurring. Failures only by default; this also fixed a real problem: **a successful trace stores an empty string, not null**, so filtering on `exceptiondetails ne null` alone listed clean runs as failures (measured on sit over 168 hours: 300 records / 25 signatures collapsed to 104 / 7);
- `d365_trace` masks the credentials plug-ins write into the message block (`ClientSecret` inside `secureConfig`, `Authorization: Bearer …`), showing `***` in both the output and the artifact and saying how many values it masked. Traces count as business data and need "Read business data";
- New tool `d365_invoke` (calls one action / function): returns the HTTP status and response body, and **a failed call does not throw** — it hands back the status, Dataverse error code and body verbatim, which is the useful part when reproducing a problem. The capability follows the method: a `GET` function needs "Read business data", a `POST` action needs "Call messages" (`message.invoke`, off by default, confirmed in the chat every time);
- `d365_data` gains `action=query`: your own columns, sort, `$expand`, and one record by primary key (quoted alternate keys included), with headings that distinguish "all N rows", "N of M shown" and "there may be more". Before this it was count/group/sample only, so looking at specific rows meant hand-writing OData outside the tool.

## 0.29.0

This one fixes the ways the toolkit could mislead you while "looking at structure": dropped error codes, silently truncated lists, unreadable derived columns, and artifacts you could not read back.

- Fixed: `D365Error` keeps the Dataverse error code and response body. `0x80048d19` used to survive only inside a Chinese one-liner, where it could neither be copied nor searched; errors now carry `errorCode` and `body`, and the message appends what that code means and what to do next (`0x80048d19` payload shape, `0x80060888` unsupported property or query parameter, `0x80040333` duplicate detection, `0x80044150` concurrency conflict, and so on);
- `d365_metadata` gains a `step_images` resource (plug-in step registration images: image type, alias, attributes) and `plugin_steps` now expands the plug-in type and message name by default — a step's `name` is often blank, so the digest could not tell you which step it was;
- List resources (`plugin_steps`, `plugin_types`, `step_images`, `attributes`) default to 1000 rows instead of 200. A mature organization has 5000+ `sdkmessageprocessingsteps` in practice; 200 rows sorted by name makes the step you want look absent;
- A truncated result now reads "N shown / M total" (`M` from the server's `$count`, which itself caps at 5000 and is shown as ≥5000) instead of a vague "there is more";
- `d365_metadata` supports keyed attribute reads cast to a derived type (`attribute` + `cast`): `DefaultValue`, `OptionSet`, `Targets` are not on the `AttributeMetadata` base type, and selecting them used to return 400;
- An explicit `select` now also decides which columns the digest table shows (it used to always render the resource's default columns, hiding the `DefaultValue` you asked for);
- `d365_health` adds a plug-in trace column (organization `plugintracelogsetting`: off / exception only / all). The most common reason a trace is missing is that it is off, and that was previously invisible;
- `d365_reports` gains `action=view`: read an artifact back through a line window, with `match` filtering, `offset`/`limit` paging, `wrap`, and JSON indented by default; only files under `.d365` are readable, and an absolute path pointing elsewhere is refused. Before this, a 500 KB result was "a file name and a size", which is the same as not saved.

## 0.28.1

Migrations bind lookups by their real navigation property name, and the settings page follows the DSH language again.

- Fixed: `d365_data_sync` used to build `@odata.bind` keys from the attribute's logical name, while the Web API keys them by the relationship's **navigation property** name. Custom relationships often differ (`contoso_approverid` binds as `contoso_ApproverId`, `contoso_geographicunitid` as `contoso_GeographicUnitId`), so those fields failed every row with `0x80048d19 … An undeclared property` while the preview looked clean. Each entity now reads a logical-name → navigation-name map from `RelationshipDefinitions` and writes by that name; the plan lists the fields where the two differ, and falls back to the logical name (saying so under "notes") when the map cannot be read;
- Fixed: plans saved by older versions carry no such map, so `execute` now rejects them with `stale-plan` and asks for a fresh `plan` instead of repeating the old failure;
- Write requests now send `content-type: application/json; charset=utf-8`, so non-ASCII values no longer depend on the server guessing the encoding;
- Fixed: the settings page read `ctx.get('locale')` once inside `apply`, so a locale service that arrived later was never seen and the page stayed English. It now uses `ctx.inject(['locale'])` to wait for the service and pushes language changes to already-mounted pages; the dictionaries are registered in one `register('d365-meta', DICT)` call.

## 0.28.0

Removing an unmanaged layer now works for every component type, not just tables and columns.

- `d365_metadata_write plan-remove-layer` accepts all eleven `componentType` values (`Entity`, `Attribute`, `OptionSet`, `SavedQuery`, `Workflow`, `SystemForm`, `WebResource`, `PluginType`, `PluginAssembly`, `SdkMessageProcessingStep`, `CustomAPI`); the numeric `ComponentType` each one sends to `RemoveActiveCustomizations` comes from the `solutioncomponent.componenttype` picklist read from the live service, not from guesswork (CustomAPI carries its table's object type code, 10519);
- The plan now renders the whole layer stack before the operation and names what takes over after removal, so the destructive step is reviewable without opening the JSON;
- Publish scope after removal follows the component: a table or column publishes that table, a form or view publishes its owning table, an option set publishes that option set, and everything else publishes the whole environment — an unknown or unowned component falls back to a full publish rather than a wrong narrowed one;
- Fixed: a form that belongs to no table made Dataverse answer `objecttypecode` with the literal `none`, which the publish step would have passed on as a table name; it now reads as "no narrowed scope".

## 0.27.0

Global option sets got their layers, the layer output says what `Active` means, and a token is fetched once instead of once per request.

- `d365_layers` accepts `componentType: OptionSet`: it resolves the global option set through `GlobalOptionSetDefinitions(Name='…')` → `MetadataId`, then queries the layer table with `msdyn_solutioncomponentname = 'OptionSet'`. Local option sets live with their column, so those are still inspected via `componentType: Attribute` plus `entity`;
- Layer rows now label the unmanaged layer as `Active (unmanaged)` and each environment ends with a sentence saying whether its top layer is unmanaged or whether the environment has no unmanaged layer at all; an Active layer's timestamp reads "not recorded" (`msdyn_overwritetime` is always `1900-01-01` for it, which previously rendered as a fake date);
- `d365_metadata` grew a `name` parameter for `option_sets`: one keyed request instead of pulling all 987 definitions, with 404 reported as "this environment has no global option set named X";
- Passing `filter` to `option_sets` is rejected up front (`filter-unsupported`) instead of surfacing the raw `$filter is not supported` failure — the endpoint answers HTTP 405;
- Token acquisition is single-flight: concurrent requests to the same environment now share one token request (measured: 8 parallel calls used to make 8 OAuth requests, now 1), and the refresh skew is 2 minutes instead of 1;
- The `d365_layers` description now lists all eleven supported component types, so a wrong `componentType` no longer needs a failed call to discover.

## 0.26.0

Solution layers are now writable, in exactly one way: remove the unmanaged layer.

- New `d365_metadata_write` action `plan-remove-layer` and capability `layer.remove` ("Remove custom layer", high risk, off by default): it deletes the top-most layer of a table or a column **only when that layer reads `Active`** — the unnamed unmanaged layer — so whatever a solution last shipped becomes active again;
- The plan renders the whole layer stack, the layer being removed and the layer that takes over (or "system definition" when nothing is below); execution goes through the same confirmation card and the same publish step, narrowed to the affected table;
- `RemoveActiveCustomizations` is the only message behind it. A top layer owned by a solution is refused up front (`not-active-layer`): those definitions belong to that solution — remove the component there, or ship a patch that overrides it;
- `DeleteAndPromote` and `RemoveSolutionComponent` are deliberately not implemented;
- The layer helpers (`COMPONENT_TYPES`, `resolveComponentId`, `buildComponentFilter`) moved from `lib/tool-layers.js` to exports so read and write share one resolver;
- `RemoveActiveCustomizations` joined the metadata-write allowlist, so the operation needs `layer.remove` rather than `data.write`.

## 0.25.0

Metadata reads are now a permission of their own, and the Permissions page shows one block per environment instead of one wide table.

- New capability `metadata.read` ("Read metadata"), on by default and listed first in the settings page: turning it off makes tables, fields, forms, views and layers unreadable too, so every request now consults the policy — nothing reaches an environment without passing a gate;
- `lib/client.js` decides in one place: metadata entity sets need `metadata.read` (`metadata-read-forbidden`), every other `GET` needs `data.read` (`data-read-forbidden`), non-`GET` writes need `data.write` (`data-write-forbidden`) — all before a token is acquired;
- The Permissions page renders each environment as its own block separated by a rule, with a `granted/total` summary per environment; the "metadata is always readable" note now appears once above the blocks;
- `write.environments` entries are now three-state: absent = not configured (metadata read on), empty array = everything revoked, a list = exactly those capabilities. Empty arrays were previously dropped on read, which silently re-enabled the default;
- `write.capabilityVersion` (2) tells the loader that an older file's entries predate `metadata.read`; those entries get it added back so behaviour after upgrading is unchanged.

## 0.24.1

The first real write of 550 rows failed in full: every request came back `0x80048d19 … A 'PrimitiveValue' node with non-null value was found when trying to read the value of the property 'contoso_bg'`. Nothing was written, so the same plan was re-run after the fix.

- Lookups are now sent as `@odata.bind` navigation properties — `"contoso_bg@odata.bind": "/contoso_geographicunits(<guid>)"` — instead of a bare GUID in the attribute column, which Dataverse rejects for every lookup;
- `ownerid` is bound the same way, to `/systemusers(...)` or `/teams(...)` depending on what the source owner actually is, and only when the owner is remapped;
- Deferred lookups (their target GUID only known after the parent is created) are dropped from the create body and re-applied by `PATCH`; the previous code only handled plain columns there;
- The offline write-path test now asserts the real shape of the request body instead of `a key exists`, which is why the bare-GUID form passed the earlier test.

## 0.24.0

`d365_data_sync`'s dry run now follows how migration is actually requested: the first real run (SIT → DEV) exposed that a plan could be produced without ever asking about scope.

- The plan states three things and asks for confirmation: **scope** (whole table by default; narrow it with `since` / `filter` / `ids` / `fetchXml` when the volume is large), **fields** (all by default; a list containing the primary key means GUIDs are kept), and **whether to bypass custom plugins** (on by default);
- An omitted scope is no longer an error: it plans the whole table and notes, under "things to note", how many rows were read, whether `maxRecords` was hit, and that the rest is not in this plan;
- The plan gained a "permissions (execute needs)" block — read on source, read on target, write on target — so a missing `data.write` is called out up front instead of surfacing as a refusal at `execute` time;
- Bypass defaults to on (the target's synchronous plugins do not fire, so downstream notifications/integrations are not triggered); `execute` can still pass `bypassPlugins=false` explicitly.

## 0.23.0

New tool: `d365_data_sync`, business-record migration between environments.

- Two-stage: `plan` is a read-only dry run (saved under `.d365/data-sync/plans`), and `execute` writes only after a human approves a confirmation card (runs are logged under `.d365/data-sync/runs`). The plan states volume, the field list, how every lookup resolved, owner mapping, conflicts and whether custom plugins will be bypassed;
- Mirror by default: source GUIDs are kept (`overriddencreatedon` preserves creation time, `MSCRM.SuppressDuplicateDetection` is sent). With `keepGuid: false` the target assigns ids, references inside the batch are remapped in dependency order, and a second `PATCH` pass fills lookups that pointed at a record created later — cycles included;
- Lookups resolve by same GUID in the target first, then by exact primary name; no match is "missing", several are "ambiguous". Polymorphic lookups are resolved to a real table by reading the source first, because `Targets` cannot be selected on the base `AttributeMetadata` (0x80060888) — it is read from `LookupAttributeMetadata` instead;
- The scope must be explicit (`since` / `filter` / `ids` / `fetchXml`, or `mode=all` with `maxRecords`); an unclear scope is an error, never a guess;
- A GUID that already exists in the target is reported, not written; `conflict="overwrite"` turns those into per-row `PATCH`es. Missing references skip the affected rows by default, `null` clears them, `fail` refuses the plan;
- Same two permission gates: `plan` needs `data.read` on both ends, `execute` also needs `data.write` on the target. Creates and updates only — never deletes.

## 0.22.2

Correctness fixes found against a real UAT organization.

- `d365_health` no longer reports Completed async jobs as failures, or Ready jobs as suspended: `asyncoperation` uses `statecode` 0 Ready / 1 Suspended / 3 Completed, and failure is `statuscode 31` (Completed also covers 30 Succeeded and 32 Canceled). On the UAT org "recent failures" dropped from 59,293 to 124 — exactly what `statecode eq 3 and statuscode eq 31` reports — and the failure list no longer contains succeeded jobs (one listed job had 577/577 rows at statuscode 30). Ready jobs get their own "queued" column, and failures carry the real `operationtype`;
- `d365_metadata` resource `workflows` (and `business_rules`) now returns only the definition row (`type eq 1`) by default: Dataverse stores a second, same-named activation row (`type 2`, different `workflowid`) for every process, so each one appeared twice and counts doubled. An explicit `filter` replaces the default instead of ANDing with it (so `type eq 2` works), and `type` is a displayed column;
- `d365_layers` no longer aborts a multi-environment query when one environment lacks the component: a 404 on the keyed metadata lookup means "absent here", it is reported for that environment only, and the other environments still return their layers and take part in the comparison. The call fails only when every environment lacks it;
- artifact paths are absolute (`writeArtifact`), so the path printed in a result can be opened from the session workspace instead of `../../../Documents/...` relative to the plugin's cwd.

## 0.22.1

Packaging for npm.

- `package.json` gains `repository`, `homepage`, `bugs`, `keywords`, `author` and `publishConfig.access: public`, so the package page on npm is not empty;
- the docs now list npm as installation option 1 (`install_bundle target="dsh-d365-kit@<version>"`), with Git and local directory as the fallbacks; `PUBLISH.md` covers `npm publish` for both public npm and an internal registry.

## 0.22.0

Portable configuration.

- The handler check no longer ships with a hard-coded project prefix: `handlerPrefixes` defaults to empty, and the prefixes are inferred from the unmanaged solutions of the source environment (the publisher prefix most of them use, plus `new_`). Partner and sample solutions are filtered out because their minified bundles made every handler look missing;
- the drift report and the tool output show which prefixes were used and where they came from (`config` or `publishers`);
- `d365.config.example.json` gains `handlerPrefixes`.

Verified on a real environment: with the inferred prefixes the handler check produces exactly the same 14 findings as the previously pinned list.

## 0.21.0

Housekeeping release.

- Docs reorganized: the README is now the entry point, with new `docs/` (installation, tool reference, scenarios, permissions, check rules, troubleshooting, architecture) and `examples/`;
- added `CHANGELOG.md` and a root `.gitignore`;
- **every document now exists in English and Chinese**: `README.md` / `README.zh-CN.md`, `INSTALL.md` / `INSTALL.zh-CN.md`, `CHANGELOG.md` / `CHANGELOG.zh-CN.md`, `docs/en/` / `docs/zh/` (same file names), `examples/prompts.en.md` / `examples/prompts.zh-CN.md`, each with a language switch at the top;
- `d365.config.example.json` now covers the permissions, retention policy and GitLab sections;
- added docs and examples to `files` in `package.json`;
- released under the MIT license (`LICENSE`, `"license": "MIT"`).

The code is identical to 0.20.0, with no behavior changes.

## 0.20.0

Renamed to `dsh-d365-kit`.

- the package name, bundle entry id, `name` in `index.js` and module id in `client.js` are all `dsh-d365-kit` now;
  the last two are names reported at runtime, and missing one makes the loader execute the same module twice, which
  raises `duplicate factory registration` and makes the whole settings page disappear;
- settings page title is now "D365 Toolkit", with a description covering the read, write and check capability groups;
- `tools` in `locale/{zh,en}.json` filled out to 15 entries;
- added `INSTALL.md`; the comments in `cordis.patch.yml` are UTF-8 again.

## 0.19.1

Four fixes from a review.

- `/write/cancel` checks plan state: anything not `pending` returns 409, so a plan that is running can no longer be deleted;
- `/write/publish` re-checks write permission and environment idleness, returning 409 when busy instead of the raw 429;
- blocking on file deletion is now reported only when forms really still reference it;
- JS reference analysis split into three groups — field / column / needs human judgement — with missing fields aggregated per field: missing from all forms = blocking, missing from only some = warning.

## 0.19.0

- `executePlan` gained a plan state machine `pending → running → done/failed`, writing `running` before the first write; both the tools and the settings page reject plans that are not `pending`;
- retry policy now differs by method: `GET`/`HEAD` retry on network errors and 5xx, `POST`/`PATCH`/`DELETE` retry only on 429;
- the form Handler check was narrowed: project scripts only, own libraries queried first, a budget of 400 scripts, dropping false positives from 306 to 14;
- `d365_reports` totals now come from disk statistics, and truncation is marked explicitly;
- the health check no longer renders an empty failure reason.

## 0.18.0

Data governance.

- retention policy: snapshots / reports / diffs / query evidence / change records each have a count and a day limit, cleaned up automatically after artifacts are written;
- `d365_reports` gained `cleanup` (dry run by default) and `compact` (squeezes indented JSON onto a single line);
- the settings page gained a "Data" tab: usage, per-category breakdown, dry run and execution, compaction;
- snapshot writes switched to single-line JSON, saving 68 MB across four snapshots as measured;
- fixed a settings-page route that returned a bare 400 on GET because it didn't declare a request body schema.

## 0.17.0

- contract waivers (`waivers.json`, expiry date required) and drift trend (`contract-history.json`);
- contract checks now also cover the Web resources referenced by forms, the sitemap and form Handlers;
- added `d365_health` (suspended/failed jobs, running imports and publishes);
- added `d365_reports` (artifact index);
- warn about rank conflicts when several steps share the same `message|stage`; JS value-reading patterns extended to 9;
- snapshot staleness hints, and "copy permissions to other environments".

## 0.16.0

Contract matrix and drift engine `d365_contract`: assemblies, plugin types, steps (message + stage + mode), option values.

## 0.14.0 – 0.15.0

- `data.write` and `d365_data_write`: create/update business records, requires authorization and a confirmation every time, and the audit log records no values;
- `d365_code_check` gained a C# branch: exact assembly matching, type/step/image/filtering attribute checks, shared projects downgraded to warnings.

## 0.11.0 – 0.13.0

- `d365_code_check`: GitLab MR → Web resource → form field/Handler checks, reporting blocking/warning/manual confirmation;
- the settings page gained a GitLab tab (URL, default project, read-only token, connectivity test);
- `d365_refs`: reverse index for fields / Web resources / assemblies;
- `d365_data`: count / group by / sample, governed by `data.read`.

## 0.7.0 – 0.10.0

- the settings page became six tabs (Environments, Permissions, Plans, Data, GitLab, General), with the language following DSH;
- pre-execution check: refuse writes while the environment is importing/publishing;
- publish only the affected components (`PublishXml` instead of `PublishAllXml`), running in the background and recording the result;
- migration assessment `d365_migrate`: layer shadowing, missing components, lost option values, versions and managed state.

## 0.1.0 – 0.6.0

- metadata queries (19 resource kinds), multi-environment alignment;
- solution layers `d365_layers` (virtual entity, must have component id + type);
- snapshots `d365_snapshot` and diffing `d365_diff` (manifest records completeness, noise filtering);
- environment configuration and the settings page;
- write capabilities: add/update/delete option set values, add/update/delete fields, entity display names, system view columns; plan → human confirmation → execution → audit;
- fixed a batch of real-environment differences: missing `organization` columns, the metadata endpoint not supporting `$top`/`$orderby`, the token cache not being invalidated after switching user, and the layer table requiring a type.
