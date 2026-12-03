# Tool Reference

**English** | [简体中文](../zh/tools.md)

20 tools, all prefixed with `d365_`. Results are "summary + file path": when the body is too long it goes to a file, and the conversation only gets the conclusion and the location. A few short answers skip the file — `d365_data count` / `group`, and lists small enough to fit in the conversation — so there is no artifact to open for those.

Conventions:

- **Environment parameters**: `environment` (single), `environments` (array), `allEnvironments` (all). When omitted, the configured default environment is used.
- **Read vs. write**: only `d365_metadata_write execute`, `d365_workflow_write execute`, `d365_plugin_write execute`, `d365_data_write`, `d365_data_sync execute`, `d365_invoke` (POST) and `d365_roles execute` change an environment, and each must be approved by a human on a confirmation card.
- **Artifacts**: `<workspace>/.d365/`. Paths are returned as **absolute paths** and can be opened directly with the file tools.

## Which tool for which question

| Your question | Use | Not |
| --- | --- | --- |
| What is in this environment, which version | `d365_envs action=check` | Guessing at URLs |
| Which columns does a table have, one column's type/default | `d365_metadata resource=attributes` (use `cast` for derived columns) | `d365_data` |
| Why is this column missing from a form / why did my change not take effect | `d365_refs kind=field` (who uses it) + `d365_layers` (who overrides it) | `attributes` alone |
| Where do two environments differ | `d365_snapshot` both, then `d365_diff` | Querying both and eyeballing |
| Which assembly, type or step is missing in the target | `d365_contract drift` (also older versions, form libraries, sitemap) | Paging 5000 `plugin_steps` |
| Which solutions override this table or option set | `d365_layers` | `d365_metadata solutions` |
| Will importing this solution overwrite someone else's layer | `d365_migrate` | `d365_diff` |
| Copy a batch of records from DEV to SIT | `d365_data_sync plan` → `execute` (keeps GUIDs, resolves lookups, confirmation card) | Hand-copying with `d365_data_write` |
| Change one field on many existing records | `d365_data_sync plan-update` → `execute` | `d365_data_write` (one card per record) |
| Rename, activate or deactivate a classic workflow, or call a custom action | `d365_workflow_write` | `d365_flows` (cloud flows are read-only) |
| Replace a plug-in assembly's DLL (types, steps and images untouched) | `d365_plugin_write` | Decompiling or hand-writing Web API calls |
| Change or create a single record | `d365_data_write` | `d365_metadata_write` |
| Change metadata: add a column, relabel, add an option value, remove a custom layer | `d365_metadata_write` (`plan-*` is read-only, `execute` confirms) | Hand-written Web API |
| What does this record look like, how many are there | `d365_data` (`count` / `group` / `sample` / `query`) | `d365_metadata` |
| A plug-in failed — why | `d365_diagnose action=trace-summary` → `action=trace-get`; run `action=health` first to rule out async jobs | Guessing the error code |
| Why is it slow, where does the time go | `d365_diagnose action=perf-hotspots` (total) → `action=perf-slowest` → `action=trace-stages` | Opening trace logs one by one |
| Is this table's logic in a cloud flow / which flows touch it | `d365_flows refs` → `show` | Opening each flow in the Power Automate portal |
| What does this message return right now | `d365_invoke` (GET uses data.read; POST uses message.invoke + data.write and confirms every time) | Assembling it in Postman |
| Who holds a role / which roles does a user have | `d365_roles who-has-role` / `user-roles` (team inheritance listed separately) | Opening users one by one in the UI |
| What may a role do, on which tables, at what depth | `d365_roles role-privileges` (table × eight rights) | Reading the role editor's long list |
| Will this MR run in the target environment | `d365_code_check` | Reading the diff by eye |
| The artifact is too big for the conversation | `d365_reports action=view` (`match` to find one GUID) | Loading the whole file |

Without a scope, `d365_data_sync` previews the whole table and says so; `d365_data`'s `sample` is capped at 100 rows and `group` at 500 groups — use `query` with `top` for more.

---

## d365_envs

Which environments exist, whether their credentials are complete, and whether they actually connect. This is also where the environment list is edited: `list` / `save` / `remove` go through the same storage as "Environments" on the settings page, so the UI and the agent always see the same thing.

| `action` | What it does | Connects? |
| --- | --- | --- |
| `list` (default) | Inventory: key, display name, URL, credential source, which one is the default | Never |
| `check` | Really opens a connection and reports the organization name, version and region — or the failure and the missing credential | Yes |
| `save` | Adds or edits one environment in the local config and secrets file | No |
| `remove` | Deletes one environment from the local config | No |

`check` without an `environment` checks **every** configured environment; with an environment key it checks only that one. Call it before answering "does environment X have Y", so "not configured" is never reported as "not in the environment".

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `action` | `list` \| `check` \| `save` \| `remove` | `list` | |
| `environment` | string | — | Environment key; required for `save` / `remove`, and selects a single environment for `check` |
| `url` | string | — | `save`: environment URL |
| `label` | string | — | `save`: display name |
| `cloud` | `public` \| `usgovernment` \| `dod` \| `china` | `public` | `save`: cloud |
| `tenantId` | string | — | `save`: Entra tenant ID |
| `clientId` | string | — | `save`: application user ClientId |
| `clientSecret` | string | — | `save`: client secret, written to `d365.secrets.json` |
| `clearSecret` | boolean | false | `save`: clear the saved secret |
| `defaultEnvironment` | string | — | `save`: also set it as the default environment |

```json
{ "action": "list" }
{ "action": "check" }
{ "action": "check", "environment": "sit" }
{ "action": "save", "environment": "sit", "url": "https://contoso-sit.crm5.dynamics.com",
  "tenantId": "<tenant-guid>", "clientId": "<client-id>", "clientSecret": "<secret>" }
{ "action": "remove", "environment": "uat" }
```

`list` never spends a request, and `save` / `remove` only touch the local configuration — none of them needs a permission for the environment itself. Note: the secret is written **in plain text** to a local file. Do not paste it into commit history or screenshots.

---

## d365_metadata

Queries metadata by category. 20 resource types:

`organization`, `entities`, `attributes`, `keys`, `one_to_many_relationships`, `many_to_many_relationships`,
`forms`, `views`, `workflows`, `business_rules`, `plugin_assemblies`, `plugin_types`, `plugin_steps`, `step_images`,
`web_resources`, `solutions`, `solution_components`, `custom_apis`, `sitemaps`, `option_sets`

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `resource` | enum (list above) | Required | Which category to query |
| `entity` | string | — | Entity logical name, used by attributes / keys / relationships / forms / views / workflows etc. |
| `name` | string | — | Fetch one record by exact name (currently `option_sets` only: a keyed read, one request for one global option set instead of pulling all 900+ definitions) |
| `attribute` | string | — | For `attributes`: read one column (keyed read). Pair with `cast` for columns that only exist on a derived type |
| `cast` | string | — | Cast the attribute to its derived metadata type, e.g. `BooleanAttributeMetadata`, `PicklistAttributeMetadata`, `LookupAttributeMetadata`, `StringAttributeMetadata`. Only with `attribute` |
| `expand` | string | — | Extra `$expand`, e.g. `plugintypeid($select=typename)`; `plugin_steps` already expands the plug-in type and message |
| `filter` | string | — | Extra OData `$filter`, without `$filter=`, e.g. `contains(name,'Approval')` |
| `select` | string | — | Extra columns to return, comma-separated; an invalid column name falls back and retries automatically. **An explicit `select` also decides which columns the inline table shows** |
| `orderby` | string | — | Overrides the default sort, e.g. `modifiedon desc` |
| `top` | integer | 1000 for list resources, otherwise configured `maxRecords` (200) | Maximum rows to return |
| `environments` | string[] | default environment | Query several environments at once, align them by name, and report cross-environment differences |
| `allEnvironments` | boolean | false | All environments |
| `save` | boolean | false | Force the full result into a file (by default it is written only when over 12 rows) |

```json
{ "resource": "attributes", "entity": "account", "filter": "startswith(logicalname,'contoso_')", "top": 20 }
```

A few real constraints:

- The definition endpoints (`EntityDefinitions`, `RelationshipDefinitions`, `GlobalOptionSetDefinitions`) **do not accept** `$top`; the tool simply does not send it for those paths (it used to pay one rejected request per query). `$orderby` is only dropped when the endpoint refuses it.
- Degradation is limited to `$select`: a column the endpoint rejects is removed one at a time and named under the table ("the endpoint does not recognise these columns, dropped: …"). A name written in `$filter` / `$orderby` is **never** rewritten — that would change the question — it fails as `unknown-property` and says whether it is a casing, lookup or cast problem.
- Every per-environment heading carries "N requests / seconds", so a query slowed down by fallback retries is visible at a glance.
- Display names are multilingual, so compare across environments by **logical name**, not display name;
- Entity set names can be customized; do not hard-code the plural form — use the `entities` resource or `d365_data`'s automatic resolution;
- `workflows` / `business_rules` return the **definition row only** by default (`type eq 1`): Dataverse stores a second, same-named activation row (`type eq 2`, different `workflowid`) for every process, which otherwise looks like a duplicate and doubles the count. An explicit `filter` (e.g. `type eq 2`) replaces the default instead of ANDing with it, so it never collapses to an empty result.
- `option_sets` (`GlobalOptionSetDefinitions`) **do not accept** `$filter` (the service answers HTTP 405: `The query parameter $filter is not supported`), so `filter` is rejected up front with a hint to use `name` instead. A lookup by name is a keyed read; when nothing matches it returns 404, and the tool reports "this environment has no global option set named X" rather than an empty table.
- To see all 987 definitions at once, or to read the option values: query without `filter`/`name`, or use the cast path (`GlobalOptionSetDefinitions(<id>)/Microsoft.Dynamics.CRM.OptionSetMetadata?$select=Options`), which the tool does not wrap yet.
- List resources (`plugin_steps`, `plugin_types`, `step_images`, `attributes`) default to 1000 rows, not 200: a mature organization often has 5000+ `sdkmessageprocessingsteps`, and 200 rows sorted by name makes the step you want look absent. When a result is truncated the digest says "N shown / M total" (`M` from the server's `$count`, which itself caps at 5000 and is shown as ≥5000) — truncation is never silent.
- Columns that only live on a derived type must be cast: `DefaultValue`, `OptionSet`, `Targets`, `Format` are not on the `AttributeMetadata` base type. Read one field with `{"resource":"attributes","entity":"account","attribute":"donotemail","cast":"BooleanAttributeMetadata","select":"LogicalName,DefaultValue"}`; selecting those columns without a cast returns 400.
- `plugin_steps` expands `plugintypeid($select=typename),sdkmessageid($select=name)` by default — that is where the `plugintype` / `message` columns come from (a step's `name` is often blank, so those two are how you recognise it). Step images live in the `step_images` resource.

---

## d365_snapshot

Pulls environment metadata into a local snapshot.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `environments` | string[] | default environment | Environments to sync |
| `allEnvironments` | boolean | false | All environments |
| `resources` | enum[] | a set of core resources (without attributes) | Sync only the specified resources |
| `includeAttributes` | boolean | false | Also pull each entity's attribute definitions (requests ≈ number of entities) |
| `entities` | string[] | — | With `includeAttributes`, pull only these entities |
| `maxRecords` | integer | 0 = full | Maximum rows per resource; truncation is flagged in the manifest |
| `keep` | integer | configured `snapshotKeep` (2) | How many snapshots to keep per environment; the oldest are deleted |

```json
{ "environments": ["dev", "sit"], "includeAttributes": true,
  "entities": ["account", "contact", "contoso_order"] }
```

`attributes`, `keys`, `one_to_many_relationships` and `many_to_many_relationships` are per-entity: without `entities` they are skipped and listed under "issues" (they used to build `LogicalName='undefined'` and fail).

Artifact `<workspace>/.d365/snapshots/<env>/<snapshot-id>/`:

```
manifest.json     # coverage: count / truncated / error per resource
entities.json
solutions.json
attributes.json   # only with includeAttributes
...
```

The manifest is the only basis for telling "not in the environment" apart from "not collected". A full snapshot is roughly 125 MB and takes about three minutes; by default 2 are kept per environment.

After a sync, retention-policy cleanup runs automatically and snapshots are compacted into single-line JSON — except when `keep` was given explicitly: then exactly that many are kept for the environment and the retention count is not applied on top of it.

---

## d365_diff

Field-level differences between two snapshots.

| Parameter | Type | Description |
| --- | --- | --- |
| `base` | string | Base snapshot: `dev` (latest), `dev@prev` (previous), `dev@20261102T071005Z` (specific) |
| `head` | string | Comparison snapshot, same notation |
| `resources` | string[] | Compare only these resources |
| `maxDetails` | integer | Maximum entries listed per resource in the reply, default 30; the full list goes to the report |

```json
{ "base": "dev", "head": "sit", "resources": ["forms", "views", "attributes"] }
```

Time suffixes can be shortened: `sit@082604` matches `20261102T082604Z`.

Noise control: timestamps and all `*id` columns are ignored (`NOISE_FIELDS`), and `organization` (environment identity) is skipped by default. Rows are matched on their identity (`name` plus the scope column — `objecttypecode` for forms, `returnedtypecode` for views, `primaryentity` elsewhere), so two forms with the same name are two rows, not one. Reports go to `.d365/diffs/`; if a snapshot is more than 24 hours old, the report suggests re-syncing first.

A row that exists on only one side is reported as added/removed only when the other side is **complete** for that resource. When the sync hit a row cap, a per-entity failure or an unreadable snapshot, the row is listed as `未确认` / `?` with the reason instead of being called removed — "we did not fetch it" and "the environment does not have it" are different answers.

`solution_components` is the exception: a component's `objectid` is a GUID minted per organization, so aligning rows across environments reports every component as both added and removed. That resource is compared by **counting** rows per `componenttype` instead (`~ componenttype 1: count 11469→10754`), which the report states. To find a specific component, use `d365_migrate` or `d365_layers`.

---

## d365_layers

Queries `msdyn_componentlayer`: which solutions have overridden a component, the layer order, and which one takes effect.

`msdyn_componentlayer` is a virtual entity (custom data provider): **the component id and the component type must both be supplied**. Supplying only a name, only an id, or nothing at all returns 0 rows (with no error).

| Parameter | Type | Description |
| --- | --- | --- |
| `component` | string | Component name or GUID. Entities use the logical name; other types use the name / unique name of that record type; `OptionSet` uses the global option set name |
| `componentType` | enum | `Entity`, `Attribute`, `SystemForm`, `SavedQuery`, `Workflow`, `WebResource`, `PluginAssembly`, `PluginType`, `SdkMessageProcessingStep`, `CustomAPI`, `OptionSet` |
| `entity` | string | Required when `componentType=Attribute` |
| `solution` | string | Look only at one solution's layers (filtered server-side, so a component with more layers than `top` cannot read as "no layer") |
| `includeJson` | boolean | Also fetch `msdyn_componentjson` (full definition, potentially large, written to a file) |
| `top` | integer | Maximum records to fetch, default 500 |
| `environments` / `allEnvironments` | | Compare the active layer across environments |

```json
{ "component": "account", "componentType": "Entity", "allEnvironments": true }
{ "componentType": "Attribute", "component": "name", "entity": "account" }
{ "componentType": "SystemForm", "component": "Account" }
{ "componentType": "OptionSet", "component": "contoso_taxcategoryos", "allEnvironments": true }
```

Rows are returned in ascending `msdyn_order`; the last layer is the one currently in effect; `(system layer)` means the layer does not come from any solution.

`Active` is the pseudo solution name Dataverse uses for an **unmanaged customization layer**: when present it always sits on top, covering the managed layers below, and it is the only layer `d365_metadata_write plan-remove-layer` can delete. The output therefore labels it `Active (unmanaged)` and states explicitly whether the top layer is unmanaged or whether "this environment has no unmanaged layer" — the latter means the component is fully driven by solutions here. An Active layer's `msdyn_overwritetime` is always `1900-01-01` (the service does not record it), so the timestamp is shown as "not recorded" instead of a fake date.

`OptionSet` resolves **global** option sets only (via `GlobalOptionSetDefinitions(Name='…')` to get the `MetadataId`); local option sets live with their column, so use `componentType=Attribute` plus `entity` to inspect a column's layers. Their layer can be removed too (`d365_metadata_write plan-remove-layer` with `componentType: OptionSet`).

In a multi-environment query, an environment that lacks the component (name not found) only reports "this environment does not have this component"; the other environments still return their layers and take part in the comparison. The call only fails when every environment lacks it.

Known limitation: in some environments the table is readable but returns 0 rows; administrator identity is required to see the data.

---

## d365_refs

Reverse lookup of references: "who uses the thing I am about to change or delete".

| Parameter | Type | Description |
| --- | --- | --- |
| `kind` | `field` \| `web_resource` \| `plugin_assembly` | Required |
| `entity` | string | Required for `kind=field` |
| `attribute` | string | Required for `kind=field` |
| `name` | string | For `kind=web_resource`, the resource name; for `kind=plugin_assembly`, the assembly name |
| `environment` / `environments` / `allEnvironments` | | Can span environments |

```json
{ "kind": "field", "entity": "account", "attribute": "contoso_customertier", "environments": ["dev", "sit"] }
{ "kind": "web_resource", "name": "contoso_/scripts/account_form.js" }
{ "kind": "plugin_assembly", "name": "Contoso.Customizations" }
```

| kind | Returns |
| --- | --- |
| `field` | Which forms carry the field (hidden ones flagged separately), which views use it in columns / filters, and which workflows and business rules reference it |
| `web_resource` | Which forms load this library, and which events and handlers are bound |
| `plugin_assembly` | Version, number of registered types, and the steps of each type (message, entity, stage, filtering attributes, rank) |

The implementation is server-side `contains()` filtering (`formxml` / `layoutxml` / `fetchxml`), so the whole organization is never pulled locally. Full results are in `.d365/query/`.

Limitations: a quick view of forms that reference fields of other entities is out of scope; workflows / business rules are text matches, so dynamically assembled field names can be missed.

---

## d365_contract

Contract matrix and drift: treats upstream plugin registrations and form references as a contract and checks whether downstream still honors it.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `action` | `drift` \| `matrix` \| `waive` \| `waivers` | `drift` | |
| `source` | string | default environment | Upstream |
| `targets` | string[] | all except upstream | Downstream |
| `optionSets` | string[] | — | Global option sets to compare value by value |
| `assemblies` | string[] | — | Only compare these upstream assemblies (without `.dll`); downstream is read by the same names, so a missing assembly is still reported |
| `publishers` | string[] | — | Only compare assemblies from these publishers (unique name or prefix, e.g. `Contoso`) |
| `includeManaged` | boolean | true | Include managed assemblies; `false` compares unmanaged only |
| `includePlatform` | boolean | false | Include Microsoft platform assemblies; skipped by default so version drift does not bury real findings |
| `refresh` | boolean | false | Bypass the 5-minute plug-in contract cache and re-read |
| `forms` | boolean | true | Check the web resources and sitemap referenced by forms |
| `handlers` | boolean | false | Download scripts to verify Handler functions exist (slow) |
| `rule` / `env` / `object` / `reason` / `days` | | | For `waive`: rule, environment, object, reason, expiry days (default 30) |

```json
{ "action": "drift", "source": "dev", "targets": ["sit", "uat"], "forms": false }
```

```json
{ "action": "waive", "rule": "form-library-missing", "env": "sit",
  "object": "/_static/_common/scripts/CommandbarActions.js", "reason": "this environment does not use the SLA dialog", "days": 30 }
```

The rule table, waivers and trends are in [checks.md](checks.md). Reports are in `.d365/reports/contract-*.md|json`.

Plug-in contract facts are cached for 5 minutes (`.d365/cache/<env>/contract-facts.json`); forms and web resources are always read live. The cache is still gated by `metadata.read`: revoking the grant stops serving cached facts too.

---

## d365_migrate

Assesses the migration risk of publishing a solution to other environments.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `action` | `assess` | `assess` | Assessment only, for now |
| `source` | string | default environment | Source environment |
| `solution` | string | Required | Solution unique name |
| `targets` | string[] | all except source | Target environments |
| `maxComponents` | integer | 150 | Maximum components to assess |
| `full` | boolean | false | Assess all components (ignores `maxComponents`) |
| `concurrency` | integer | 4, max 8 | Number of concurrent requests |

```json
{ "action": "assess", "source": "dev", "solution": "ContosoBase", "targets": ["sit"] }
```

Results fall into three categories: data risk (option values lost, labels drifted), masking (who sits on top of the target layer, which solutions get covered after import), and missing components and version differences.

Report: `.d365/reports/migration-<solution>-to-<target>-<timestamp>.md` + `.json`. Rule details are in [checks.md](checks.md).

---

## d365_code_check

Reads a GitLab MR once and checks whether the changes will fail to run in the target environment.

| Parameter | Type | Description |
| --- | --- | --- |
| `mergeRequest` | string | Required. MR link or IID (`42` / `!42`) |
| `project` | string | `group/project`; if omitted, the project from the link is used, and if that is also omitted, the settings page default project |
| `targets` | string[] | Environments to check against; all if omitted |

```json
{ "mergeRequest": "https://gitlab.example.com/contoso/powerapps/-/merge_requests/7759/diffs",
  "targets": ["uat"] }
```

You must first fill in the URL and a read-only token (`read_api`) under "GitLab" on the settings page; the token's user needs at least the Reporter role.

The output has three parts: blockers, warnings, manual confirmation. Reports are in `.d365/reports/code-check-<MR>-<timestamp>.md`. Rule details are in [checks.md](checks.md).

---

## d365_data

Reads business records. **Off by default**: unless "Read business data" (`data.read`) is checked for that environment on the settings page, any non-metadata table is rejected before a token is acquired. Metadata itself is governed by "Read metadata" (`metadata.read`), on by default.

| Parameter | Type | Description |
| --- | --- | --- |
| `action` | `count` \| `group` \| `sample` \| `query` | Required |
| `entity` | string | Required. Logical name or set name (`contoso_systemconfiguration` / `contoso_systemconfigurations`) |
| `filter` | string | OData `$filter`, without `$filter=` |
| `field` | string | Required for `group`: which column to group by |
| `select` | string | Columns returned by `sample` / `query`, comma-separated; `query` without it returns whatever columns the rows carry |
| `orderby` | string | `query` sort, e.g. `modifiedon desc` |
| `expand` | string | `query` `$expand`, e.g. `primarycontactid($select=fullname)` |
| `id` | string | `query`: one record by primary key (a GUID, or an alternate key written as `字段='值'`, e.g. `contoso_code='001'`) |
| `top` | integer | `sample` rows (default 5, max 100); `group` first N groups (default 20); `query` rows (default 25, max 500) |
| `environment` / `environments` / `allEnvironments` | | Environment selection |

```json
{ "action": "count", "entity": "contoso_systemconfiguration", "filter": "statecode eq 0" }
{ "action": "group", "entity": "account", "field": "contoso_customertier" }
{ "action": "sample", "entity": "account", "select": "name,contoso_customertier", "top": 5 }
{ "action": "query", "entity": "account", "select": "name,createdon", "orderby": "createdon desc", "top": 3 }
{ "action": "query", "entity": "accounts", "id": "11111111-1111-1111-1111-111111111111" }
```

Counting prefers `$apply=aggregate($count as count)` (unaffected by the 5,000 cap of `$count=true`), falling back to `$count=true`; empty groups display as "(empty)".

`query` distinguishes three outcomes in its heading: `共 N 行` (all N rows), `已列 N 条 / 共 M 条` (N of M shown), or `返回 N 行（可能还有更多）` (there may be more). **A GUID copied from another environment is a 404 when it is absent here**, and the `id` path reports `record-not-found` instead of handing back an empty table.

Two things that are easy to misread, both stated in the digest:

- **A lookup cannot be selected by its attribute name.** `select=businessunitid` comes back empty; the value lives in `_businessunitid_value`. The tool switches the column for you and prints "businessunitid is a lookup: the value is in _businessunitid_value …" under the table — read that line before concluding the field is empty.
- **Every per-environment heading carries "N requests / seconds".** Four requests for one query usually means entity-set resolution + fetch + count; a much larger number means fallback retries did the extra work (look for the "columns dropped" note).

`sample` says "(more rows exist, the sample shows only the first few)" so that "I looked at 5 rows" is never read as "there are 5 rows".

Use it to learn "how many records still use this value" before changing an option set, deleting a field, or narrowing a filter.

---

## d365_data_write

Creates or updates business records: write one immediately, or stage up to 1000 records and execute the batch with a single confirmation.

| Parameter | Type | Description |
| --- | --- | --- |
| `action` | `create` \| `update` \| `plan-batch` \| `execute` | Required; `plan-batch` is a read-only dry run, `execute` runs an approved plan |
| `entity` | string | Required for `create` / `update` / `plan-batch`, logical name or set name |
| `id` | string | Required for `update`: primary key GUID |
| `values` | object | Required for `create` / `update`: field logical name → value; `null` clears the value |
| `records` | array | Required for `plan-batch`: up to 1000 records, see below |
| `onError` | `abort` \| `continue` | Batch failure behavior: stop (default) or keep going and record failures |
| `planId` | string | Required for `execute`: the plan id returned by `plan-batch` |
| `relationships` | array | Optional: many-to-many link changes for a single record, see below |
| `environment` | string | Single environment; it never writes across environments in bulk |

```json
{ "action": "create", "entity": "contoso_systemconfiguration",
  "values": { "contoso_key": "FEATURE_X", "contoso_value": "1" } }
```

A many-to-many link is not a field, so it never goes into `values`; use `relationships`:

```json
{ "action": "update", "entity": "account", "id": "<account-guid>",
  "values": { "name": "Contoso" },
  "relationships": [
    { "relationship": "contoso_account_contact", "action": "associate",
      "targetEntity": "contact", "targetId": "<contact-guid>" }
  ] }
```

| Field | Description |
| --- | --- |
| `relationship` | Relationship schema name or the source record's navigation property; case-insensitive |
| `action` | `associate` (create the link) or `disassociate` (remove it) |
| `targetEntity` | Logical or set name of the other table |
| `targetId` | GUID of the other record |

Constraints:

- Requires `data.write` authorization on that environment (off by default); the relationship name is resolved from `d365_metadata` `many_to_many_relationships`, which needs `metadata.read`;
- Every write shows a confirmation card (environment, table, field names and values; values truncated to 120 characters, at most 20 fields); when links are requested the card adds a "Many-to-many changes" block;
- `create` sends `Prefer: return=representation`, `update` sends `If-Match: *`;
- Audit is written to `.d365/query/<timestamp>-data-write-<action>.json`, recording **field names only, never values**; link requests are recorded too;
- The record is written first and links follow; a failed link does not roll the record back, but the call reports `relationship-partial` with the written id and each failure instead of pretending everything succeeded;
- Associating a link that already exists, or disassociating one that does not, is a skip, not a failure;
- Records cannot be deleted.

### Batch planning and execution

One approval covers at most **1000 records**, within a single environment and a single table.

```json
{ "action": "plan-batch", "entity": "contoso_systemconfiguration",
  "records": [
    { "values": { "contoso_key": "A", "contoso_value": "1" } },
    { "id": "<existing-guid>", "values": { "contoso_value": "2" } }
  ], "onError": "abort" }
```

- Each entry is `{ id?, values, relationships? }`: an `id` means update, its absence means create; both may be mixed;
- Update ids are checked in bulk with `data.read` at plan time; ids missing from the target are marked missing and skipped at execute instead of failing the batch;
- Above 1000 records split into batches of at most 1000 and approve each; above 10000 prefer Dataverse import or the data migration wizard, or keep using this tool in 1000-row batches with one approval each;
- `plan-batch` writes nothing; `execute` re-checks the plan's environment URL and `data.write`, then shows **one** confirmation card; without a question surface it fails with `approval-required` rather than running silently;
- Plans live under `.d365/data-batches` with an execution lock, so a batch cannot be replayed;
- Records are written one by one; `onError: "abort"` stops at the first failure, `"continue"` records it and keeps going; failed links mark that record as partial instead of hiding the failure;
- Audit is written to `.d365/query/<timestamp>-data-batch-*.json`, recording id, action and field names only, never values.

---

## d365_data_sync

Moves business records from one environment to another. The default is **mirror** (source GUID becomes target GUID): `plan` is a read-only dry run that reports volume, fields, lookup outcomes, conflicts, **whether the permissions to execute are granted**, and whether plugins are bypassed — then it lists three things for you to confirm: scope, fields, and bypass. `execute` writes only after a human approves the card.

| `action` | What it does |
| --- | --- |
| `plan` | Builds a read-only plan and writes it to a file; nothing touches either org (default) |
| `plan-update` | Builds a read-only **bulk update** plan (one environment, an explicit id list) |
| `show` / `list` / `cancel` | Re-read / list / drop a pending plan |
| `execute` | Shows a confirmation card, then writes |

Three decisions are made before anything moves (the dry run lists all three; change one and re-run `plan`):

1. **Scope**: `since` (a time window; `mode=new` uses createdon, `mode=modified` uses modifiedon; a timestamp without an offset is read as local time), `filter` (OData `$filter`), `ids`, or `fetchXml`. With none of them the whole table is the default; when that is large the plan says so and recommends narrowing it, and `maxRecords` caps how many rows this plan reads.
2. **Fields**: `fields` omitted means every writable column. A field list that **includes the primary key** (`xxxid`) keeps GUIDs identical; a list **without** it lets the target assign new ids. `keepGuid` can still override either way.
3. **Bypass custom plugins**: on by default (`bypassPlugins: true` sends `MSCRM.BypassCustomPluginExecution`, so the target's synchronous plugins do not fire and cannot kick off downstream notifications/integrations). Pass `bypassPlugins: false` to let them run.

```json
{ "action": "plan", "source": "dev", "target": "sit",
  "entity": "account", "since": "2026-11-05T00:00:00+08:00", "maxRecords": 200 }
```

Behavior and constraints:

- **GUIDs**: follow the field list (above). With `keepGuid: false` the target assigns ids, references inside the batch are remapped in dependency order, and a second `PATCH` pass fills in lookups that pointed at a record created later in the run.
- **Lookup resolution order**: same GUID in the target first; otherwise an exact primary-name match (one hit = matched by name, several = ambiguous, none = missing). Polymorphic lookups (such as `customerid`) are resolved to a real table by reading the source first, not by guessing.
- **Lookups are written by navigation property name**: the `@odata.bind` key is the relationship's navigation property, which is not always the attribute's logical name (a custom relationship can keep `contoso_approverid` as the column while binding through `contoso_ApproverId`). The plan reads that map from `RelationshipDefinitions` and lists any field where the two differ; if the map cannot be read it falls back to the logical name and says so under "notes". Plans written by older versions carry no map and `execute` rejects them with `stale-plan` — run `plan` again.
- **Conflicts**: a record whose GUID already exists in the target is reported, not written; `conflict: "overwrite"` turns those into per-row `PATCH`es.
- **Missing references**: by default those rows are skipped and listed; `onMissingLookup: "null"` clears the reference, `"fail"` refuses the whole plan.
- **Write options**: `overriddencreatedon` preserves creation time; `MSCRM.SuppressDuplicateDetection` is sent by default; bypass is on by default and the card states it.
- **Permissions**: `plan` needs `data.read` on both ends; `execute` also needs `data.write` on the target. The plan's "permissions" block names the missing switch — without `data.write` on the target, `execute` is refused, so tick it on the settings page first.
- **Files**: plans under `.d365/data-sync/plans`, run logs under `.d365/data-sync/runs` (source GUID → target GUID and failure reasons per row).
- Creates and updates only, **never deletes**; audit columns (createdby/modifiedby and friends) are not copied; owner follows `ownerMode` (`map` / `keep` / `caller`).

### Child records (`includeChildren`)

`plan` also looks for child tables that reference the selected rows through a 1:N relationship and **asks** whether they come along — it never silently migrates only the current table.

- `includeChildren: "ask"` (default): when child rows exist, a question lists each child table, the referencing column and the row count, and you choose to include them or migrate only the selected rows. Without a question surface the plan fails with `approval-required` instead of skipping quietly.
- `includeChildren: "include"`: bring every detected child table.
- `includeChildren: "exclude"`: only the selected rows; the plan records that children were excluded.

Children are written parent first, then child; each child binds its parent through the source-GUID → target-GUID map, so `keepGuid: false` works too and no manual reference patching is needed.

- `childDepth`: maximum relationship levels, default **5**, capped at 5. The depth is a ceiling, not a target: **the walk stops at the first level with no rows**.
- `maxChildRecords`: total child row cap, default 1000. Exceeding it refuses the plan with `child-record-limit` rather than truncating silently.
- `activityparty`, `ownerid` and audit/queue tables are skipped: they are not children in any business sense and can dwarf the parent.
- A child table missing from the target environment is not offered (moving those rows could only fail).
- A plan whose child question was never answered is refused by `execute` with `children-undecided`, so a half-migration cannot happen by accident.

### Many-to-many links (`includeRelationships`)

An N:N link is not a column, so it is easy to leave behind. `plan` finds the N:N relationships that touch the selected records (and the child records included with them) and **asks** whether to recreate their links.

- `includeRelationships: "ask"` (default): when links are found, a question lists relationship / other table / count; a session with no question surface fails with `approval-required` instead of skipping silently.
- `"include"` recreates them all; `"exclude"` copies records only and the plan records that links were excluded.
- `maxAssociations` caps the total at 1000 by default; exceeding it fails the plan with `relationship-limit` rather than truncating.
- Linked records must already exist in the target: resolution uses the same GUID first, then an exact primary-name match; unresolved links are listed and skipped (`onMissingLookup: "fail"` refuses the whole plan before writing).
- Associations are created, never removed, and the plan does not migrate the third table that holds the other side.
- Links are created only after every record is written; failures are recorded per association (association counts and failure details) and do not roll back the records.
- A plan whose link question was never answered is refused by `execute` with `relationships-undecided`.

### Bulk updates (`plan-update`, one environment)

Change many existing records inside one environment — no cross-environment copy. Same two-step shape: `plan-update` is a read-only dry run, `execute` asks on a card.

```json
{ "action": "plan-update", "environment": "dev", "entity": "account",
  "ids": ["22222222-2222-2222-2222-222222222222", "33333333-3333-3333-3333-333333333333"],
  "values": { "donotemail": true }, "rationale": "stop emailing these test accounts" }
```

| Parameter | Meaning |
| --- | --- |
| `environment` | Which environment to change (required; a bulk update touches exactly one) |
| `ids` | Primary keys to change, **given explicitly** (deduplicated, at most 1000) |
| `values` | Attribute logical name → new value; scalar columns only |

Behavior and constraints:

- **`filter` / `fetchXml` are refused**: changing a whole batch by query has no undo key. Resolve ids with `d365_data action=query` first, then pass them in.
- **Scalar columns only**: lookups need binding by navigation property name, so `d365_data_write` is the reliable path for a single record; a lookup in `values` is rejected with `lookup-unsupported`.
- The plan reads the current values and previews **before → after** (first five rows), lists ids that do not exist, the write options (bypass / duplicate detection / concurrency), and asks you to confirm scope, fields and bypass.
- **Permissions**: `plan-update` needs `data.read` on that environment (it has to read the current values); `execute` also needs `data.write` plus a human approval on the card.
- Run logs land in `.d365/data-sync/runs` (per-id outcome and failure reason); once again it updates only, **never deletes**.

---

## d365_roles

Read and change Dataverse security roles. The model is three links — role → privilege → table × depth — and this tool opens all three: who holds a role (including people who inherit it through a team), which roles a user has, what a role may do on which tables, and how to change one.

| Parameter | Type | Default | Meaning |
| --- | --- | --- | --- |
| `action` | see below | required | Read: `roles` / `who-has-role` / `user-roles` / `role-privileges`. Write plans: `plan-assign-role` / `plan-remove-role` / `plan-add-privileges` / `plan-remove-privileges`. Plan management: `list` / `show` / `cancel` / `execute` |
| `environment` | string | default env | |
| `role` | string | — | Role name or `roleid`. The same name exists once per business unit |
| `businessunit` | string | — | Business unit name or GUID: pins a same-named role to one unit (e.g. `AP`) |
| `user` | string | — | GUID, `user@contoso.com` or full name. Lookups are fuzzy; writes require one match |
| `team` | string | — | Team GUID or name; when given, the operation targets a team |
| `entity` | string | — | `role-privileges` only: restrict to one table, e.g. `account` |
| `privileges` | array | — | For `plan-add-privileges` / `plan-remove-privileges`: `"prvWriteAccount"` or `{"name":"prvWriteAccount","depth":"global"}` |
| `name` / `filter` / `top` | | | `roles`: name contains, or a raw OData `$filter`; `top` defaults to 200, max 1000 |
| `planId` | string | — | `show` / `cancel` / `execute` |
| `rationale` | string | — | Why the change is made; recorded with the plan and the change log |

```json
{ "action": "roles", "environment": "dev", "name": "Data Stewards" }
{ "action": "who-has-role", "environment": "dev", "role": "Data Stewards", "businessunit": "AP" }
{ "action": "user-roles", "environment": "dev", "user": "user@contoso.com" }
{ "action": "role-privileges", "environment": "dev", "role": "Salesperson", "businessunit": "AP", "entity": "account" }
{ "action": "plan-assign-role", "environment": "dev", "role": "Data Stewards", "businessunit": "AP", "user": "user@contoso.com", "rationale": "join the data governance group" }
```

How to read the output:

- `who-has-role` separates **direct** holders from people who **inherit** a role through a team. Counting only direct holders loses the team members; counting only the union loses the answer to "why can he see this".
- `role-privileges` is a table × eight rights grid whose cells are depth words: **User** (only records they own), **Business unit**, **Business unit and below**, **Organization** (the whole environment). An empty cell means the right is absent.
- Access rights are **bit flags**, not 1..8 ordinals: measured in this org, `prvReadAccount` = 1, `prvWriteAccount` = 2, `prvAppendAccount` = 4, `prvAppendToAccount` = 16, `prvCreateAccount` = 32, `prvDeleteAccount` = 65536, `prvShareAccount` = 262144, `prvAssignAccount` = 524288. The tool translates them into words so you never have to remember these.
- One privilege can cover several tables (`prvReadAccount` also covers `customeraddress`), so the row count exceeds the privilege count — that is correct, not duplication.

Three things to know before changing anything:

1. **Same-named roles exist once per business unit.** UAT has 16 copies of `Data Stewards`, each with its own privileges. A write must resolve to exactly one: pass `businessunit`, or use a `roleid`; otherwise you get `ambiguous-role` with the candidates listed.
2. **Writes are two-phase.** `plan-*` is read-only and produces a plan in `.d365/pending-writes/`; `execute` first checks the "Change security roles" capability, then asks for confirmation in the chat, and only then writes. Every operation is recorded in `.d365/changes/`.
3. **Privilege changes are dangerous.** One mistake can open data to people who should not see it, so `role.admin` is off by default and there is no "bulk by filter" mode — you must name the role, the principal and the privileges explicitly.

Reads need "Read business data" (`data.read`); writes need "Change security roles" (`role.admin`, off by default). `role-privileges` reading thousands of rows is normal: a role usually has 2000–18000 privilege records.

---

## d365_invoke

Calls one Dataverse message (action or function) and returns the HTTP status and response body — to reproduce a failure, or to see what a message actually returns.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `message` | string | — | Required. Message name, e.g. `WinOpportunity`, `contoso_DoSomething` |
| `method` | `POST` \| `GET` | `POST` | `POST`=action (may carry a body); `GET`=function (parameters go into the URL as OData aliases, cannot bind a record) |
| `entity` | string | — | Required for a bound action: the record's entity set (`accounts`) |
| `id` | string | — | Required for a bound action: the record's primary key GUID |
| `parameters` | object | — | `POST`: the request body (action inputs); `GET`: named function parameters (values are formatted as OData literals) |
| `environment` | string | default environment | |
| `rationale` | string | — | Why this message is being called; written to the artifact and the run record |

```json
{ "message": "RetrieveTotalRecordCount", "method": "GET", "parameters": { "EntityNames": ["account"] } }
{ "message": "WinOpportunity", "entity": "opportunities", "id": "<guid>", "parameters": { "Status": 3 } }
```

**The capability follows the method**: a `GET` function is a read and needs "Read business data" (`data.read`); a `POST` action needs "Call messages" (`message.invoke`, off by default) **and** "Change business data" (`data.write`) — the message is implemented by the target's plug-ins, so it may write data. Every POST asks for confirmation in the chat with the environment, path and body. **A failed call does not throw** — it returns the HTTP status, Dataverse error code and response body verbatim, which is exactly the part you need when reproducing a problem.

---

## d365_flows

Query Power Automate cloud flows. A cloud flow is just a `workflow` row with `category = 5` in Dataverse — same table as classic workflows, same permissions, same authentication. **No Power Automate API permission is involved.**

| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `action` | `list` \| `show` \| `refs` | `list` | `list` the catalog; `show` one flow's skeleton; `refs` which flows touch a table |
| `name` | string | — | `show`: flow name (exact match; get it from `list`) |
| `flowId` | string | — | `show`: `workflowid` (GUID) when the name is duplicated or has odd characters |
| `entity` | string | — | `refs` requires it: table logical name (`account`, `contoso_determinationlogictable`) |
| `filter` | string | — | `list`: extra OData `$filter`, e.g. `"statecode eq 1"` for enabled flows |
| `top` | integer | 50 | `list` row count (max 500) |
| `scanLimit` | integer | 1000 | `refs`: how many flows to scan at most (max 2000); more flows means paging through `clientdata` |
| `environment` | string | default env | |

```json
{ "action": "list", "environment": "dev", "filter": "statecode eq 1", "top": 20 }
{ "action": "show", "environment": "dev", "name": "Contoso Opportunity Research Flow" }
{ "action": "refs", "environment": "dev", "entity": "account" }
```

`show` prints state, managed flag, the trigger (including detail such as "when a record is created or updated, scope: organization, filtering columns: …, condition: …"), action count, tables it touches, connectors, connection references, then a step table (first 40 actions; the rest is in the artifact). Nesting shows as ` > ` in the step path, with `(else)` and `(caseName)` marking branches.

Four things worth knowing:

1. **`primaryentity` is `none` on every flow.** A cloud flow is not bound to one table, so `d365_metadata resource=workflows` cannot tell you which table it touches — the table names live inside each action's parameters in `clientdata`. `refs` parses them all and reverse-looks them up. There is no server-side filter for this, so every definition has to be read.
2. **Run history is not in Dataverse.** Which run failed, which action it stalled on, how long it took — that only exists on the Power Automate service (`api.flow.microsoft.com`, a separate audience and `Flow.Read.All`). This tool covers the definition layer: what is defined, how it triggers, which tables and connections it uses.
3. **Flows outside a solution are included.** They sit in the default solution (`ismanaged = false`); `list` finds them and `refs` scans them. Whether they belong in a solution is an ALM question, not a visibility one.
4. `refs` reports "scanned N of M" — it scans everything up to the cap, and lowering `scanLimit` says so explicitly rather than presenting a truncated scan as "nothing found".

---

## d365_reports

Local artifacts and disk usage.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `action` | `list` \| `view` \| `cleanup` \| `compact` | `list` | |
| `file` | string | — | For `view`: a path under `.d365` (`query/xxx.json`) or a bare file name |
| `offset` | integer | 0 | For `view`: first line to show (0-based) |
| `match` | string | — | For `view`: only lines containing this string (case-insensitive) — the practical way to find one GUID in a big JSON |
| `wrap` | integer | 400 | For `view`: wrap lines longer than this; 0 means no wrapping |
| `pretty` | boolean | true for `.json` | For `view`: expand JSON with indentation |
| `target` | `snapshots` \| `reports` \| `diffs` \| `query` \| `changes` \| `all` | `all` | Scope for `cleanup` |
| `dryRun` | boolean | **true** | Dry run only; pass `false` after confirming to actually delete |
| `limit` | integer | 15 / 60 | Entries `list` shows per category; for `view`, lines to show (max 2000) |

```json
{ "action": "cleanup", "target": "query" }
{ "action": "cleanup", "target": "query", "dryRun": false }
{ "action": "compact" }
{ "action": "view", "file": "query/2026-11-09T04-03-33-467Z-data-count.json" }
{ "action": "view", "file": "query/layers-uat.json", "match": "contoso_taxcategoryos", "offset": 40 }
```

`view` reads only files under `.d365`: an absolute path pointing elsewhere is refused instead of quietly read.

Cleanup touches only known subdirectories under `.d365/`, verifying each path prefix before deleting; `waivers.json`, `pending-writes/` and configuration files are never deleted.

`reports` counts **reports**, not files: each analysis writes a `.json` + `.md` pair, so counting files made "keep 20" retain ten reports.

---

## d365_metadata_write

Metadata changes. **`plan-*` actions are read-only** and only produce a plan; `execute` writes only after a confirmation card is approved in the conversation.

| `action` | Required parameters | Effect |
| --- | --- | --- |
| `policy` | — | Show the capabilities authorized for each environment |
| `plan-add-options` | `optionSet` or `entity`+`attribute`, `labels` | Add option values; codes are deduplicated by the part before `\|`, and values continue from the current maximum +1. The label language is `language` (default 1033) |
| `plan-relabel` | `optionSet` or `entity`+`attribute`, `updates` | Relabel option values. Only the `language` entry changes; `MSCRM.MergeLabels: true` keeps the other languages' labels |
| `plan-option-delete` | same as above, `values`, `acknowledge: true` | Delete option values (high risk) |
| `plan-add-attribute` | `entity`, `schemaName` | Add a field; types below |
| `plan-update-attribute` | `entity`, `attribute`, the items to change | Change display name / description / required level |
| `plan-delete-attribute` | `entity`, `attribute`, `acknowledge: true` | Delete a field (high risk) |
| `plan-update-entity` | `entity`, `displayName` | Change the table display name and description |
| `plan-view-columns` | `view`, `addColumns` / `removeColumns` | Add or remove system view columns |
| `plan-remove-layer` | `component`, `componentType` (11 types, see the end of this section), `acknowledge: true` | Remove the top-most unmanaged layer of a component (high risk) |
| `plan-create-solution` | `solution`, `publisher`; optional `friendlyName`, `version`, `description` | Create an **unmanaged** solution; version defaults to `1.0.0.0`, the publisher must already exist |
| `plan-update-solution` | `solution`; optional `friendlyName`, `version`, `description` | Change an unmanaged solution's display name / version / description; no operation is planned when nothing differs |
| `plan-add-solution-components` | `solution`, `components` (each `componentType`, `objectId`, optional `name`) | Add existing components to an unmanaged solution; additive only, and entries already present / managed / duplicated are skipped with a reason; at most 200 per plan |
| `plan-create-custom-api` | `customApi` (`uniqueName`, `bindingType`, etc.), `solutionUniqueName` | Create a Custom API in the chosen unmanaged solution; request parameters and response properties are deep-inserted with the main record |
| `plan-update-custom-api` | `customApi.uniqueName`, the fields to change | Change only display name / description / privacy / execute privilege / plug-in type, plus new or re-described parameters; binding, function flag, processing step and existing parameter types are immutable |
| `list` | — | List pending plans |
| `execute` | `planId` | Show a confirmation card and run after approval |
| `cancel` | `planId` | Cancel a pending plan |

Common parameters:

| Parameter | Description |
| --- | --- |
| `environment` | Target environment key |
| `solutionUniqueName` | **Required**: unique name of the unmanaged solution the user chose in this conversation. It never falls back to the settings default; omitting it fails with `solution-required`. A name that does not exist or is managed also fails immediately |
| `rationale` | Reason for the change, written into the plan and the change record |
| `force` | `execute`: skip the "environment is publishing / importing" check; use only when that record is confirmed to be stale |

`plan-create-solution` / `plan-update-solution` name the target with `solution` and ignore `solutionUniqueName`; `managed` only accepts `false`, and a managed solution is refused while planning. They require the `solution.create` / `solution.update` capabilities.

`plan-add-solution-components` also names the target with `solution` and ignores `solutionUniqueName`. It is additive only: each item is one `AddSolutionComponent` with `AddRequiredComponents: false` and `DoNotIncludeSubcomponents: true`, so nothing is removed from the original solution, no dependency is pulled in silently, and the component definition is never changed. `componentType` is the numeric type (1 table, 2 column, 26 view, 29 workflow, 60 form, 61 web resource, …); `objectId` is the `solutioncomponents.objectid` GUID in the target environment. Planning skips entries already in the solution, managed components (where the flag is readable), and duplicates; a managed solution is refused outright. Execution continues past a failed item and lists it in the result, and requires the `solution.component.add` capability.

`plan-create-custom-api` / `plan-update-custom-api` treat a Custom API as metadata: a create is one `POST customapis` with request parameters and response properties under `CustomAPIRequestParameters` / `CustomAPIResponseProperties`; an update sends only the fields that differ. The `customApi` fields:

| Field | Description |
| --- | --- |
| `uniqueName` | Required, `<publisherprefix>_<name>`; it must match the target solution's publisher prefix, otherwise planning fails with `customapi-prefix-mismatch` |
| `displayName` / `description` | Display name and description; display name defaults to `uniqueName` on create |
| `bindingType` | `global` / `entity` / `entitycollection`, default `global`; immutable after create |
| `boundEntity` | Logical table name; required for `entity` / `entitycollection`, refused for `global` |
| `isFunction` | GET-style function flag; immutable after create |
| `allowedStepType` | `none` / `asynconly` / `syncandasync`; immutable after create |
| `pluginType` | Fully qualified plug-in type, such as `Contoso.Plugins.ApproveOrder` |
| `isPrivate` / `executePrivilege` | Hide from the maker UI; privilege a caller must hold |
| `inputs` / `outputs` | Parameter arrays: `uniqueName`, `displayName`, `description`, `type`, `optional` (inputs only), `entity` (entity / entityreference only) |

`type` accepts `boolean`, `datetime`, `decimal`, `entity`, `entitycollection`, `entityreference`, `float`, `integer`, `money`, `picklist`, `string`, `stringarray`, `guid`. Once a parameter is saved its `type`, `optional` and `entity` are immutable; change them by removing and re-adding the parameter in the maker portal. Deleting a Custom API is not supported. Read current definitions with `d365_metadata` resource `custom_apis`, optionally with `expand=CustomAPIRequestParameters(...)`.

Every metadata plan (`plan-add-options` … `plan-update-entity`, `plan-remove-layer`) must pass `solutionUniqueName`, and it must be the solution the user chose in this conversation:

- the user agreed to the settings default → pass the default name;
- the user named another solution → pass that name;
- there is none yet → create one with `plan-create-solution`, then pass the new name.

The plan text and the confirmation card both show "Solution: X"; `execute` re-checks that it still exists and is unmanaged. A missing, unknown or managed name is refused rather than silently falling back to the default.

When the comparison finds **nothing to change**, the tool returns "nothing to do" and neither asks for a solution nor carries the metadata into one.

`plan-add-attribute` types and parameters:

| `fieldType` | Extra parameters | Default |
| --- | --- | --- |
| `string` | `maxLength` | 100 |
| `memo` | `maxLength` | 2000 |
| `integer` | — | — |
| `decimal` | `precision` | 2 |
| `money` | `precision` | 2 |
| `boolean` | — | True/False labels |
| `datetime` | — | Date + time |

`requiredLevel`: `None` / `Recommended` / `Required`; `language` defaults to 1033 (use 2052 for Chinese environments).

```json
{ "action": "plan-add-options", "environment": "dev", "optionSet": "contoso_taxcategoryos",
  "labels": ["AD3|Andorra: Tax Register Number (NRT)", "AE1|UAE: TRN"] }
```

```json
{ "action": "plan-add-attribute", "environment": "dev", "entity": "account",
  "schemaName": "contoso_CustomerTier", "fieldType": "string", "maxLength": 120,
  "displayName": "Customer Tier", "requiredLevel": "None" }
```

```json
{ "action": "execute", "planId": "mw04aul6-1ci6aa" }
```

`plan-remove-layer` removes **only the top layer, and only when it reads `Active`** (the unmanaged customizations layer); whatever solution layer sits below becomes active again. It covers every component type `d365_layers` knows:

| `componentType` | `component` holds | Published after removal |
| --- | --- | --- |
| `Entity` (default) | table logical name | that table |
| `Attribute` | column logical name (with `entity`) | that table |
| `OptionSet` | global option set name | that option set |
| `SystemForm` | form name | the form's table (nothing when the form belongs to no table) |
| `SavedQuery` | view name | the view's table |
| `Workflow` | process name | everything |
| `WebResource` | web resource name | everything |
| `PluginAssembly` | assembly name | everything |
| `PluginType` | type full name | everything |
| `SdkMessageProcessingStep` | step name | everything |
| `CustomAPI` | unique name | everything |

| Parameter | Meaning |
| --- | --- |
| `componentType` | see the table above, defaults to `Entity` |
| `component` | see the table above |
| `entity` | Required when `componentType: Attribute`: the table owning that column |

The plan lists the layer stack, the layer being removed, and what becomes active next (or "system definition" when nothing is below). If the top layer is not `Active` the plan is refused: that layer belongs to a solution — remove the component from that solution, or ship a patch that overrides it. Removing a layer cannot be undone; the scope above is published afterwards — a single table only when its ownership is known, otherwise a full publish (slower, but nothing is missed).

Write details, confirmation cards and publish scope are covered in [permissions.md](permissions.md).

---

## d365_workflow_write

Classic workflows, actions and business rules: rename / re-describe (unmanaged and inactive only), activate / deactivate (managed is not filtered), and invoke a custom action. XAML, scope and mode are not writable here — those belong to the designer.

| `action` | What it does | Needs |
| --- | --- | --- |
| `plan-update` | Change `name` / `description`; requires unmanaged and inactive | `workflow.write` |
| `plan-setstate` | `state=active` / `inactive`; patches the `type=2` activation row | `workflow.write` |
| `plan-invoke-action` | Call a custom action by `actionName`, optionally bound with `entity` + `recordId` | `message.invoke` + `data.write` |
| `list` / `execute` / `cancel` | List, confirm and run, or delete a plan | capabilities are re-checked at execute |

Pass the name with `workflow`, or `workflowId` when two definitions share one. `plan-update` refuses a managed definition (`workflow-unmanaged-required`) and an activated one (`workflow-not-draft`); `plan-setstate` ignores `ismanaged` but refuses a definition without an activation row (`workflow-activation-missing`); an ambiguous name is `workflow-ambiguous`.

Action invocation follows the same path rules as `d365_invoke`: `POST contoso_DoSomething` when unbound, `POST accounts(<id>)/Microsoft.Dynamics.CRM.contoso_DoSomething` when bound, with `parameters` as the body. Execution still asks on a confirmation card, and workflow changes are not published.

```json
{ "action": "plan-update", "environment": "dev", "workflow": "Contoso Approval", "name": "Contoso Approval v2" }
```

```json
{ "action": "plan-setstate", "environment": "dev", "workflow": "Contoso Approval", "state": "active" }
```

`d365_flows` reads cloud flows; this tool reads and writes the classic `workflow` table (categories 0-3). Plans, confirmation and the change ledger are covered in [permissions.md](permissions.md).

---

## d365_plugin_write

Replaces the DLL bytes of an existing plug-in assembly. **Binary only**: no type, step or image is registered, changed or deleted, and nothing is activated or unpublished. First-time registration still belongs to the Plug-in Registration Tool or the deployment pipeline — a half-registered assembly (DLL without steps) is worse than a clear refusal.

| `action` | What it does | Needs |
| --- | --- | --- |
| `plan-update-assembly` | Read a local DLL and build the replacement plan | `plugin.write` |
| `list` / `execute` / `cancel` | List, confirm and run, or delete a plan | capabilities are re-checked at execute |

Rules:

- The assembly must already exist. A missing one is `assembly-not-found` with a pointer to manual registration; this tool does not create assemblies.
- Managed assemblies are refused (`assembly-managed`); more than one with the same name is `assembly-ambiguous`.
- The DLL must exist, be non-empty, start with `MZ`, and be at most 16 MB; an optional version must have four numeric parts.
- The plan carries the DLL's base64 content, SHA-256, size and version: the confirmation card shows exactly what will be sent.
- Execution only `PATCH pluginassemblies(<id>)` with `content`, plus `version` when one was planned. No publish.
- Types and steps are counted before and after; the result reports them unchanged, proving registrations were not touched.

```json
{ "action": "plan-update-assembly", "environment": "dev", "assembly": "Contoso.Plugins", "dllPath": "E:\\src\\Contoso.Plugins\\bin\\Release\\Contoso.Plugins.dll", "version": "1.2.3.4" }
```

```json
{ "action": "execute", "planId": "<plan id>" }
```

**DLL source**: a local DLL the user names, or a DLL built from local source. Without either, the tool refuses and asks for manual registration; it never decompiles source to produce a registration artifact.

---

## d365_diagnose

Runtime diagnosis in three groups behind one `action`: is the environment busy (`health`), what failed and why (`trace-*`), and where the time goes (`perf-*`). All of them read business data — `plugintracelogs`, `asyncoperation` and friends — so they need "Read business data" (`data.read`).

| `action` | Answers |
| --- | --- |
| `health` | Should I touch this environment right now |
| `trace-list` | Which traces are in the window |
| `trace-get` | What exactly does one trace contain |
| `trace-summary` | Which failures repeat, grouped as signatures |
| `trace-stages` | Where did one call spend its time |
| `perf-hotspots` | Where does the time go, aggregated |
| `perf-slowest` | Which single calls were slowest |
| `perf-trend` | How does it change hour by hour / day by day |

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `action` | one of the eight above | Required | |
| `traceId` | string | — | `trace-get` / `trace-stages`: the `plugintracelogid` (usually from `trace-list`, or the `trace` column of `perf-slowest`) |
| `hours` | number | 24 (`health`, `trace-*`); 72 (`perf-*`) | Look-back window in hours; `trace-*` max 720, `perf-*` max 720 |
| `entity` | string | — | `trace-*` / `perf-*`: only traces on one table (`primaryentity`, e.g. `account`) |
| `typename` | string | — | `trace-*` / `perf-*`: only one plug-in type; contains is supported, e.g. `ContactSearch` |
| `message` | string | — | `trace-*` / `perf-*`: only one message (`messagename`, e.g. `Create`) |
| `exceptionOnly` | boolean | **true** | `trace-*`: only traces that threw. Pass `false` to include successful runs |
| `includeConfig` | boolean | false | `trace-get`: also return `configuration` / `secureconfiguration` / `profile` (off by default; those fields can hold plaintext secrets) |
| `top` | integer | 20 | `trace-list` rows (max 200); `trace-summary` sample size (default 300, max 500); `perf-*` rows / groups (default 20, max 100) |
| `minDuration` | number | — | `perf-*`: only calls at least this many milliseconds |
| `filter` | string | — | `perf-*`: extra `$filter` |
| `bucket` | `hour` \| `day` | `hour` | `perf-trend`: bucket size |
| `environment` | string | default environment | `trace-*` / `perf-*` |
| `environments` | string[] | — | Any action: query several environments |
| `allEnvironments` | boolean | false | Any action: every configured environment |

`health` selects environments with `environments` / `allEnvironments`; a single `environment` key belongs to `trace-*` / `perf-*`.

### action=health

Environment health: "is it safe to touch this environment right now". `hours` (default 24) is the lookback for failed jobs.

```json
{ "action": "health", "allEnvironments": true, "hours": 24 }
{ "action": "health", "environments": ["sit"] }
```

Per environment it reports: version, organization name, queued (Ready) jobs, suspended jobs, recent failure count (merged by job name), solutions currently importing / publishing, recently installed solutions, and the **plug-in trace level** (organization `plugintracelogsetting`: off / exception only / all).

Failures are `statecode 3` (Completed) **and** `statuscode 31` (Failed): the same Completed state also covers 30 Succeeded and 32 Canceled, so matching on `statecode` alone counts and lists succeeded jobs as failures.

The same "importing / publishing" determination is reused by the pre-write check.

Missing job data never reads as zero: if an environment has not granted "Read business data", the queued / suspended / failed columns show `—` and the table states why. It used to be swallowed into "0 failures", which is a false all-clear exactly when you are investigating.

### action=trace-*

Reads plug-in trace logs: who ran, for how long, and why it threw.

```json
{ "action": "trace-summary", "environment": "sit", "hours": 168 }
{ "action": "trace-list", "entity": "contact", "message": "Create", "hours": 48 }
{ "action": "trace-get", "traceId": "44444444-4444-4444-4444-444444444444" }
{ "action": "trace-stages", "traceId": "44444444-4444-4444-4444-444444444444" }
```

Four things worth knowing:

1. **A successful trace stores an empty string, not null.** Filtering on `exceptiondetails ne null` alone lists clean runs as failures, so "failures only" is `ne null` and `ne ''`.
2. `trace-summary` groups by plug-in type + message + entity + the first line of the exception. Three hundred failures usually collapse to a handful of signatures; the same signature means the same bug recurring.
3. Plug-ins write their own credentials into the message block (`ClientSecret` inside `secureConfig`). All four actions — `trace-list`, `trace-get`, `trace-summary` and `trace-stages` — mask them as `***` in both the output and the artifact and tell you how many values they masked. **Traces count as business data** and need "Read business data" (`data.read`).
4. `trace-stages` works only from timestamps the plug-in wrote into its own message block (`Time Stamp:- 11/16/2026 06:10:25` or `06:10:25.123`). It sorts the gaps and names the widest one, so it answers "which stage took the time", never "why that stage is slow". When fewer than two timestamps exist it says so instead of printing an empty table.

### action=perf-*

Aggregates plug-in duration: which plug-ins the time goes to (`perf-hotspots`), which single calls were slowest (`perf-slowest`), and how it changes hour by hour (`perf-trend`). Same `plugintracelogs` source, so it also needs "Read business data" (`data.read`). Each aggregate row carries count, total, p50, p95 and max.

```json
{ "action": "perf-hotspots", "environment": "dev", "hours": 168, "top": 10 }
{ "action": "perf-slowest", "environment": "dev", "entity": "account", "top": 5 }
{ "action": "perf-trend", "environment": "dev", "hours": 72, "bucket": "hour" }
```

Three things worth knowing:

1. **`perf-hotspots` sorts by total, so it answers "where did the time go", not "what was slowest".** One two-minute call and seventy-eight 1.5-second calls can tie on total; use `perf-hotspots` for the budget, `perf-slowest` for the worst single call.
2. The sample is capped at 5000 rows, and the output always states the window, the sample size and the **trace level**. When tracing is off or "exceptions only", successful calls are not logged at all and the distribution only covers what was recorded — it says so rather than printing a table that looks complete.
3. The `trace` column from `perf-slowest` is the `plugintracelogid`: feed it to `d365_diagnose action=trace-stages` to break one call into its own timestamp gaps.
