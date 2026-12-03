# 工具参考

**[English](../en/tools.md)** | 简体中文

20 个工具，全部以 `d365_` 开头。返回默认是「摘要 + 文件路径」：正文太长时落文件，对话里只给结论与位置。少数短结果不落文件——`d365_data` 的 `count` / `group`、以及小到能完整放进对话的清单——这时答案本身就在对话里，没有文件可打开。

约定：

- **环境参数**：`environment`（单个）、`environments`（数组）、`allEnvironments`（全部）。省略时用配置的默认环境。
- **只读与写入**：只有 `d365_metadata_write execute`、`d365_workflow_write execute`、`d365_plugin_write execute`、`d365_data_write`、`d365_data_sync execute`、`d365_invoke`（POST）、`d365_roles execute` 会改环境，且必须人在确认卡片上批准。
- **产物**：`<工作区>/.d365/`。返回里给的是**绝对路径**，可直接用文件工具打开。

## 按问题查

| 你手上是这个问题 | 用这个 | 不要用 |
| --- | --- | --- |
| 这个环境里到底有什么、版本多少 | `d365_envs action=check` | 直接猜 URL |
| 这张表有哪些字段、某个字段的类型/默认值 | `d365_metadata resource=attributes`（派生列先用 `cast`） | `d365_data` |
| 这个字段为什么在表单上没有 / 改了不生效 | `d365_refs kind=field`（谁在用）+ `d365_layers`（谁覆盖） | 只看 `attributes` |
| 两个环境差在哪 | `d365_snapshot` 两边各拉一份 → `d365_diff` | 两边各查一遍对眼 |
| 目标环境缺哪个程序集、类型、步骤 | `d365_contract drift`（含版本更旧、表单库、站点地图） | 翻 `plugin_steps` 5000 行 |
| 这个表 / 这个选项集被哪些解决方案盖过 | `d365_layers` | `d365_metadata solutions` |
| 组件在不在目标环境、导入会不会覆盖别人的层 | `d365_migrate` | `d365_diff` |
| 把 DEV 的一批记录复制到 SIT | `d365_data_sync plan` → `execute`（保持 GUID、lookup 解析、确认卡） | `d365_data_write` 逐条手抄 |
| 改经典工作流的名称/描述、启停、调自定义操作 | `d365_workflow_write` | `d365_flows`（只读云流） |
| 换插件程序集的 DLL（不碰类型、步骤、映像） | `d365_plugin_write` | 反编译或手拼 Web API |
| 改一批已存在记录的某个字段 | `d365_data_sync plan-update` → `execute` | `d365_data_write` 一条一张卡 |
| 改一条记录 / 新建一条 | `d365_data_write` | `d365_metadata_write` |
| 改元数据：加字段、改显示名、加选项值、移除自定义层 | `d365_metadata_write`（`plan-*` 只读，`execute` 确认） | 手写 Web API |
| 这条记录长什么样、有多少条 | `d365_data`（`count` / `group` / `sample` / `query`） | `d365_metadata` |
| 插件报错了，为什么 | `d365_diagnose action=trace-summary` → `action=trace-get`；先 `action=health` 排除异步作业 | 猜错误码 |
| 为什么慢、时间花在哪 | `d365_diagnose action=perf-hotspots`（合计）→ `action=perf-slowest` → `action=trace-stages` | 逐条打开跟踪日志 |
| 这条表的逻辑是不是在云流里 / 哪些 flow 会碰这张表 | `d365_flows refs` → `show` | 在 Power Automate 门户里逐条点开 |
| 这条消息现在返回什么 | `d365_invoke`（GET 走 data.read，POST 走 message.invoke 且每次确认） | Postman 手拼 |
| 谁有某个角色 / 某个用户有哪些角色 | `d365_roles who-has-role` / `user-roles`（团队继承单独列） | 在 UI 里逐个用户点开 |
| 某个角色能改哪些表、什么深度 | `d365_roles role-privileges`（表 × 八种权限） | 看角色编辑器的长列表 |
| 这个 MR 会不会跑不起来 | `d365_code_check` | 肉眼看 diff |
| 产物太大，对话里看不全 | `d365_reports action=view`（`match` 找一条 GUID） | 让文件工具全量读 |

不传条件时 `d365_data_sync` 按整表预演并提示；`d365_data` 的 `sample` 最多 100 行、`group` 最多 500 组，要更多用 `query` 配 `top`。

---

## d365_envs

列出环境、凭据是否齐全，也在这里改环境清单：`list` / `save` / `remove` 与设置页「环境」走同一份存储，界面和 agent 看到的一定一致。

| `action` | 做什么 | 真连吗 |
| --- | --- | --- |
| `list`（默认） | 清单：key、显示名、URL、凭据来源、哪个是默认环境 | 不连 |
| `check` | 真实连一次，给出组织名、版本、区域；失败时给出原因与缺少的凭据 | 连 |
| `save` | 在本机配置与密钥文件里新增或修改一个环境 | 不连 |
| `remove` | 从本机配置里删掉一个环境 | 不连 |

`check` 不带 `environment` 就检查**全部**已配置环境；带环境 key 时只检查那一个。回答「某环境里有没有 X」之前先用它，避免把「没配置」误说成「环境里没有」。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | `list` \| `check` \| `save` \| `remove` | `list` | |
| `environment` | string | — | 环境 key；`save` / `remove` 必填，`check` 用它指定单个环境 |
| `url` | string | — | `save`：环境 URL |
| `label` | string | — | `save`：显示名 |
| `cloud` | `public` \| `usgovernment` \| `dod` \| `china` | `public` | `save`：云 |
| `tenantId` | string | — | `save`：Entra 租户 ID |
| `clientId` | string | — | `save`：应用用户 ClientId |
| `clientSecret` | string | — | `save`：客户端密钥，写进 `d365.secrets.json` |
| `clearSecret` | boolean | false | `save`：清掉已保存的密钥 |
| `defaultEnvironment` | string | — | `save`：同时设为默认环境 |

```json
{ "action": "list" }
{ "action": "check" }
{ "action": "check", "environment": "sit" }
{ "action": "save", "environment": "sit", "url": "https://contoso-sit.crm5.dynamics.com",
  "tenantId": "<tenant-guid>", "clientId": "<client-id>", "clientSecret": "<secret>" }
{ "action": "remove", "environment": "uat" }
```

`list` 一个请求都不花，`save` / `remove` 只动本机配置——三者都不需要环境本身的任何权限。注意：密钥是**明文**写入本机文件，不要把它粘进提交记录或截图。

返回：每个环境的 key、显示名、URL、凭据来源（inline / secrets / env）、连通性与版本号。

---

## d365_metadata

按类别查元数据。20 类资源：

`organization`、`entities`、`attributes`、`keys`、`one_to_many_relationships`、`many_to_many_relationships`、
`forms`、`views`、`workflows`、`business_rules`、`plugin_assemblies`、`plugin_types`、`plugin_steps`、`step_images`、
`web_resources`、`solutions`、`solution_components`、`custom_apis`、`sitemaps`、`option_sets`

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `resource` | enum（上表） | 必填 | 查哪一类 |
| `entity` | string | — | 实体逻辑名，用于 attributes / keys / relationships / forms / views / workflows 等 |
| `name` | string | — | 按名称精确取一条（目前只有 `option_sets`：走 keyed read，一次请求取一个全局选项集，不用把 900 多个定义全拉下来） |
| `attribute` | string | — | `attributes` 资源只取一个字段（主键读取）。配合 `cast` 读派生类型才有的列 |
| `cast` | string | — | 把字段 cast 到派生元数据类型，如 `BooleanAttributeMetadata`、`PicklistAttributeMetadata`、`LookupAttributeMetadata`、`StringAttributeMetadata`。只和 `attribute` 一起用 |
| `expand` | string | — | 额外的 `$expand`，如 `plugintypeid($select=typename)`；`plugin_steps` 默认已展开插件类型与消息名 |
| `filter` | string | — | 额外的 OData `$filter`，不带 `$filter=`，如 `contains(name,'审批')` |
| `select` | string | — | 额外返回的列，逗号分隔；列名写错会自动降级重试。**显式 select 会决定摘要表格显示哪些列** |
| `orderby` | string | — | 覆盖默认排序，如 `modifiedon desc` |
| `top` | integer | 清单型资源 1000，其它配置 `maxRecords`（200） | 最多返回多少行 |
| `environments` | string[] | 默认环境 | 一次查多个环境并按名称对齐、给出跨环境差异 |
| `allEnvironments` | boolean | false | 全部环境 |
| `save` | boolean | false | 强制把完整结果写入文件（默认超过 12 行才写） |

```json
{ "resource": "attributes", "entity": "account", "filter": "startswith(logicalname,'contoso_')", "top": 20 }
```

几个真实约束：

- 元数据定义端点（`EntityDefinitions` / `RelationshipDefinitions` / `GlobalOptionSetDefinitions`）**不接受** `$top`，工具对这类路径直接不发（以前每次都要先被拒一次，白花一个请求）；`$orderby` 被拒时才降级去掉。
- 降级只发生在 `$select` 上：端点不认的列会被逐列去掉，并在表下点名「这些列该环境不认，已去掉：…」。名字写在 `$filter` / `$orderby` 里时**不会**被改写（那等于换一个问题）——直接报 `unknown-property`，并说明是大小写、lookup 还是 cast 的问题。
- 每个环境的标题带「N 请求 / 秒数」，被降级重试拖慢时一眼能看出来。
- 显示名有多语言，跨环境比较请用**逻辑名**，不要用显示名；
- 实体集名可被自定义，不要硬编码复数形式，用 `entities` 资源或 `d365_data` 的自动解析；
- `workflows` / `business_rules` 默认只取**定义行**（`type eq 1`）：Dataverse 给每个流程另存一条同名、不同 `workflowid` 的激活行（`type eq 2`），不过滤会看起来像重复、计数也会翻倍；显式传 `filter`（如 `type eq 2`）时默认过滤自动让位，不会 AND 成空集。
- `option_sets`（`GlobalOptionSetDefinitions`）**不接受** `$filter`（服务端直接返回 HTTP 405：`The query parameter $filter is not supported`），所以 `filter` 会被当场拒绝并提示改用 `name`。按名称取是 keyed read，找不到返回 404，工具会报「该环境没有名为 X 的全局选项集定义」而不是空表。
- 要一次看全部 987 个定义、或要选项值时：全量用不带 `filter`/`name` 的查询；单个定义的选项值目前要用 cast 路径（`GlobalOptionSetDefinitions(<id>)/Microsoft.Dynamics.CRM.OptionSetMetadata?$select=Options`），工具暂未封装。
- 清单型资源（`plugin_steps`、`plugin_types`、`step_images`、`attributes`）默认上限是 1000，不是 200：成熟组织的 `sdkmessageprocessingsteps` 常在 5000 条以上，200 行 + 按名称排序会让要找的步骤「看起来不存在」。结果被截断时摘要会写「已列 N 条 / 共 M 条（M 为服务端 `$count`，上限 5000 显示为 ≥5000）」，不是静默截断。
- 派生类型才有的列要先 cast：`DefaultValue`、`OptionSet`、`Targets`、`Format` 这些不在 `AttributeMetadata` 基类型上。单字段读取用 `{"resource":"attributes","entity":"account","attribute":"donotemail","cast":"BooleanAttributeMetadata","select":"LogicalName,DefaultValue"}`；不带 cast 却 select 这些列会得到 400。
- `plugin_steps` 默认 `$expand=plugintypeid($select=typename),sdkmessageid($select=name)`，摘要里的 `plugintype` / `message` 列就是这么来的（步骤的 `name` 经常是空的，靠这两列才认得出是哪一步）；要镜像（Step Image）用 `step_images` 资源。

---

## d365_snapshot

把环境元数据拉成本地快照。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `environments` | string[] | 默认环境 | 要同步的环境 |
| `allEnvironments` | boolean | false | 全部环境 |
| `resources` | enum[] | 一组核心资源（不含 attributes） | 只同步指定资源 |
| `includeAttributes` | boolean | false | 额外拉每个实体的字段定义（请求数≈实体数） |
| `entities` | string[] | — | 配合 `includeAttributes` 只拉这些实体 |
| `maxRecords` | integer | 0 = 全量 | 每个资源最多拉多少行；被截断会在 manifest 标出 |
| `keep` | integer | 配置 `snapshotKeep`（2） | 每个环境保留几份，超出删最旧 |

```json
{ "environments": ["dev", "sit"], "includeAttributes": true,
  "entities": ["account", "contact", "contoso_order"] }
```

`attributes`、`keys`、`one_to_many_relationships`、`many_to_many_relationships` 是按实体取的资源：没传 `entities` 时会被跳过并在「问题」里写明（以前会拼出 `LogicalName='undefined'` 直接报错）。

产物 `<工作区>/.d365/snapshots/<env>/<快照ID>/`：

```
manifest.json     # 完成度：每资源 count / truncated / error
entities.json
solutions.json
attributes.json   # 仅 includeAttributes 时
...
```

manifest 是区分「环境里没有」与「没采到」的唯一依据。全量快照约 125 MB、三分钟；默认每环境留 2 份。

同步结束后会自动按保留策略清理，并压缩成单行 JSON；显式给了 `keep` 时按它保留，不再叠加保留策略的份数。

---

## d365_diff

两份快照的字段级差异。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `base` | string | 基准快照：`dev`（最新）、`dev@prev`（上一份）、`dev@20261102T071005Z`（指定） |
| `head` | string | 对照快照，写法同上 |
| `resources` | string[] | 只比较这些资源 |
| `maxDetails` | integer | 每个资源在回复里最多列多少条，默认 30；完整清单写报告 |

```json
{ "base": "dev", "head": "sit", "resources": ["forms", "views", "attributes"] }
```

时间后缀可简写：`sit@082604` 会匹配 `20261102T082604Z`。

噪声治理：忽略时间戳与所有 `*id` 列（`NOISE_FIELDS`），默认跳过 `organization`（环境身份）。行按身份键对齐（`name` 加作用域列：表单是 `objecttypecode`，视图是 `returnedtypecode`，其余是 `primaryentity`），所以两个同名的表单是两行，不是一行。报告在 `.d365/diffs/`；快照超过 24 小时会在报告里提示先重新同步。

只在一侧出现的行，只有在另一侧**完整**时才记为新增 / 删除。同步撞到行数上限、某个表读取失败或快照读不出来时，该行列为 `未确认` / `?` 并写明原因——「没取到」和「环境里没有」是两个答案。

`solution_components` 例外：组件的 `objectid` 是按组织分配的 GUID，逐行对齐跨环境只会得到「全部新增 + 全部删除」。这个资源改为按 `componenttype` **计数**比较（`~ componenttype 1：数量 11469→10754`），报告里会写明。要定位具体哪个组件，用 `d365_migrate` 或 `d365_layers`。

---

## d365_layers

查 `msdyn_componentlayer`：组件被哪些解决方案覆盖过、层顺序、谁生效。

`msdyn_componentlayer` 是虚拟实体（自定义数据提供程序）：**必须同时给组件 id 和组件类型**。只给名字、只给 id、什么都不给都会返回 0 行（不报错）。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `component` | string | 组件名或 GUID。Entity 用逻辑名；其它类型用该类记录的名称/唯一名；`OptionSet` 用全局选项集名称 |
| `componentType` | enum | `Entity`、`Attribute`、`SystemForm`、`SavedQuery`、`Workflow`、`WebResource`、`PluginAssembly`、`PluginType`、`SdkMessageProcessingStep`、`CustomAPI`、`OptionSet` |
| `entity` | string | `componentType=Attribute` 时必填 |
| `solution` | string | 只看某个解决方案的层（服务端过滤，不会因为层数超过 `top` 而误报「没有层」） |
| `includeJson` | boolean | 同时取 `msdyn_componentjson`（完整定义，可能很大，写文件） |
| `top` | integer | 最多取多少条，默认 500 |
| `environments` / `allEnvironments` | | 跨环境对比活动层 |

```json
{ "component": "account", "componentType": "Entity", "allEnvironments": true }
{ "componentType": "Attribute", "component": "name", "entity": "account" }
{ "componentType": "SystemForm", "component": "Account" }
{ "componentType": "OptionSet", "component": "contoso_taxcategoryos", "allEnvironments": true }
```

返回按 `msdyn_order` 升序，最后一层是当前生效层；`（系统层）` 表示该层不来自任何解决方案。

`Active` 是 Dataverse 给**未受管的自定义层**用的伪解决方案名：它存在时永远在最上面，盖住下面的受管层，也是唯一可以用 `d365_metadata_write plan-remove-layer` 删掉的一层。因此输出里会标成 `Active（未受管）`，并单独说明「最上层是未受管层」还是「该环境没有未受管层」——后者表示这个组件在这里完全跟着解决方案走。Active 层的 `msdyn_overwritetime` 恒为 `1900-01-01`（服务端不记录），更新时间显示为「不记录」而不是一个假的日期。

`OptionSet` 只解析**全局**选项集（走 `GlobalOptionSetDefinitions(Name='…')` 取 `MetadataId`）；本地选项集随字段存在，用 `componentType=Attribute` + `entity` 查字段的层。选项集也可以删层（`d365_metadata_write plan-remove-layer`，`componentType: OptionSet`）。

多环境查询时，某个环境没有该组件（按名称找不到）只会让**该环境**报「该环境没有这个组件」，其它环境照常返回并参与对比；全部环境都找不到才报错。

已知限制：部分环境里该表能读但返回 0 行，需要管理员身份才看得到数据。

---

## d365_refs

反查引用：「我要改/删的这个东西，谁在用」。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `kind` | `field` \| `web_resource` \| `plugin_assembly` | 必填 |
| `entity` | string | `kind=field` 必填 |
| `attribute` | string | `kind=field` 必填 |
| `name` | string | `kind=web_resource` 填资源名；`kind=plugin_assembly` 填程序集名 |
| `environment` / `environments` / `allEnvironments` | | 可跨环境 |

```json
{ "kind": "field", "entity": "account", "attribute": "contoso_customertier", "environments": ["dev", "sit"] }
{ "kind": "web_resource", "name": "contoso_/scripts/account_form.js" }
{ "kind": "plugin_assembly", "name": "Contoso.Customizations" }
```

| kind | 返回 |
| --- | --- |
| `field` | 哪些表单放了该字段（隐藏的单独标出）、哪些视图在列/筛选中用它、哪些流程与业务规则引用 |
| `web_resource` | 哪些表单加载这个库、绑了哪些事件与处理函数 |
| `plugin_assembly` | 版本、注册类型数、每个类型的步骤（消息、实体、stage、过滤属性、rank） |

实现是服务端 `contains()` 过滤（`formxml` / `layoutxml` / `fetchxml`），不用把整个组织拉到本地。完整结果在 `.d365/query/`。

限制：快速查看表单里引用其它实体字段的情况不在范围内；流程/业务规则是文本匹配，动态拼接的字段名可能漏判。

---

## d365_contract

契约矩阵与漂移：把上游的插件注册与表单引用当成契约，检查下游是否还在履行。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | `drift` \| `matrix` \| `waive` \| `waivers` | `drift` | |
| `source` | string | 默认环境 | 上游 |
| `targets` | string[] | 除上游外全部 | 下游 |
| `optionSets` | string[] | — | 要逐值比对的全局选项集 |
| `assemblies` | string[] | — | 只比这些上游程序集（不用写 `.dll`）；下游按同名程序集读取，所以缺失仍会报出 |
| `publishers` | string[] | — | 只比这些发布者的程序集（唯一名或前缀，如 `Contoso`） |
| `includeManaged` | boolean | true | 连受管程序集一起比；`false` 只看非受管 |
| `includePlatform` | boolean | false | 是否包含微软平台程序集；默认跳过，避免版本差异淹没真实漂移 |
| `refresh` | boolean | false | 跳过 5 分钟的插件契约缓存，强制重读 |
| `forms` | boolean | true | 检查表单引用的 Web 资源与站点地图 |
| `handlers` | boolean | false | 下载脚本核对 Handler 函数是否存在（慢） |
| `rule` / `env` / `object` / `reason` / `days` | | | `waive` 用：规则、环境、对象、理由、过期天数（默认 30） |

```json
{ "action": "drift", "source": "dev", "targets": ["sit", "uat"], "forms": false }
```

```json
{ "action": "waive", "rule": "form-library-missing", "env": "sit",
  "object": "/_static/_common/scripts/CommandbarActions.js", "reason": "该环境不用 SLA 对话框", "days": 30 }
```

规则表、豁免与趋势见 [checks.md](checks.md)。报告在 `.d365/reports/contract-*.md|json`。

插件契约事实缓存 5 分钟（`.d365/cache/<env>/contract-facts.json`），表单/Web 资源每次都实时读；缓存同样受 `metadata.read` 约束，撤销权限后不会再读旧缓存。

---

## d365_migrate

评估把某个解决方案发布到其它环境的迁移风险。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | `assess` | `assess` | 目前只有评估 |
| `source` | string | 默认环境 | 源环境 |
| `solution` | string | 必填 | 解决方案唯一名 |
| `targets` | string[] | 除源外全部 | 目标环境 |
| `maxComponents` | integer | 150 | 最多评估多少组件 |
| `full` | boolean | false | 评估全部组件（忽略 `maxComponents`） |
| `concurrency` | integer | 4，上限 8 | 并发请求数 |

```json
{ "action": "assess", "source": "dev", "solution": "ContosoBase", "targets": ["sit"] }
```

结论分三类：数据风险（选项值丢失、标签漂移）、遮蔽（目标层最上层是谁、导入后压住哪些解决方案）、缺失与版本。

报告：`.d365/reports/migration-<方案>-to-<目标>-<时间戳>.md` + `.json`。规则细节见 [checks.md](checks.md)。

---

## d365_code_check

读一次 GitLab MR，检查改动在目标环境会不会跑不起来。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `mergeRequest` | string | 必填。MR 链接或 IID（`42` / `!42`） |
| `project` | string | `group/project`；省略时用链接里的项目，再省略用设置页默认项目 |
| `targets` | string[] | 要对照的环境；省略则全部 |

```json
{ "mergeRequest": "https://gitlab.example.com/contoso/powerapps/-/merge_requests/7759/diffs",
  "targets": ["uat"] }
```

需要先在设置页「GitLab」填地址与只读令牌（`read_api`）；令牌所在用户至少 Reporter 角色。

输出三段：阻断、警告、人工确认。报告在 `.d365/reports/code-check-<MR>-<时间戳>.md`。规则细节见 [checks.md](checks.md)。

---

## d365_data

读业务记录。**默认关闭**：没有在设置页给该环境勾「读取业务数据」（`data.read`），任何非元数据表都会在取令牌前被拒。元数据本身由「读取元数据」（`metadata.read`）控制，默认开启。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `count` \| `group` \| `sample` \| `query` | 必填 |
| `entity` | string | 必填。逻辑名或集合名（`contoso_systemconfiguration` / `contoso_systemconfigurations`） |
| `filter` | string | OData `$filter`，不带 `$filter=` |
| `field` | string | `group` 必填：按哪列分组 |
| `select` | string | `sample` / `query` 返回的列，逗号分隔；`query` 省略则取行本身带的列 |
| `orderby` | string | `query` 的排序，例如 `modifiedon desc` |
| `expand` | string | `query` 的 `$expand`，例如 `primarycontactid($select=fullname)` |
| `id` | string | `query`：按主键取一条（GUID，或写成 `字段='值'` 的备用键，如 `contoso_code='001'`） |
| `top` | integer | `sample` 行数（默认 5，最多 100）；`group` 返回前 N 组（默认 20）；`query` 返回行数（默认 25，最多 500） |
| `environment` / `environments` / `allEnvironments` | | 环境选择 |

```json
{ "action": "count", "entity": "contoso_systemconfiguration", "filter": "statecode eq 0" }
{ "action": "group", "entity": "account", "field": "contoso_customertier" }
{ "action": "sample", "entity": "account", "select": "name,contoso_customertier", "top": 5 }
{ "action": "query", "entity": "account", "select": "name,createdon", "orderby": "createdon desc", "top": 3 }
{ "action": "query", "entity": "accounts", "id": "11111111-1111-1111-1111-111111111111" }
```

计数优先 `$apply=aggregate($count as count)`（不受 `$count=true` 的 5000 上限影响），失败退 `$count=true`；空分组显示「（空）」。

`query` 的标题会区分三种情况：`共 N 行`、`已列 N 条 / 共 M 条（未列全…）`、`返回 N 行（可能还有更多）`。**跨环境复制的 GUID 在目标环境不存在时是 404**，`id` 分支会明确报 `record-not-found`，而不是给一张空表。

两个容易看错的地方，摘要会直接说：

- **lookup 列不能按字段名 select**。`select=businessunitid` 拿回来是空列，值在 `_businessunitid_value`。工具会自动改显示 `_businessunitid_value`，并在表下写「businessunitid 是 lookup：值在 _businessunitid_value…」——所以看到空列时先读那行提示，不要当成「这一列没值」。
- **每个环境的标题都带「N 请求 / X 秒」**。一次查询要 4 个请求，通常是「实体集解析 + 取数 + 计数」；如果数字明显偏大，说明被降级重试拖慢了（看表下的「这些列该环境不认」）。

`sample` 会标「（还有更多，样例只取前几条）」，避免把「只看了 5 行」当成「一共 5 行」。

用途：改选项集、删字段、收窄筛选条件之前，先知道「这个值还有多少条记录在用」。

---

## d365_data_write

新建或修改业务记录：单条立即写，或把最多 1000 条记录做成计划、确认一次后整批执行。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `create` \| `update` \| `plan-batch` \| `execute` | 必填；`plan-batch` 只读预演，`execute` 执行已批准的计划 |
| `entity` | string | `create` / `update` / `plan-batch` 必填，逻辑名或集合名 |
| `id` | string | `update` 必填：主键 GUID |
| `values` | object | `create` / `update` 必填：字段逻辑名 → 值；`null` 表示清空 |
| `records` | array | `plan-batch` 必填：最多 1000 条，见下 |
| `onError` | `abort` \| `continue` | 批量出错时停止（默认）或继续并记录失败 |
| `planId` | string | `execute` 必填：`plan-batch` 返回的计划 id |
| `relationships` | array | 可选：单条的 N:N 关联变更，见下 |
| `environment` | string | 单环境，不会跨环境批量写 |

```json
{ "action": "create", "entity": "contoso_systemconfiguration",
  "values": { "contoso_key": "FEATURE_X", "contoso_value": "1" } }
```

N:N 关联不能写进 `values`（它不是字段），用 `relationships`：

```json
{ "action": "update", "entity": "account", "id": "<account-guid>",
  "values": { "name": "Contoso" },
  "relationships": [
    { "relationship": "contoso_account_contact", "action": "associate",
      "targetEntity": "contact", "targetId": "<contact-guid>" }
  ] }
```

| 字段 | 说明 |
| --- | --- |
| `relationship` | 关系架构名或源记录上的导航属性名；大小写不敏感 |
| `action` | `associate`（建关联）或 `disassociate`（删关联） |
| `targetEntity` | 对方表的逻辑名或集合名 |
| `targetId` | 对方记录 GUID |

约束：

- 需要该环境授权 `data.write`（默认关闭）；关系名通过 `d365_metadata` 的 `many_to_many_relationships` 解析，这次读取需要 `metadata.read`；
- 每次写入弹确认卡片（环境、表、字段名与值；值截断 120 字符、最多 20 个字段）；有关联时卡片另列「Many-to-many changes」；
- `create` 带 `Prefer: return=representation`，`update` 带 `If-Match: *`；
- 审计写 `.d365/query/<时间戳>-data-write-<action>.json`，**只记字段名、不落值**；有关联时把关联请求也写进审计；
- 主记录先写，关联随后；某条关联失败不会回滚主记录，但会报 `relationship-partial`（含已写入 id 和失败明细），不会假装全部成功；
- 重复 `associate`、或 `disassociate` 一条本来就不存在的关联，记为跳过，不算失败；
- 不能删记录。

### 批量计划与执行

一次批准最多 **1000 条**，且只能在一个环境、一张表内。

```json
{ "action": "plan-batch", "entity": "contoso_systemconfiguration",
  "records": [
    { "values": { "contoso_key": "A", "contoso_value": "1" } },
    { "id": "<existing-guid>", "values": { "contoso_value": "2" } }
  ], "onError": "abort" }
```

- 每条 `{ id?, values, relationships? }`：有 `id` 走更新，没有走新建；可以混合；
- 更新 id 在计划阶段用 `data.read` 批量核对，目标中不存在的标记为 missing、执行时跳过，不拖垮整批；
- 超过 1000 条：拆成每批 ≤1000，逐批批准；超过 10000 条：先走 Dataverse 导入或数据迁移向导，仍要本工具就按 1000 一批，一次批一次确认；
- `plan-batch` 不写库；`execute` 前重新校验计划里的环境 URL 和 `data.write`，然后只弹**一张**确认卡；没有提问入口时报 `approval-required`，不静默执行；
- 计划文件放在 `.d365/data-batches`，带执行锁，防止同一批被重放；
- 记录逐条写入；`onError: "abort"` 遇第一条失败即停，`"continue"` 记录失败后继续；关联失败把该条标为 partial，不掩盖；
- 审计写 `.d365/query/<时间戳>-data-batch-*.json`，只记 id、动作和字段名，不落值。

---

## d365_data_sync

把一个环境的业务记录搬到另一个环境。默认**镜像**（源 GUID 即目标 GUID）：先 `plan` 只读预演，报告数据量、字段、lookup 情况、冲突、**权限是否开启**、是否 Bypass 插件，并列出「迁移条件、迁移字段、Bypass」三项等你确认；人确认后 `execute` 才写入。

| `action` | 作用 |
| --- | --- |
| `plan` | 生成只读计划并落文件，不写任何东西（默认） |
| `plan-update` | 生成**批量更新**计划（同一环境、按显式 id 清单改字段），不写任何东西 |
| `show` / `list` / `cancel` | 重看 / 列出 / 取消待执行计划 |
| `execute` | 弹确认卡片，批准后才写入 |

迁移前先定三件事（预演结果里会逐条列出，要改就重新 `plan`）：

1. **迁移条件**：`since`（时间窗口；`mode=new` 按 createdon、`mode=modified` 按 modifiedon；不带时区的写法按本地时间解释）、`filter`（OData `$filter`）、`ids`、`fetchXml` 任选；都不给就是**整表**（默认全部）。整表且数据量大时，预演会在「需要注意」里建议用 `since` / `filter` 缩小范围，并用 `maxRecords` 限制本次读多少条。
2. **迁移字段**：`fields` 不给就是**全部可写字段**。字段清单里**含主键**（`xxxid`）就等于保持 GUID 一致；**不含主键**时目标重新分配 GUID。（也可以用 `keepGuid` 显式覆盖。）
3. **Bypass 自定义插件**：默认**跳过**（`bypassPlugins: true`，写请求带 `MSCRM.BypassCustomPluginExecution`，目标环境的同步插件不跑，避免触发下游通知/集成）。要照常跑插件就传 `bypassPlugins: false`。

```json
{ "action": "plan", "source": "dev", "target": "sit",
  "entity": "account", "since": "2026-11-05T00:00:00+08:00", "maxRecords": 200 }
```

约束与行为：

- **保持 GUID**：跟着字段走（见上）；`keepGuid: false` 时由目标分配主键，批内引用按依赖顺序重映射，创建后二次 `PATCH` 补齐（环上的引用也走这一步）。
- **lookup 解析顺序**：先按 GUID 在目标找同一条；找不到再按主名精确匹配（命中 1 条记「按名称」，多条记「歧义」，0 条记「缺失」）。多态 lookup（`customerid` 这类）先在源环境确定它指向哪张表，不靠猜。
- **lookup 写入按导航属性名**：`@odata.bind` 的键是关系的导航属性名，不一定是字段逻辑名（自定义关系里 `contoso_approverid` 常绑到 `contoso_ApproverId`）。预演会从 `RelationshipDefinitions` 读这张映射，报告里单列「导航属性名与逻辑名不同」的字段；读不到时退回逻辑名，并在「需要注意」里提示。旧版本生成的计划没有这份映射，`execute` 会以 `stale-plan` 拒绝，重新 `plan` 即可。
- **冲突**：目标已存在同 GUID 时默认只报告不写；`conflict: "overwrite"` 才逐条 `PATCH`。
- **缺失引用**：默认这些记录不写并在报告里列出；`onMissingLookup: "null"` 清空该引用，`"fail"` 让整个计划拒绝执行。
- **写入选项**：`overriddencreatedon` 保留创建时间；默认带 `MSCRM.SuppressDuplicateDetection`；Bypass 默认开（确认卡片上会写明）。
- **权限**：`plan` 要求源和目标都有 `data.read`；`execute` 还要求目标有 `data.write`。预演的「权限（execute 需要）」段会直接告诉你目标环境还缺哪一项——缺 `data.write` 时 `execute` 会被拦下，先去设置页「权限」勾上。
- **落地**：计划在 `.d365/data-sync/plans`，执行记录在 `.d365/data-sync/runs`（含每条源 GUID → 目标 GUID 与失败原因）。
- 只新增/修改，**不删记录**；不搬审计字段（createdby/modifiedby 等），owner 按 `ownerMode`（`map` / `keep` / `caller`）处理。

### 子记录（`includeChildren`）

`plan` 会顺带检查哪些子表通过 1:N 关系引用了选中的记录，并**问你**要不要一起迁移——不会默认只搬当前表，也不会不吭声。

- `includeChildren: "ask"`（默认）：检测到子记录就弹问题，列出「子表 / 关系字段 / 条数」，由你选择一起迁移或只迁移当前记录；会话没有提问入口时直接报 `approval-required`，绝不静默跳过。
- `includeChildren: "include"`：把检测到的子表全部带上。
- `includeChildren: "exclude"`：只迁移选中的记录，计划里写明「子记录已排除」。

子记录按「先父后子」写，父记录先落库，子记录通过源 GUID → 目标 GUID 的映射绑定父 lookup（`keepGuid: false` 时也一样），不需要你手工补引用。

- `childDepth`：最多追几层，默认 **5**，上限 5。层数是上限，不是必须走满——**某一层没有记录就停**，不会空转。
- `maxChildRecords`：子记录总条数上限，默认 1000。超过就在 plan 阶段拒绝并给出 `child-record-limit`，不会截断一半。
- 跳过 `activityparty`、`ownerid`、审计/队列类表：它们不是业务意义上的子记录，数量却可能远超父记录。
- 目标环境没有这张子表时，该候选不会出现在问题里（搬过去只会失败）。
- 计划里子记录问题未回答时，`execute` 会以 `children-undecided` 拒绝，避免只写父记录造成半迁移。

### N:N 关联（`includeRelationships`）

N:N 关联不占字段，迁移时很容易被漏掉。`plan` 会检测选中记录（以及一起迁移的子记录）所在的 N:N 关系，并**问你**要不要重建。

- `includeRelationships: "ask"`（默认）：检测到关联就弹问题，列出「关系 / 对方表 / 条数」；会话没有提问入口时直接报 `approval-required`，绝不静默跳过。
- `"include"`：全部重建；`"exclude"`：只复制记录，计划写明关联已排除。
- `maxAssociations`：关联总数上限，默认 1000；超过在 plan 阶段报 `relationship-limit`，不截断。
- 关联的对方记录**必须已经在目标环境存在**：先按同 GUID 找，找不到再按主名精确匹配；解析不到的关联会记入计划并跳过（`onMissingLookup: "fail"` 时在写入前整体拒绝）。
- 只建关联、不删关联；也不自动迁移「被关联的第三张表」。
- 记录全部写完后才建关联；失败逐条记进执行记录（`association` 计数与失败明细），主记录不回滚。
- 计划里关联问题未回答时，`execute` 以 `relationships-undecided` 拒绝。

### 批量更新（`plan-update`，同一环境）

改一个环境里已经存在的多条记录，不涉及跨环境。形态和迁移一样是两段式：`plan-update` 只读预演，`execute` 弹卡片批准。

```json
{ "action": "plan-update", "environment": "dev", "entity": "account",
  "ids": ["22222222-2222-2222-2222-222222222222", "33333333-3333-3333-3333-333333333333"],
  "values": { "donotemail": true }, "rationale": "关闭这几个测试账号的邮件" }
```

| 参数 | 说明 |
| --- | --- |
| `environment` | 在哪个环境改（必填，批量更新只改一个环境） |
| `ids` | 待改记录的主键，**必须显式给出**（去重，上限 1000 条） |
| `values` | 字段逻辑名 → 新值；只支持标量字段 |

约束与行为：

- **不接受 `filter` / `fetchXml`**：改错一批记录没有撤销键。先用 `d365_data action=query` 查出 id，再传进来。
- **只支持标量字段**：lookup 需要按导航属性名绑定，用 `d365_data_write` 单条改更可靠；传 lookup 会以 `lookup-unsupported` 拒绝。
- 预演会读出现有值做 **before → after** 预览（前 5 条），列出找不到的 id、写入选项（Bypass / 抑制重复检测 / 并发），并列出「记录范围、更新字段、Bypass」三项等你确认。
- **权限**：`plan-update` 要求该环境有 `data.read`（要读现有值）；`execute` 还要求 `data.write`，且人在确认卡片上批准。
- 执行记录在 `.d365/data-sync/runs`（含每条 id 与失败原因）；同样**只改不删**。

---

## d365_roles

查和改 Dataverse 安全角色。安全模型是「角色 → 权限 → 表 × 深度」三段，这个工具把三段都摊开：谁拥有某个角色（含通过团队继承的人）、某个用户有哪些角色、某个角色能对哪些表做什么、以及要改哪一条。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | 见下 | 必填 | 读：`roles` / `who-has-role` / `user-roles` / `role-privileges`；写入计划：`plan-assign-role` / `plan-remove-role` / `plan-add-privileges` / `plan-remove-privileges`；计划管理：`list` / `show` / `cancel` / `execute` |
| `environment` | string | 默认环境 | |
| `role` | string | — | 角色名或 `roleid`。同名角色在多个业务部门各有一份 |
| `businessunit` | string | — | 业务部门名或 GUID：把同名角色钉到某一部门（如 `AP`） |
| `user` | string | — | GUID、`user@contoso.com` 或姓名。查询时模糊匹配，写入要求唯一 |
| `team` | string | — | 团队 GUID 或名称；给了 `team` 就按团队处理 |
| `entity` | string | — | `role-privileges` 只看某张表，例如 `account` |
| `privileges` | array | — | `plan-add-privileges` / `plan-remove-privileges` 要处理的权限：`"prvWriteAccount"` 或 `{"name":"prvWriteAccount","depth":"global"}` |
| `name` / `filter` / `top` | | | `roles`：按名称包含匹配，或直接给 OData `$filter`；`top` 默认 200、最多 1000 |
| `planId` | string | — | `show` / `cancel` / `execute` 的计划 id |
| `rationale` | string | — | 为什么改，会写进计划和变更记录 |

```json
{ "action": "roles", "environment": "dev", "name": "Data Stewards" }
{ "action": "who-has-role", "environment": "dev", "role": "Data Stewards", "businessunit": "AP" }
{ "action": "user-roles", "environment": "dev", "user": "user@contoso.com" }
{ "action": "role-privileges", "environment": "dev", "role": "Salesperson", "businessunit": "AP", "entity": "account" }
{ "action": "plan-assign-role", "environment": "dev", "role": "Data Stewards", "businessunit": "AP", "user": "user@contoso.com", "rationale": "加入数据治理组" }
```

输出读法：

- `who-has-role` 把「直接拥有」和「通过团队继承」分成两段。只数直接的人会漏掉团队带来的人；只数两者之并又会让「他为什么能看到」失去线索。
- `role-privileges` 是一张「表 × 八种权限」的表，单元格是深度词：**本人**（只有自己拥有的记录）、**本部门**、**本部门及下级**、**组织**（整个环境）。空白表示没有这项权限。
- 权限是位标志，不是 1..8 的序号：本组织实测 `prvReadAccount` = 1、`prvWriteAccount` = 2、`prvAppendAccount` = 4、`prvAppendToAccount` = 16、`prvCreateAccount` = 32、`prvDeleteAccount` = 65536、`prvShareAccount` = 262144、`prvAssignAccount` = 524288。工具翻译成词，不用背这些数。
- 一个权限可能覆盖多张表（`prvReadAccount` 同时管 `account` 与 `customeraddress`），所以行数会多于「权限条数」——这是对的，不是重复。

改名要注意的三件事：

1. **同名角色按业务部门各存一份**。UAT 的 `Data Stewards` 有 16 份，权限各算各的。写入时必须能定位到唯一一条：加 `businessunit`，或直接用 `roleid`；否则报 `ambiguous-role` 并列出候选。
2. **写入是两段式**。`plan-*` 只读、只出计划（落在 `.d365/pending-writes/`）；`execute` 前先校验「改安全角色」能力，再在对话里弹确认卡片，批准后才写，写完整条操作落到 `.d365/changes/`。
3. **权限变更是高危**。一次误操作可以把数据开给不该看到的人，所以 `role.admin` 默认关闭，且不提供「按 filter 批量改」——必须给显式的角色/用户/团队与权限名。

读取需要「读取业务数据」（`data.read`）；写入需要「改安全角色」（`role.admin`，默认关闭）。`role-privileges` 一次会读上千条权限，属正常：一个角色通常有 2000–18000 条权限记录。

---

## d365_invoke

调一条 Dataverse 消息（action 或 function），返回 HTTP 状态与响应体——用来复现一次失败，或看某条消息到底返回什么。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `message` | string | — | 必填，消息名，例如 `WinOpportunity`、`contoso_DoSomething` |
| `method` | `POST` \| `GET` | `POST` | `POST`=action（可带请求体）；`GET`=function（参数按 OData 别名拼进 URL，不能绑定记录） |
| `entity` | string | — | 绑定 action 时必填：记录的实体集名（如 `accounts`） |
| `id` | string | — | 绑定 action 时必填：记录主键 GUID |
| `parameters` | object | — | `POST` 为请求体（action 的输入参数）；`GET` 为 function 的命名参数（值会按 OData 字面量格式化） |
| `environment` | string | 默认环境 | |
| `rationale` | string | — | 为什么要调这条消息，会写进产物与执行记录 |

```json
{ "message": "RetrieveTotalRecordCount", "method": "GET", "parameters": { "EntityNames": ["account"] } }
{ "message": "WinOpportunity", "entity": "opportunities", "id": "<guid>", "parameters": { "Status": 3 } }
```

**权限按方法分**：`GET` function 是读，走「读取业务数据」（`data.read`）；`POST` action 需要「调用消息」（`message.invoke`，默认关闭）**和**「修改业务数据」（`data.write`）——消息由目标环境的插件实现，可能写数据。POST 每次都在对话里弹确认卡，写明环境、路径、请求体；**调用失败不抛异常**，而是把 HTTP 状态、错误码和响应体原样返回——那正是复现问题时最需要的部分。

---

## d365_flows

查 Power Automate 云流。云流在 Dataverse 里就是 `workflow` 表 `category = 5` 的行，所以它和经典工作流同表、同权限、走同一套认证——**不需要 Power Automate 的 API 权限**。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | `list` \| `show` \| `refs` | `list` | `list` 目录；`show` 一条流程的骨架；`refs` 哪些流程碰某张表 |
| `name` | string | — | `show`：流程名称（精确匹配，先 `list` 拿到） |
| `flowId` | string | — | `show`：`workflowid`（GUID），名称有重名或含特殊字符时用它 |
| `entity` | string | — | `refs` 必填：表逻辑名（如 `account`、`contoso_determinationlogictable`） |
| `filter` | string | — | `list`：附加 OData `$filter`，例如 `"statecode eq 1"` 只看已开启的 |
| `top` | integer | 50 | `list` 返回行数（最多 500） |
| `scanLimit` | integer | 1000 | `refs` 最多扫描多少条流程（最多 2000）；流程多时会逐页读 `clientdata` |
| `environment` | string | 默认环境 | |

```json
{ "action": "list", "environment": "dev", "filter": "statecode eq 1", "top": 20 }
{ "action": "show", "environment": "dev", "name": "Contoso Opportunity Research Flow" }
{ "action": "refs", "environment": "dev", "entity": "account" }
```

`show` 输出：状态、托管、触发器（含「当记录创建或更新，范围：组织，过滤列：…，条件：…」这类细节）、动作数、涉及的表、连接器、连接引用，再给一张步骤表（只列前 40 个动作，其余见产物）。步骤路径用 ` > ` 表达嵌套，`（否则）`、`（caseName）` 标出分支。

四件事值得知道：

1. **`primaryentity` 全是 `none`**。云流不绑定单表，所以 `d365_metadata resource=workflows` 里看不出它碰哪张表；表名藏在 `clientdata` 的每个动作参数里（`entityName`），`refs` 就是把它们全解析出来反查。这一步没有服务端过滤可用，只能逐条读定义。
2. **运行历史不在 Dataverse**。失败在第几次、卡在哪个动作、耗时多少，这些只在 Power Automate 服务侧（`api.flow.microsoft.com`，另一套 audience 与 `Flow.Read.All`）。这个工具只到「定义」层：谁定义了、怎么触发、碰哪些表、用哪些连接。
3. **没纳入解决方案的云流也在**。它们落在默认解决方案里（`ismanaged = false`），`list` 能查到、`refs` 能扫到；要不要进解决方案是 ALM 的事，不是可见性问题。
4. `refs` 的输出会写「扫描 N/M 条」——扫描是上限内全量，`scanLimit` 调小会明确告诉你只扫了一部分，不会把截断说成「没有」。

---

## d365_reports

本机产物与占用。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | `list` \| `view` \| `cleanup` \| `compact` | `list` | |
| `file` | string | — | `view` 的文件：`.d365` 下的相对路径（`query/xxx.json`）或文件名 |
| `offset` | integer | 0 | `view` 从第几行开始（0 基） |
| `match` | string | — | `view` 只显示包含该字符串的行（不区分大小写），在大 JSON 里找一条 GUID 用这个 |
| `wrap` | integer | 400 | `view` 每行超过多少字符折行，0 表示不折行 |
| `pretty` | boolean | `.json` 为 true | `view` 是否把 JSON 缩进展开 |
| `target` | `snapshots` \| `reports` \| `diffs` \| `query` \| `changes` \| `all` | `all` | `cleanup` 的范围 |
| `dryRun` | boolean | **true** | 只预演；确认后传 `false` 才删 |
| `limit` | integer | 15 / 60 | `list` 每类列多少条；`view` 最多显示多少行（上限 2000） |

```json
{ "action": "cleanup", "target": "query" }
{ "action": "cleanup", "target": "query", "dryRun": false }
{ "action": "compact" }
{ "action": "view", "file": "query/2026-11-09T04-03-33-467Z-data-count.json" }
{ "action": "view", "file": "query/layers-uat.json", "match": "contoso_taxcategoryos", "offset": 40 }
```

`view` 只读 `.d365` 目录内的文件：绝对路径越界会被拒绝，而不是悄悄去读别的文件。大 JSON 默认缩进展开，配 `match` 找一条 GUID 比翻行号快。

清理只碰 `.d365/` 下的已知子目录，删前逐个校验路径前缀；`waivers.json`、`pending-writes/`、配置文件永不被删。

`reports` 按**一份报告**计数而不是按文件：每次分析写的是 `.json` + `.md` 一对，按文件算会让「保留 20 份」实际只留 10 份。

---

## d365_metadata_write

元数据变更。**`plan-*` 只读**，生成计划；`execute` 在对话里弹确认卡片后才写入。

| `action` | 需要的参数 | 作用 |
| --- | --- | --- |
| `policy` | — | 看各环境已授权的能力 |
| `plan-add-options` | `optionSet` 或 `entity`+`attribute`、`labels` | 新增选项值；代码按 `\|` 前部分去重，值从当前最大值 +1 顺延。标签语言取 `language`（默认 1033） |
| `plan-relabel` | `optionSet` 或 `entity`+`attribute`、`updates` | 改选项标签。只改 `language` 那一种语言，`MSCRM.MergeLabels: true` 保留其它语言已有标签 |
| `plan-option-delete` | 同上、`values`、`acknowledge: true` | 删除选项值（高危） |
| `plan-add-attribute` | `entity`、`schemaName` | 新增字段，类型见下 |
| `plan-update-attribute` | `entity`、`attribute`、要改的项 | 改显示名 / 描述 / 必填级别 |
| `plan-delete-attribute` | `entity`、`attribute`、`acknowledge: true` | 删除字段（高危） |
| `plan-update-entity` | `entity`、`displayName` | 改表显示名与描述 |
| `plan-view-columns` | `view`、`addColumns` / `removeColumns` | 增删系统视图的列 |
| `plan-remove-layer` | `component`、`componentType`（11 类，见本节末）、`acknowledge: true` | 移除组件最上面的未受管自定义层（高危） |
| `plan-create-solution` | `solution`、`publisher`；可选 `friendlyName`、`version`、`description` | 新建**未受管**解决方案；版本默认 `1.0.0.0`，发布者必须已存在 |
| `plan-update-solution` | `solution`；可选 `friendlyName`、`version`、`description` | 改未受管解决方案的显示名 / 版本 / 描述；没有变化时不生成操作 |
| `plan-add-solution-components` | `solution`、`components`（每项 `componentType`、`objectId`，可选 `name`） | 把已有组件加入未受管解决方案；只增不减，已在方案内 / 受管 / 重复的条目跳过并给出原因；单次最多 200 条 |
| `plan-create-custom-api` | `customApi`（`uniqueName`、`bindingType` 等）、`solutionUniqueName` | 在选定的未受管解决方案里新建 Custom API；请求参数与响应属性随主记录一次深插入 |
| `plan-update-custom-api` | `customApi.uniqueName`、要改的字段 | 只改显示名 / 描述 / 可见性 / 执行权限 / 插件类型，以及新增或改描述的请求参数、响应属性；绑定、函数标记、处理步骤和已保存参数的类型不可变 |
| `list` | — | 列待确认计划 |
| `execute` | `planId` | 弹确认卡片，批准后执行 |
| `cancel` | `planId` | 取消待确认计划 |

公共参数：

| 参数 | 说明 |
| --- | --- |
| `environment` | 目标环境 key |
| `solutionUniqueName` | **必填**：用户在当前对话里选定的未受管解决方案唯一名。不会回退到设置页默认值，省略会报 `solution-required`。名字不存在或受管也直接报错 |
| `rationale` | 变更理由，写进计划与变更记录 |
| `force` | `execute`：跳过「环境正在发布/导入」检查，只用于确认那条记录是残留 |

`plan-create-solution` / `plan-update-solution` 用 `solution` 指定目标解决方案，不读 `solutionUniqueName`；`managed` 只接受 `false`，受管解决方案在计划阶段就会被拒绝。两者分别需要 `solution.create` / `solution.update` 能力。

`plan-add-solution-components` 同样用 `solution` 指定目标方案，不读 `solutionUniqueName`。它只做加法：每个条目对应一次 `AddSolutionComponent`，带 `AddRequiredComponents: false`、`DoNotIncludeSubcomponents: true`，因此不会从原方案移除任何组件、不会静默拖入依赖，也不改组件定义。`componentType` 用数字（1 表、2 字段、26 视图、29 工作流、60 表单、61 Web 资源等），`objectId` 是目标环境的 `solutioncomponents.objectid` GUID。计划阶段会跳过已在目标方案中的、受管的（能读到标记时）和重复的条目；受管方案直接拒绝。执行逐条继续，失败的条目列在结果里，需要 `solution.component.add` 能力。

`plan-create-custom-api` / `plan-update-custom-api` 把 Custom API 当作元数据：创建是一次 `POST customapis`，请求参数与响应属性放在 `CustomAPIRequestParameters` / `CustomAPIResponseProperties` 里一起插入；更新只发送实际变化的字段。`customApi` 的主要字段：

| 字段 | 说明 |
| --- | --- |
| `uniqueName` | 必填，`<发布者前缀>_<名称>`；必须与目标解决方案发布者的前缀一致，否则计划阶段报 `customapi-prefix-mismatch` |
| `displayName` / `description` | 显示名与描述；创建时显示名默认等于 `uniqueName` |
| `bindingType` | `global` / `entity` / `entitycollection`，默认 `global`；创建后不可改 |
| `boundEntity` | 绑定表的逻辑名；`entity` / `entitycollection` 必填，`global` 不能填 |
| `isFunction` | 是否为 GET 式函数；创建后不可改 |
| `allowedStepType` | `none` / `asynconly` / `syncandasync`；创建后不可改 |
| `pluginType` | 插件类型全名，如 `Contoso.Plugins.ApproveOrder` |
| `isPrivate` / `executePrivilege` | 是否在制作界面隐藏；调用方需要的权限名 |
| `inputs` / `outputs` | 参数数组：`uniqueName`、`displayName`、`description`、`type`、`optional`（仅 inputs）、`entity`（仅 entity / entityreference） |

`type` 支持 `boolean`、`datetime`、`decimal`、`entity`、`entitycollection`、`entityreference`、`float`、`integer`、`money`、`picklist`、`string`、`stringarray`、`guid`。参数保存后 `type`、`optional`、`entity` 都不可改；要改只能在制作门户删除后重建。本轮不支持删除 Custom API。读取现状用 `d365_metadata` 的 `custom_apis`，并可用 `expand=CustomAPIRequestParameters(...)` 带出参数。

所有元数据计划（`plan-add-options` … `plan-update-entity`、`plan-remove-layer`）都必须带 `solutionUniqueName`，而且必须是用户在当前对话里确定的那个：

- 用户点头用设置页的默认解决方案 → 传默认名；
- 用户给出别的名字 → 传那个名字；
- 还没有 → 先用 `plan-create-solution` 建，再把新名字传进来。

计划文本和确认卡片都会显示“解决方案：X”；`execute` 前会再校验它仍然存在且未受管。没传、传错、传受管的名字都会被拒绝，不会被悄悄替换成默认值。

如果对比后发现**没有任何改动**，工具会直接返回“无变化”，既不要求解决方案，也不会把这条元数据带进任何解决方案。

`plan-add-attribute` 的类型与参数：

| `fieldType` | 额外参数 | 默认 |
| --- | --- | --- |
| `string` | `maxLength` | 100 |
| `memo` | `maxLength` | 2000 |
| `integer` | — | — |
| `decimal` | `precision` | 2 |
| `money` | `precision` | 2 |
| `boolean` | — | True/False 标签 |
| `datetime` | — | 日期+时间 |

`requiredLevel`：`None` / `Recommended` / `Required`；`language` 默认 1033（中文环境用 2052）。

```json
{ "action": "plan-add-options", "environment": "dev", "optionSet": "contoso_taxcategoryos",
  "labels": ["AD3|Andorra: Tax Register Number (NRT)", "AE1|UAE: TRN"] }
```

```json
{ "action": "plan-add-attribute", "environment": "dev", "entity": "account",
  "schemaName": "contoso_CustomerTier", "fieldType": "string", "maxLength": 120,
  "displayName": "客户等级", "requiredLevel": "None" }
```

```json
{ "action": "execute", "planId": "mw04aul6-1ci6aa" }
```

`plan-remove-layer` 只删**最上面那一层、且必须显示为 `Active`**（未受管的自定义层），删完由下面那层重新生效。支持 `d365_layers` 认识的全部组件类型：

| `componentType` | `component` 取什么 | 执行后发布范围 |
| --- | --- | --- |
| `Entity`（默认） | 表逻辑名 | 该表 |
| `Attribute` | 字段逻辑名（配 `entity`） | 该表 |
| `OptionSet` | 全局选项集名称 | 该选项集 |
| `SystemForm` | 表单名称 | 表单所属的表（不归属任何表时不指定） |
| `SavedQuery` | 视图名称 | 视图所属的表 |
| `Workflow` | 流程名称 | 全量发布 |
| `WebResource` | Web 资源名称 | 全量发布 |
| `PluginAssembly` | 程序集名称 | 全量发布 |
| `PluginType` | 类型全名 | 全量发布 |
| `SdkMessageProcessingStep` | 步骤名称 | 全量发布 |
| `CustomAPI` | 唯一名 | 全量发布 |

| 参数 | 说明 |
| --- | --- |
| `componentType` | 见上表，默认 `Entity` |
| `component` | 见上表 |
| `entity` | `componentType: Attribute` 时必填：字段所属的表 |

计划会写出层栈、被删的层、以及之后生效的是哪一层（没有下层就是「系统定义」）。最上层若不是 `Active` 会直接拒绝：那种层属于某个解决方案，要在解决方案里移除组件，或导入一个新 patch 覆盖它。删层不可恢复，执行后按上表的范围发布——只有能确定归属时才发布单张表，其余走全量发布（慢一点但不会漏）。

写入细节、确认卡片、发布范围见 [permissions.md](permissions.md)。

---

## d365_workflow_write

经典工作流、操作、业务规则：改名 / 改描述（仅未受管且未激活）、启用 / 停用（不看受管）、调用自定义操作。XAML、scope、mode 不在这里改——那是设计器的活。

| `action` | 做什么 | 需要 |
| --- | --- | --- |
| `plan-update` | 改 `name` / `description`；要求未受管且未激活 | `workflow.write` |
| `plan-setstate` | `state=active` / `inactive`；改的是 `type=2` 激活行 | `workflow.write` |
| `plan-invoke-action` | 按 `actionName` 调自定义操作，可配 `entity` + `recordId` 绑定记录 | `message.invoke` + `data.write` |
| `list` / `execute` / `cancel` | 查看 / 确认执行 / 删除计划 | 执行时再校验能力 |

用 `workflow` 传名称，重名时用 `workflowId`。`plan-update` 遇到受管定义报 `workflow-unmanaged-required`，遇到已激活报 `workflow-not-draft`；`plan-setstate` 忽略受管，但找不到激活行时报 `workflow-activation-missing`；同名多定义报 `workflow-ambiguous`。

调用操作走和 `d365_invoke` 相同的路径规则：不绑定时是 `POST contoso_DoSomething`，绑定时是 `POST accounts(<id>)/Microsoft.Dynamics.CRM.contoso_DoSomething`，请求体就是 `parameters`。执行前仍在对话框确认；工作流改动不需要发布。

```json
{ "action": "plan-update", "environment": "dev", "workflow": "Contoso Approval", "name": "Contoso Approval v2" }
```

```json
{ "action": "plan-setstate", "environment": "dev", "workflow": "Contoso Approval", "state": "active" }
```

`d365_flows` 只读云流；这里读写的是经典 `workflow` 表（category 0-3）。计划、确认与变更记录见 [permissions.md](permissions.md)。

---

## d365_plugin_write

替换已有插件程序集的 DLL 字节。**只换二进制**：不注册类型、不注册步骤、不改映像、不启停、不删除。首次注册仍用插件注册工具或部署流水线——半注册（只有 DLL 没有步骤）比明确拒绝更糟。

| `action` | 做什么 | 需要 |
| --- | --- | --- |
| `plan-update-assembly` | 读本地 DLL，生成替换计划 | `plugin.write` |
| `list` / `execute` / `cancel` | 查看 / 确认执行 / 删除计划 | 执行时再校验能力 |

规则：

- 程序集必须已存在。找不到报 `assembly-not-found`，并提示先用插件注册工具注册；本工具不创建程序集。
- 受管程序集拒绝（`assembly-managed`）；同名多个报 `assembly-ambiguous`。
- DLL 必须存在、非空、以 `MZ` 开头、≤16 MB；版本号（可选）必须是四段数字。
- 计划里带 DLL 的 base64、SHA-256、大小和版本：确认卡展示的就是将要发送的内容。
- 执行只 `PATCH pluginassemblies(<id>)`，提交 `content`，传了 `version` 才一起提交；不发布。
- 执行前后各读一次类型/步骤数量，结果里报告“未变化”，证明没有动注册。

```json
{ "action": "plan-update-assembly", "environment": "dev", "assembly": "Contoso.Plugins", "dllPath": "E:\\src\\Contoso.Plugins\\bin\\Release\\Contoso.Plugins.dll", "version": "1.2.3.4" }
```

```json
{ "action": "execute", "planId": "<plan id>" }
```

**DLL 来源**：用户指定的本地 DLL，或本地源码编译出的 DLL。两者都没有时工具拒绝并让用户手动注册；不会反编译源码来凑注册文件。

---

## d365_diagnose

运行时诊断，一个 `action` 下面三组：环境现在忙不忙（`health`）、失败的是哪些、为什么（`trace-*`）、时间花在哪（`perf-*`）。它们都读业务数据（`plugintracelogs`、`asyncoperation` 等），需要「读取业务数据」（`data.read`）。

| `action` | 回答什么 |
| --- | --- |
| `health` | 现在动这个环境安全吗 |
| `trace-list` | 窗口内有哪些跟踪 |
| `trace-get` | 某一条跟踪里到底是什么 |
| `trace-summary` | 哪些失败在重复，按签名归并 |
| `trace-stages` | 一次调用内部时间花在哪一段 |
| `perf-hotspots` | 时间都花在哪（按合计聚合） |
| `perf-slowest` | 哪几次调用最慢 |
| `perf-trend` | 按小时 / 天怎么变 |

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `action` | 上述八个之一 | 必填 | |
| `traceId` | string | — | `trace-get` / `trace-stages` 必填：`plugintracelogid`（通常来自 `trace-list`，或 `perf-slowest` 的 `trace` 列） |
| `hours` | number | 24（`health`、`trace-*`）；72（`perf-*`） | 回看小时数；`trace-*` 最多 720，`perf-*` 最多 720 |
| `entity` | string | — | `trace-*` / `perf-*`：只看某张表上的调用（`primaryentity`，如 `account`） |
| `typename` | string | — | `trace-*` / `perf-*`：只看某个插件类型；支持 contains，例如 `ContactSearch` |
| `message` | string | — | `trace-*` / `perf-*`：只看某个消息（`messagename`，如 `Create`） |
| `exceptionOnly` | boolean | **true** | `trace-*`：默认只看抛了异常的跟踪；传 `false` 连成功执行一起看 |
| `includeConfig` | boolean | false | `trace-get`：是否返回 `configuration` / `secureconfiguration` / `profile`（默认 false，这些字段可能含明文密钥） |
| `top` | integer | 20 | `trace-list` 返回行数（最多 200）；`trace-summary` 分析的样本上限（默认 300，最多 500）；`perf-*` 返回行数 / 组（默认 20，最多 100） |
| `minDuration` | number | — | `perf-*`：只看耗时不低于这个毫秒数的调用 |
| `filter` | string | — | `perf-*`：附加 `$filter` |
| `bucket` | `hour` \| `day` | `hour` | `perf-trend` 的桶大小 |
| `environment` | string | 默认环境 | `trace-*` / `perf-*` |
| `environments` | string[] | — | 任意 action：一次查多个环境 |
| `allEnvironments` | boolean | false | 任意 action：全部环境 |

`health` 用 `environments` / `allEnvironments` 选环境；单个 `environment` 是 `trace-*` / `perf-*` 的选择方式。

### action=health

环境健康：「现在动这个环境安全吗」。`hours`（默认 24）是失败作业的回看小时数。

```json
{ "action": "health", "allEnvironments": true, "hours": 24 }
{ "action": "health", "environments": ["sit"] }
```

每环境给出：版本、组织名、排队中（Ready）、挂起作业数（Suspended）、近期失败数（按作业名合并）、正在导入/发布的解决方案、最近安装的解决方案、**插件跟踪级别**（组织 `plugintracelogsetting`：关闭 / 仅异常 / 全部）。

失败判定用的是 `statecode 3`（Completed）**且** `statuscode 31`（Failed）：同一个 Completed 下还有 30 Succeeded、32 Canceled，只看 `statecode` 会把成功的作业算成失败，也会把成功的作业列进失败清单。

同一份「正在导入/发布」判定也被写入前的预检查复用。

读不到作业数据时不报 0：如果环境没勾「读取业务数据」，排队 / 挂起 / 失败三列显示 `—`，并在表下写明原因。以前这种情况会被吞成「0 个失败」，在排查时给出假的安全结论。

### action=trace-*

读插件跟踪日志：谁跑了、跑了多久、为什么抛。

```json
{ "action": "trace-summary", "environment": "sit", "hours": 168 }
{ "action": "trace-list", "entity": "contact", "message": "Create", "hours": 48 }
{ "action": "trace-get", "traceId": "44444444-4444-4444-4444-444444444444" }
{ "action": "trace-stages", "traceId": "44444444-4444-4444-4444-444444444444" }
```

四件事值得知道：

1. **成功执行的 trace 存空串，不是 null**。只写 `exceptiondetails ne null` 会把成功执行也当失败列出来，所以「只看失败」实际是 `ne null` 且 `ne ''`。
2. `trace-summary` 按「插件类型 + 消息 + 表 + 异常首行」归并签名，300 条失败通常只有几个签名；签名一样就是同一个 bug 在反复发生。
3. 插件会把自己的凭据写进 messageblock（`secureConfig` 里的 `ClientSecret`），`trace-list` / `trace-get` / `trace-summary` / `trace-stages` 四个动作在输出和产物里都会屏蔽成 `***` 并告诉你屏蔽了几处。**跟踪日志按业务数据处理**，需要「读取业务数据」（`data.read`）。
4. `trace-stages` 只靠插件自己写进 messageblock 的时间戳（`Time Stamp:- 11/16/2026 06:10:25` 或 `06:10:25.123`），按时间戳间隔排序，给出「最大的一段」——所以它只能回答「时间花在哪一段」，回答不了「为什么这段慢」。插件没写两个以上时间戳时它会直说拆不出来，而不是给个空表。

### action=perf-*

按插件执行耗时做聚合：时间花在哪些插件上（`perf-hotspots`）、最慢的是哪几次（`perf-slowest`）、每小时怎么变（`perf-trend`）。数据同样来自 `plugintracelogs`，属于业务数据，需要「读取业务数据」（`data.read`）。每行聚合结果都带次数、合计、p50、p95 与最慢。

```json
{ "action": "perf-hotspots", "environment": "dev", "hours": 168, "top": 10 }
{ "action": "perf-slowest", "environment": "dev", "entity": "account", "top": 5 }
{ "action": "perf-trend", "environment": "dev", "hours": 72, "bucket": "hour" }
```

三件事值得知道：

1. **`perf-hotspots` 按「合计」排序，回答的是「时间都花在哪」，不是「哪一条最慢」**。一条 2 分钟但只跑 1 次的插件，和 78 次各 1.5 秒的插件，合计可以一样；想知道谁贡献了总量看 `perf-hotspots`，想知道最差的一次看 `perf-slowest`。
2. 样本上限 5000 条，输出会写明窗口、样本量与**跟踪级别**。跟踪级别是「关闭」或「仅异常」时成功调用根本不写日志，这时的分布只代表有记录的那部分——它会直接这么告诉你，而不是给一个看起来完整的表。
3. `perf-slowest` 的 `trace` 列就是 `plugintracelogid`，拿它去 `d365_diagnose action=trace-stages` 拆这一次调用内部的时间戳间隔。
