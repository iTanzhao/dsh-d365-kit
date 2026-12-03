# 版本记录

**[English](CHANGELOG.md)** | 简体中文

版本语义：修 bug 升 patch，加工具/加能力升 minor。0.x 期间改名或改动工具面也升 minor，并在小节开头写 **Breaking**。

## 0.51.1

- 权限页：两个按钮合并为每个环境一个“全部权限”复选框。勾选=全部能力，取消=全部不授权，部分授权显示半选状态。仍然只改草稿，点“保存权限”才生效。

## 0.51.0

配置页从首屏开始跟随 DSH 的语言；权限页可以一键勾选某个环境的全部能力。

- 不再等 `locale` 服务才确定语言：加载时先读 `<html lang>`（再退到 `navigator.language`），DSH 是中文时首屏就是中文，不会先渲染英文再等回调。
- 启动时请求一次中英两套字典（Host 无论请求哪种语言都会同时返回），之后 `locale` 服务或 `locale/change` 事件任一变化都会重新获取并重渲染。翻译不再依赖单次注入是否成功。
- 权限页：每个环境新增“全选”“全不选”。只改草稿，点“保存权限”才落盘；空数组仍然表示“该环境什么都不授权”。按钮旁提示本次选择包含多少项高危能力。
- 新增文案中英各三条；不新增权限能力，无后端改动。

## 0.50.0

新增 `d365_plugin_write`：只替换已有插件程序集的 DLL，别的一律不动。

- 新工具，含 `plan-update-assembly` 与 `list` / `execute` / `cancel`。计划里带 DLL 的 base64、SHA-256、大小和版本；`execute` 发出的就是确认卡上展示的那份内容。
- 程序集必须已存在。找不到直接拒绝（`assembly-not-found`），并提示先手动注册——本工具从不创建程序集、类型、步骤或映像。受管程序集（`assembly-managed`）和同名多结果同样拒绝。
- 只 `PATCH pluginassemblies(<id>)` 提交 `content`（计划了版本才带 `version`）。执行前后统计类型/步骤数量并报告“未变化”；不发布，也不做旧 DLL 备份。
- 新能力 `plugin.write`，默认关闭，执行时重新校验。
- DLL 来源：用户指定的本地 DLL，或本地源码编译出的 DLL；两者都没有就保持手动注册。

## 0.49.0

`d365_metadata_write` 支持把已有组件加入未受管解决方案，只增不减。

- 新动作 `plan-add-solution-components`：传目标 `solution` 和显式 `components` 清单（`componentType`、`objectId`，可选 `name`）。计划会列出要添加的组件，以及每条被跳过的原因。
- 只碰未受管目标：受管解决方案在计划阶段直接拒绝。已在方案中的、本次请求重复的、能读到受管标记且为受管的条目，都会带原因跳过。
- 执行时调用 `AddSolutionComponent`，固定 `AddRequiredComponents: false`、`DoNotIncludeSubcomponents: true`；不从任何方案移除内容，也不静默拖入依赖。单条失败不影响其余条目，失败会列在结果里。
- 新能力 `solution.component.add`，默认关闭，执行时重新校验。单个计划最多 200 个组件。

## 0.48.1

排障 skill 把“要不要看 DLL 代码”变成必须先问的决策，不再默认反编译。

- 跟踪日志、注册信息和消息复现都解释不了时，skill 要求先停下，让用户在 A 远程 Git 源码、B 本地源码、C 反编译里选一个，顺序固定。
- 只有用户明确选 C 才反编译；优先本机已装的 `ilspycmd`/`ikdasm`，不联网下载反编译工具，不执行 DLL，记录版本与 SHA-256，结束后删除产物。
- 选 A/B 但版本对不上时回到用户确认，不会自动转成 C。
- 双语排障指南同步该规则，并加测试锁定 skill 文本里的 A → B → C 顺序。

## 0.48.0

`d365_data_write` 可以先做批量计划，再一次批准写入，不用每条记录弹一张卡。

- 新增 `plan-batch` 与 `execute`：`plan-batch` 逐条校验、解析表、核对更新 id，把计划写成文件但不写库；`execute` 重新校验计划里的环境 URL 和 `data.write`，只弹一张确认卡后执行。
- 一次批准最多 1000 条，且只在一个环境、一张表内。更大的量必须拆成每批 ≤1000；超过 10000 条时错误信息建议走 Dataverse 导入或数据迁移向导，同时仍允许“拆批 + 逐批批准”的走法。
- 更新 id 在计划阶段用 `data.read` 批量核对；目标中不存在的标记为 missing、执行时跳过，不会拖垮整批。
- 计划放在 `.d365/data-batches`，带执行锁。`onError` 可选 `abort`（默认）或 `continue`；关联失败把该条标为 partial，不掩盖。审计只记 id、动作和字段名，不落值。
- 不新增权限：有更新时计划阶段需要 `data.read`，执行需要 `data.write`；没有提问入口时报 `approval-required`，不会静默执行。

## 0.47.1

`d365_metadata` 把“按表拼 URL”的资源误判成“不支持 entity”。

- `attributes`、`keys`、`one_to_many_relationships`、`many_to_many_relationships` 属于 entity-scoped：表名直接进路径（`EntityDefinitions(LogicalName='…')/Attributes`），不是 `$filter`。原来拒绝“多余 entity”的判断只看 `entityFilter`，导致这四个资源带 entity 报 `entity-unsupported`、不带 entity 报 `missing-entity`，两条路都走不通。
- 判断现在同时接受 `entityScoped`，四个资源恢复可用；真正会忽略 entity 的资源仍然拒绝。
- 为回归测试导出 `buildRequest`；新增 `test/metadata.test.js`，覆盖四个按表资源、缺 entity、entity 被忽略以及单个属性按 key 读取。

## 0.47.0

N:N 关联现在可以直接写，迁移也不会再悄悄把它漏掉。

- `d365_data_write` 新增 `relationships: [{ relationship, action, targetEntity, targetId }]`。关系名可以写架构名，也可以写源记录上的导航属性；主记录先写，关联随后通过 `POST …/$ref`（associate）或 `DELETE …/$ref?$id=…`（disassociate）完成。已存在的关联、或本来就不存在的关联记为跳过；某条关联失败会报 `relationship-partial`，带上已写入的 id 和失败明细，不会假装全部成功。
- `d365_data_sync` 新增 `includeRelationships: ask | include | exclude`（默认 `ask`）和 `maxAssociations`（默认 1000）。`plan` 会检测选中记录（以及一起迁移的子记录）涉及的 N:N 关系，读取现有链接，并询问是否重建；会话没有提问入口时直接报 `approval-required`，不静默跳过。
- 链接在目标环境先按同 GUID 找，找不到再按主名精确匹配。解析不到的在计划里列出并跳过；`onMissingLookup: "fail"` 时在写入前整体拒绝。关联只在所有记录写完后创建，使用共享 id 映射，逐条记入执行结果；不回滚记录，也不删除已有链接。
- 计划、确认卡片和执行报告都会写明关联决策（included / pending / excluded / none）、条数和失败明细；关联问题未回答时，`execute` 以 `relationships-undecided` 拒绝。
- 不新增权限：`data.read` / `data.write` 语义不变；解析关系名属于元数据读取，需要 `metadata.read`。

## 0.46.0

`d365_data_sync` 不再出现「父记录搬了、子记录被悄悄留下」的情况。

- `plan` 会检测通过 1:N 关系引用选中记录的**子表**，并询问是否一起迁移（`includeChildren: ask`，默认），而不是只迁移请求里写的那张表。问题里列出子表、引用字段和条数；选 `include` 全部带上，选 `exclude` 则在计划里写明已排除。当前会话没有提问入口时直接报 `approval-required`，绝不退化成静默跳过。
- 选中的子记录进入同一个计划，按「先父后子」执行，层数上限 `childDepth`（默认 5，即你说的默认层数），总条数上限 `maxChildRecords`（默认 1000）。层数是上限：**某一层没有记录就停**。超过条数上限直接拒绝 plan（`child-record-limit`），不会截断一半。
- 子记录通过源 GUID → 目标 GUID 的映射绑定父记录，`keepGuid: false` 也不用手工补引用；跨实体的延迟 lookup 在每张子表执行前解析完成。
- 子表检测会跳过 `activityparty`、`ownerid` 以及审计/队列类表；目标环境没有的子表不会出现在问题里。
- 子记录问题没有回答的计划，`execute` 会以 `children-undecided` 拒绝，避免半迁移。确认卡片和执行报告都会列出子表及各表条数。

## 0.45.0

插件契约检查：降低平台程序集噪声、支持限定范围与缓存、识别重复步骤。

- `d365_contract` 默认跳过微软平台程序集：受管且发布者前缀为 `Microsoft` 的程序集标记为 `isPlatform`，不必再为了滤掉 800 多条平台记录而关掉 `includeManaged`。`includeManaged` 现在默认 true；`includePlatform: true` 才能把平台版本差异纳入比较。
- 新增 `plugin-step-duplicate` 警告：同一 handler、消息、stage、mode、rank 在同一环境注册多次，说明步骤会执行两遍。每条结果现在都带 `assembly`，漂移输出在明细之前先给按程序集汇总表（程序集、缺类型、缺步骤、重复步骤）。
- 支持限定范围：`assemblies` 只比指定的上游程序集，下游按同名程序集读取；`publishers` 按发布者唯一名或前缀限定。类型和步骤改为分批 OR 过滤读取，并选出 `rank`、`name` 以便识别重复。
- 插件契约事实缓存 5 分钟，位置 `.d365/cache/<env>/contract-facts.json`；`refresh: true` 可跳过。表单、Web 资源、站点地图始终实时读取。缓存同样要求 `metadata.read`，撤销权限后不再读缓存。
- `indexContract` 遇到重复的插件类型时合并步骤集合而不是覆盖，消除了导入中间态造成的“步骤缺失”假结果。

## 0.44.2

文档刷新；工具、能力与请求行为都没有变化。

- 定位改为「Dynamics 365 CE / Dataverse 的交付工具箱：开发、部署前检查、受控变更与排障」，两份 README 都补了「角色 + 收益」表。「部署助手」的说法夸大了：它评估迁移风险，但不导入/导出解决方案。
- 两份 README 的能力表补齐 19 项（含 `solution.create/update`、`customapi.create/update`、`workflow.write`、`role.admin`、`message.invoke`），写入说明补上「有改动的计划必须由用户确认解决方案」，skill 列全三个，并新增三个场景：建解决方案、建 Custom API、先停用再改名经典工作流。
- 安装示例按实际发布状态写：npm 上仍是 0.38.1；Git 安装用 `#main`（当前 0.44.2）。发布凭据（`NPM_TRUSTED_PUBLISHING` 或 `NPM_TOKEN`）没配好之前，发布工作流是空转的。同样的修正进了 `INSTALL*.md` 与 `docs/*/installation.md`。
- 架构说明补上新模块（`permission.js`、`confirm.js`、`customapi-actions.js`、`workflow-actions.js`）和当前模块数。

## 0.44.1

- 在未注入提问服务的会话里（例如关闭批准提示的会话），写入不再报 `ctx.get is not a function`。工具现在拿到的上下文继承宿主上下文，而不是丢掉了 `get`、`effect`、`inject` 的展开副本。
- 确认卡缺失或被中断时返回 `approval-required`，并明确说明「没有写入任何内容」。它绝不会被当成允许继续，也不会退回去直接执行写入。
- 权限被拒的结果现在会说明不勾选的代价：这次没有产生任何改动，之后以同样的缺失权限调用仍会失败。
- 权限模型本身没有变化：「D365 工具箱 → 权限」页仍是授予能力的唯一入口，这个会话批准设置不能替代能力勾选。

## 0.44.0

`d365_metadata_write` 现在可以在制作门户之外新建和更新 Custom API。

- 新增 `plan-create-custom-api`：一次深插入 `customapis`，请求参数与响应属性分别放在 `CustomAPIRequestParameters` / `CustomAPIResponseProperties` 里一起写入。名称必须匹配目标解决方案发布者的前缀，在发出任何写请求之前就校验。
- 新增 `plan-update-custom-api`：改显示名、描述、可见性、执行权限、插件类型，并新增或改描述参数。绑定类型、函数标记、处理步骤类型、绑定表和已存在参数的类型在平台上不可变；这些在计划阶段就被拒绝，而不是写到一半才失败。
- 新增能力 `customapi.create`（`POST customapis`）和 `customapi.update`（`PATCH customapis`），默认关闭，执行时再校验一次。
- Custom API 组件通过 `MSCRM.SolutionUniqueName` 头挂到选定的非受管解决方案；不触发发布。
- 暂不支持删除 Custom API 或参数。

## 0.43.1

- 对比后没有任何改动的元数据计划不再要求 `solutionUniqueName`，也不会被带入任何解决方案；只有真正会写入东西的计划才必须绑定用户选定的解决方案。

## 0.43.0

**Breaking** —— 每个元数据计划现在都必须指定解决方案，工具不再自动套用配置里的默认值。

- `d365_metadata_write` 的元数据计划缺少 `solutionUniqueName` 时直接报 `solution-required`。错误会要求 agent 先向用户要解决方案：配置里的默认项、另一个已有解决方案，或先用 `plan-create-solution` 新建。
- 计划会记录解决方案，计划文本和确认卡片都会显示它；`execute` 前还会再校验它仍然存在且未受管。
- `solutionUniqueName` 的参数说明、文档和 `d365-changes` skill 都改为：该值必须由用户在对话里选定；设置页的默认值只是“拿去问用户”的建议，不会被静默套用。

## 0.42.0

经典工作流现在可以改名、启用/停用、调用自定义操作，不用碰 XAML。

- 新增 `d365_workflow_write`（第 19 个工具），动作是 `plan-update`、`plan-setstate`、`plan-invoke-action`，外加 `list` / `execute` / `cancel`。只处理经典 `workflow` 表（category 0-3）：改名/改描述要求定义未受管且未激活；启停改的是 `type=2` 激活行，且有意不看 `ismanaged`；调用操作复用 `d365_invoke` 的路径规则，需要 `message.invoke` + `data.write`。
- 新增能力 `workflow.write`（`PATCH workflows`），默认关闭，执行计划时再校验一次。
- 工作流计划不加发布：这些行自己生效，发布反而会把整个组织叫醒。
- XAML、scope、mode 仍归设计器；复制、结构修改、运行工作流暂不在范围内。

## 0.41.0

`d365_metadata_write` 现在可以创建和修改解决方案，这是"每次元数据改动都要说明落在哪个解决方案"的第一步。

- 新增 `plan-create-solution`（唯一名、显示名、版本、描述、发布者）和 `plan-update-solution`（只收真正变化的字段）。两者复用现有的计划 / 确认 / 变更记录链路，`execute` 仍在对话里弹卡片确认后才写入。
- 只写未受管解决方案：受管名称在计划阶段、发出任何请求之前就被拒绝。创建必须给一个已存在的发布者，并用 `publisherid@odata.bind` 绑定。
- 新增能力 `solution.create`（`POST solutions`）和 `solution.update`（`PATCH solutions(id)`），默认关闭，执行前再校验一次。
- 校验都在计划阶段：`invalid-solution-name`、`invalid-solution-version`（`1.0.0.0` 形状）、`publisher-required`、`unknown-publisher`、`solution-exists`、`unknown-solution`。没有任何差异的更新不生成操作。
- 暂时不做删除解决方案；经典工作流的写入、以及所有元数据计划强制绑定解决方案，放在后面。

## 0.40.0

交付规则固化成随包 skill，不再每次会话重新交代。

- 新增 `skills/d365-delivery/SKILL.md`，与另外两个 skill 一起注册：需求实现类会话先写方案（目标、改动面、风险、验证）并等确认，确认前不改代码；超过 100KB 的文件（尤其是 Dataverse Web 资源）必须按原编码打补丁，保留 BOM 与换行，不允许用文本命令整体重写；方案优先微软 OOB，并写明 OOB 为何不够。
- `lib/skill.js` 注册第三个 skill；surface 测试同步改为 3 个。

## 0.39.0

权限被拒时，结果现在读作"需要人去勾选"，而不是一次临时故障——同时把绕行路线也堵上了。

**权限配置是唯一入口**

- `lib/client.js` 的所有拒绝（元数据读、业务数据读、写、`role.admin`、`message.invoke`）以及工具侧的计划前判定，现在都带 `permission: { environment, capability }` 和对应错误码。取令牌前的闸本来就有；现在拒绝会把缺什么、去哪里授权写清楚。
- `lib/permission.js` 统一渲染：缺失能力及其设置页名称、环境、"已在取令牌前中止，未发出请求"，以及"请用户到「D365 工具箱 → 权限」勾选"。`d365_metadata`、`d365_data`、`d365_flows`、`d365_layers`、`d365_refs`、`d365_diagnose`、`d365_snapshot`、`d365_envs` 都用这一块，而不是笼统的"该环境查询失败"。`error.message` 里也会重复"不许绕行"。
- `d365_envs check` 与 `d365_envs list/check` 不再把被撤掉的 `metadata.read` 报成"环境连不上"。

**不许手搓绕行**

- 插件注册系统提示段落（`d365-kit.permissions`）：所有 D365 访问必须走 `d365_*` 工具；缺权限只能由用户授予，不得自行取 token 或直接调 API。
- 用 `ctx.tools.guard()` 在分发前拒绝命中 `login.microsoftonline.com`、`login.windows.net`、`Get-AzAccessToken`、`az account get-access-token`、`*.crm*.dynamics.com`、`dynamics.com/api/data` 的 shell、脚本、网页调用（`direct-access-blocked`），使模型无法借 `pwsh`、`bash`、`node`、`web_fetch` 绕开缺失的权限。
- `docs/en|zh/permissions.md` 与随包 skills 写明同一规则；设置页提示改为"请让用户勾选 …"，而不是"启用 …"。

## 0.38.1

只有推 `main` 才会发布。`npm publish` 会同时设置 `latest` 标签，所以在新的版本之后推一个旧的 `v*` tag 会把 `latest` 倒退回去——把 `v0.36.0`、`v0.37.1` 和 `main` 一起推，`latest` 就停在了 `0.37.1`，而 `0.38.0` 已发布却拿不到。

- 发布步骤要求 `refs/heads/main`（或手动触发）。tag 推送仍会检查 tag 与 `package.json` 是否一致、文件是否能通过语法检查，然后只报告该版本是否已在注册表，不再发布。
- `README` / `INSTALL` / 安装文档写明同一条规则：tag 用来标记发布，真正发布的是 `main`。

## 0.38.0

工具输出不再是写死的中文；同时写路径不再盲目相信刚刚读到的计划文件。

**默认英文输出，需要中文时切中文**

- 工具打印的每一句话——表头、状态行、提示、注意、错误文案——都改从 `locale/<语言>/`（`runtime.json`、`settings.json`、`reports.json`、`client.json`）取。`lib/i18n.js` 用 `AsyncLocalStorage` 把语言绑定到单次工具调用，所以两个环境、两个会话可以各用各的语言，不会串。
- 默认英文；设置页与 `state.locale` 决定其余。工具描述也改成英文——模型就是按描述路由的。
- 错误带 `i18nKey`，走同一张表渲染（`localizeError`），失败信息与触发它的报告使用同一种语言。

**同一份计划不能被执行两次，也不能执行到另一个组织**

- `d365_data_sync execute` 会在计划旁边建 `.lock`（`claimMigrationPlan` / `releaseMigrationPlan`），第二个窗口拿到 `plan-busy`，而不是把同样的行写两遍。
- 确认卡之后会**重新读取**计划，且必须仍是 `pending`；状态写入是带条件的（`pending → running`），另一个窗口里被取消或已执行的计划无法启动。
- 源与目标 URL 都与计划比对（`environment-changed`）：审阅与执行之间把 `d365.config.json` 改成另一个组织，会被拒绝，而不是写进“现在配着的那个”。
- 还没碰到数据就失败的，不再把计划标成 `failed`；只有真正进入 `running` 的才标失败。

**少几种“看起来对、实际错”的迁移**

- 同一批里互相引用的记录改为顺序写入。并发可能把子记录绑到还没创建的父记录上，而运行报告仍显示“失败 0 条”。
- Owner 匹配改为收集全部候选，命中多个记 `ambiguous`，不再取第一行。
- `onMissingLookup: "null"` 真的写 `null`（创建与补写两处），而不是把列空着。
- 批量更新按 `IsValidForUpdate` 判断，而不是 `IsValidForCreate`；只能创建不能更新的字段现在当场拒绝，而不是每行 400。

**请求不离开它配置时所在的宿主**

- `@odata.nextLink` 必须留在配置的 origin 与路径下，指向别处会报 `unsafe-next-link`。
- GitLab 读取固定到配置的 HTTPS origin；跨宿主的 MR 链接与重定向一律拒绝——令牌在请求头里。
- 认证失败保留自己的消息与建议，不再被重新包装成“网络错误”。
- 重试等待支持 HTTP 日期形式的 `Retry-After`、加随机抖动，并跟随调用方的 signal 中止。

**诊断不再高估自己**

- `d365_diagnose perf-*` 忽略没有耗时的行，不再产生 `NaN` 分桶。
- `trace-stages` 同时认 `Time Stamp:` 行与裸时钟、按日期处理跨天、毫秒位数任意。
- 多环境对比会说明哪些环境被截断或失败，而不是在不完整的读取上打印“没有差异”。
- `d365_data group` 在分组列表被行数上限截断时会写明。

**更小的**

- `d365_code_check` 对文件、发现、待确认问题分别设上限，并输出“… 还有 N 条”，大 MR 不再刷屏。
- `d365_reports view` 的匹配跨 256 KB 分块边界，边界附近的 `match` 也能找到。
- trace 遮罩同时处理带引号的值（`"Password": "..."`）与不带引号的。
- `d365_flows show` 按名字命中多条时报错并指向 `flowId`。
- 视图布局编辑支持非自闭合的 `<cell>` 元素；云流的 switch `default` 分支会出现在步骤列表里。
- 修掉一个缺失的字典键（`csharp.assemblyMissingCandidates`），它此前会把原始键名打印进“没有该程序集”的结论里。

## 0.37.1

针对 0.37.0 自己这一版工具面的修正：其中一处改动会让四个工具直接失败，而它那条「没有残留旧工具名」的测试查错了地方。

**被拒的查询参数不再连累不能带 `$top` 的端点**
- 0.37.0 不再在「查询参数不被支持」时依次丢掉 `$orderby` / `$select`——这是对的，丢掉它们等于换一个问题。但它也把 `$top` 的降级一起删了，而 `EntityDefinitions` / `RelationshipDefinitions` / `GlobalOptionSetDefinitions` 一律拒绝 `$top`。`d365_data`、`d365_data_sync`、`d365_code_check` 与 `d365_snapshot`（默认资源就是 `entities`）会一调用就失败。
- 现在只重试一次、只去掉 `$top`（页大小，改不了有哪些行），并在结果里说明；仍然被拒才抛 `unsupported-query-option` 并点名剩下的可选项。四个定义读取也改成一开始就不带 `$top`，不用每次白付一次重试。

**多环境报告按环境顺序输出**
- 用 `mapEnvironments` 取代串行循环后，五个工具变成按完成顺序追加段落（`d365_data`、`d365_flows`、`d365_refs`、`d365_diagnose` 的 trace 动作与 perf 动作）。谁先答完谁排前面，`sit` 可能排在 `dev` 上面。
- 现在每个 worker 写自己的槽位，报告顺序与请求顺序一致。`d365_layers`、`d365_metadata`、`d365_snapshot` 本来就是返回值渲染，天然保序。

**`d365_diagnose` 不再指向已删除的工具**
- 空窗口提示还写着「先看 `d365_health` 的『插件跟踪』列」「用 `d365_trace action=stages`」——这两个工具都已不存在。现在改为 `action=health` 与 `action=trace-stages`，也就是这条消息自己所在的工具。

**测试能看见问题了**
- 「没有源码残留旧工具名」只 `readdir` 了仓库根目录（非递归），`lib/` 从未被扫过——上面那条提示就是这样漏出去的。现在递归扫 `lib/`、`skills/`、`docs/`、`locale/`、`test/`，先剥掉注释（迁移说明里允许写 `(was d365_health)`），并跳过两份 CHANGELOG。
- skill 只查 `description`，现在连正文一起查——工具名正是在正文里。
- 查询参数的测试原本假设只发一次请求，现在断言重试只去掉 `$top`、保留 `$filter` / `$orderby` / `$select`。

**locale 文件不再漂移**
- `locale/en.json` 与 `locale/zh.json` 里还留着 `d365_configure`、`d365_health`，却缺了五个已发布的工具。现在正好是注册的 18 个名字。（没有代码 import 这两个文件，它们是随包分发的数据。）

**其他**
- `d365_data` 的 `count` / `group` 在答案很短时不落盘，文档不再承诺每个结果都有文件路径。
- `d365_code_check` 读 `EntityDefinitions` 时不带 `$top`；以前它会吞掉这个拒绝、报「读不到表清单」。

## 0.37.0

二十一个工具收成十八个，每个描述都补上一句「它不是用来做什么的」。这一版改的是工具名，任何写死旧名的地方（agent 预设、自己的提示词、收藏的命令）都要改。

**Breaking：改名与合并**

| 0.36.1 | 0.37.0 |
| --- | --- |
| `d365_write` | `d365_metadata_write` |
| `d365_sync` | `d365_snapshot` |
| `d365_access` | `d365_roles` |
| `d365_configure` | `d365_envs`（`action: save` / `remove`；原来的 `check: true` 布尔改为 `action: check`） |
| `d365_trace` | `d365_diagnose` 的 `action: trace-list` / `trace-get` / `trace-summary` / `trace-stages` |
| `d365_perf` | `d365_diagnose` 的 `action: perf-hotspots` / `perf-slowest` / `perf-trend` |
| `d365_health` | `d365_diagnose` 的 `action: health` |

没有别名：旧名直接「找不到工具」，而不是被悄悄接住。合并挑的是读同一批数据的工具——`d365_diagnose` 的三个视角都来自 `plugintracelog`，而环境清单原本拆在两个工具里，写的却是同一个文件。

**每个描述结尾都点名邻居**
- 每个工具描述的最后一句话说清另一件相近的事该用谁：只改元数据，记录走 `d365_data_write`（单条）或 `d365_data_sync`（批量）；比的是本地快照，先 `d365_snapshot`。
- `action` 的枚举值写在 `action` 参数上，而不只在正文里（九个 `plan-*` 操作以前被笼统写成「plan-*」）。
- 参数描述收成一两句，写的是规则——范围、枚举、默认值、适用于哪个 action——而不是实现细节。原来用英文写的两个描述已统一成中文。
- 代价与收益：整份描述（名字、正文、参数 schema、输出 schema）从 21 个工具的 34.2k 字符降到 18 个的 31.6k——小了 7.4%，每次带工具列表的请求约少 900 token。参数正文缩短 8.1%；描述正文基本持平，因为新加的路由句大约等于删掉的重复句。

**两个技能，而不是一个**
- `d365-troubleshooting`（原有）改用新名字与新动作，并补上 `d365_code_check` 与 `perf-*` 那条排查线。
- `d365-changes`（新增）是另一半：读 → 出计划 → 确认 → 执行；哪些能力默认关闭；哪些操作不可恢复；以及为什么 `d365_migrate` / `d365_code_check` 的「没有阻断项」不是放行。
- 两个技能都随包发布、由插件注册，装 bundle 即可，不用手工拷文件。

**测试**
- `npm test` 即 `node --test test/`——22 个测试，覆盖计划存储（认领锁、只执行一次、审计目录过滤）、共享规则（`recordKey`、`ownerLookup`、`keyedRows`、`compareVersion`、`writeTotals`），以及工具面本身（18 个唯一名字、每个描述与参数都有说明、写工具标明所需权限、中英 locale 键一致、两个技能都能加载、源码里不再出现被移除的旧名）。

## 0.36.1

对整套工具逐文件读了一遍。问题反复落在三处：写入可能不是被批准的那份计划、残缺的答案看起来像完整的、截断被当成了事实。

**写入**
- **一份计划只执行一次，而且必须是批准时的那份。** `d365_metadata_write`（以及设置页）现在先在第一个请求前用独占锁文件认领计划，再从磁盘重读一遍：状态仍是 `pending`、环境地址没变、操作类型重新推导出的权限仍然通过——权限按操作类型算，不按计划文件里的 `capability` 字段。设置页取消计划后卡片再批准，现在什么也不做；以前会照旧执行它记住的操作。
- **审计先写「打算做什么」。** 意图行在第一次写入前落盘，同一个文件在结束时改写为结果；进程中途被杀留下的是 `running` 行，而不是什么都没有。
- **`d365_roles` 终于能执行了。** 它把配置对象当路径传给权限读取，读不到就退回默认权限，于是「改安全角色」永远显示未授权。部分失败的计划也不再被直接删掉，失败记录留在原处。
- 安全角色计划只在它自己的卡片上执行：设置页拒绝（卡片上才写清角色、对象与权限），`d365_metadata_write` 也拒绝派发角色类操作。
- 确认卡片里的操作摘要会做清洗——带换行的标签以前能在卡片上伪造出额外的「操作」。
- 设置页的写入确认头按它的实际作用描述：它是跨站防护。以同一用户身份运行的本机程序同样能发，文档不再声称它证明「人点过按钮」；真正约束写入的是计划文件、锁和执行前的权限复核。

**「没核对」不再被报成「没问题」**
- `d365_diff`：只有另一侧**完整**时才把单侧行记为新增 / 删除；快照截断、某个表读取失败、文件读不出来时给出 `未确认` 行并写明原因。行按 `name` 加作用域列对齐（表单 `objecttypecode`、视图 `returnedtypecode`、其余 `primaryentity`）——两个同名表单以前会被并成一行。
- `d365_snapshot`：显式 `keep` 生效（保留策略以前会再按 `snapshotKeep` 裁一次，把要求保留的快照静默删掉）；字段分页读 `hasMore`，被截断的字段清单会标注；按表取数的资源真正按表取，不再拼 `LogicalName='undefined'`；清单只列实际写出的文件。
- `d365_migrate`：只要有组件没核对成功（类型未映射、缺名称、探测失败）就输出「无法下结论」，并单列「未能核对的组件」。`d365_code_check`：diff 里没有类声明时不再静默跳过；步骤按消息与表匹配（`$select` 降级以前把两者一起丢了）；字段查询失败算「未知 → 人工确认」而不是「不存在」；程序集版本按数字比；`+++i;` 不再被当成 diff 头吃掉；`<formLibraries>` 也算绑定；拿不到 diff 的文件列为「未核对」，不再算「没有元数据阻断项」。
- 契约漂移按消息、阶段、模式**和表**比对步骤；缺表不再被任意表的步骤满足。

**数据迁移**
- **指向本批新建记录的多对一引用改为批后回填**，不再报「缺失」被卡住；仍解析不了的引用让该行失败，而不是写进去一个半绑定的记录。
- `fetchXml` 计划的列集合从 fetch 推导（以前只写 fetch 里恰好带的列）；缺主键的行直接以 `missing-id` 失败，不再拼出 `accountid eq undefined`。
- 写入计数不再为负；不带时区的 `since` 按本地时间解释（并写明）；owner 映射先按团队名称查，只有值形如邮箱才用邮箱；记录 id 必须是 GUID 或 `字段='值'`——裸的引号备用键会被拒绝。

**少一些静默截断**
- `d365_trace`：脱敏补上 SQL `Password=`、`<Password>` 与裸 `key=value`；输出写明 `样本 N / 共 M`，不再把样本当成整个窗口。
- `d365_health`：失败列表最多翻到 500 条，指示灯显示 `10+`；`d365_reports view` 对超过 8 MiB 的文件改为流式读取，不再把 1 GB JSON 解析进内存。
- 清理会把一份报告的 `.json` 与 `.md` 一起删（以前只删一个，另一个永远留下）；没有可读清单的快照目录在 10 分钟宽限后也会被清掉；`d365_perf` 只把行首的时间戳当阶段标记；`d365_flows` 能读裸定义形式的 `clientdata`。
- 同一毫秒写出的产物不再互相覆盖。
- 设置：环境 URL 必须是站点根（不接受 `/main.aspx?appid=…`、`/api/data/v9.2` 或查询串）；保存串行化到一把锁，两个标签页不会互相丢环境；密钥文件创建时就是 `0600`，而不是写完再 chmod。

**权限与界面**
- `d365_invoke` 校验消息名、实体集、记录 id 与 GET 参数名；POST 现在需要 `message.invoke` **和** `data.write`（以前拿到 `message.invoke` 就能对所有 POST 绕过数据写入门槛）。
- 设置页：错误会显示随行提示，轮询失败按退避重试而不是停掉，只有 `pending` 计划能点执行，删除与移除层标为不可恢复，时间戳按本地格式显示，保存前校验每个环境键，Discard 不能连点。

值得注意的行为变化：`d365_data id` 不再接受裸的引号备用键（`'contoso_001'`）；`d365_snapshot keep` 会覆盖保留策略的份数；`d365_diff` 的行可能是 `未确认`；安全角色计划只在对话卡片上执行。

## 0.36.0

新增 `d365_perf` 与 `d365_trace action=stages`：把「排查」从「看结构」补到「看耗时」。工具数 20 → 21。

一次真实排查（上传变慢，75 分钟里约 2/3 花在自建脚手架、写了 12 个一次性脚本）暴露的不是某个工具坏了，而是这套工具**没有解释耗时的能力**——每次都得手工翻跟踪日志、自己算 percentile。

- `d365_perf`（`hotspots` / `slowest` / `trend`）：从 `plugintracelogs` 取 `performanceexecutionduration`，本地聚合次数、合计、p50/p95/最慢；`hotspots` 按合计排序（回答「时间花在哪」），`slowest` 倒序列出单次调用并给出 `trace` id，`trend` 按小时或天看变化。输出永远写明回看窗口、样本量（上限 5000）与跟踪级别——跟踪级别低时成功调用不写日志，这时的分布只代表有记录的部分。
- `d365_trace action=stages`：读一条跟踪的 messageblock，按插件自己写的时间戳（`Time Stamp:- 11/16/2026 06:10:25` 或 `06:10:25.123`）算相邻间隔，按间隔排序并点名「最大的一段」。插件没写两个以上时间戳时直接说「拆不出阶段」，不打印空表。
- 两者都不新增权限：跟踪日志仍按业务数据算，需要「读取业务数据」（`data.read`）。

## 0.35.1

同一份复盘里能直接落到代码的部分，主要是「一个环境失败不该毁掉整次查询」和「短结果也可能宽到看不全」。

- **多环境查询逐环境容错**：`d365_metadata`、`d365_data`、`d365_trace`、`d365_refs`、`d365_flows` 以前任一环境抛错就整次失败（只有 `d365_layers` 已经隔离），现在失败的那个环境单独输出「查询失败」与原因，其余环境照常返回，跨环境对比只用成功的那些。
- **宽字段不再两头落空**：`INLINE_ROWS` 是 12、单元格截 40 字符，而产物只在行数超过 12 或 `save: true` 时写——于是「2 行但一行是 formxml」既不内联也不落盘。现在只要检测到宽单元格就写产物，并提示「摘要里被截断了，完整值见文件」。
- **`entity` 不再被静默忽略**：给 `plugin_steps` 这类不按表取数的资源传 `entity` 会报 `entity-unsupported` 并说明哪些资源才按表。
- **计数不再假装精确**：`d365_data count` 的 `$apply=aggregate` 是精确的；只有回退到 `$count` 且撞上 5000 上限时，结果会标注「封顶 5000，实际可能更多」。`d365_health` 同理，取不到可靠计数时显示 `—` 并写明原因，而不是报 0。
- **`d365_trace get` 的 messageblock 保留头尾**：以前只截前 4000 字符，而 Dataverse 只保留尾部 10240 字符，两头都会被切；现在头 1200 + 尾 2400，中间标注省略了多少。`get` 也不再为了一条记录多查一次组织的跟踪级别。
- **`traceId` / `flowId` 先校验 GUID**：传 correlationid 或业务记录 id 时直接报 `bad-id` 并说明该传什么。
- **`d365_refs` 的步骤数不再只数前 12 种类型**（显示仍只列前 12 种，合计按全部算）；`d365_health` 不再重复取一次 `RetrieveVersion`。

## 0.35.0

新增 `d365_roles`：把「角色 → 权限 → 表 × 深度」这条链摊开，既能查也能改。工具数 19 → 20。

- 四个读动作：`roles`（按名聚合，同名角色按业务部门各一份）、`who-has-role`（直接拥有 + 通过团队继承，分段列出）、`user-roles`（某用户直接与继承的角色）、`role-privileges`（表 × 八种权限，单元格是深度词：本人 / 本部门 / 本部门及下级 / 组织）。
- 四个写入计划：`plan-assign-role` / `plan-remove-role` / `plan-add-privileges` / `plan-remove-privileges`。写入仍是两段式：计划落 `.d365/pending-writes/`，`execute` 先校验能力、再弹确认卡片，写完记 `.d365/changes/`。
- 新能力 `role.admin`（分组「安全角色」，**默认关闭**）。这是权限变更：一次误操作可以把数据开给不该看到的人，所以没有「按 filter 批量改」，必须显式给角色与用户/团队。
- 权限位修正：`accessright` 是位标志而不是 1..8 的序号（实测 `prvReadAccount`=1、`prvWriteAccount`=2、`prvAppendAccount`=4、`prvAppendToAccount`=16、`prvCreateAccount`=32、`prvDeleteAccount`=65536、`prvShareAccount`=262144、`prvAssignAccount`=524288）。原来的映射会把「创建」显示成「读」。
- 实体集名按环境解析：`roleprivileges` 的 EntitySetName 实际是 `roleprivilegescollection`、`privilege` 是 `privileges`、`privilegeobjecttypecodes` 是 `privilegeobjecttypecodesset`——不再靠猜，改为查 `EntityDefinitions` 取 `EntitySetName` 并缓存。
- 一个权限覆盖多张表时全部列出（`prvReadAccount` 同时管 `account` 与 `customeraddress`），不再只留最后一个。
- 修掉 `role-privileges` 的 2000 行截断：System Administrator 有 17816 条权限记录，原来只读前 2000 条，表现为「权限 1994 项、命中 0 张表」。

## 0.34.5

一次外部复盘（查「同时有某两个角色的用户」）暴露的问题：工具在**答错**的时候没有报错，而是悄悄换了问题。

- `$filter` 里写错属性名时不再被当成 `$select` 的问题：以前任何 `0x80060888` 都会去删 `$select` 的列、再删 `$orderby`、最后连整个 `$select` 都删掉，于是可能返回 200 但列不是你要的，或者反复重试最后报一个和原因无关的错。现在只有「这个名字确实在 `$select` 里、且没出现在 `$filter`/`$orderby` 里」才逐列剔除；否则直接报 `unknown-property`，并说明是大小写、lookup（`_<字段>_value`）还是 cast 的问题。降级阶梯（去 `$top`/`$orderby`/`$select`）只在服务端明确说「查询参数不被支持」时执行。
- lookup 列放进 `select` 会静默变成空列（`businessunitid` 空、`_businessunitid_value` 才有值）。现在自动改显示 `_businessunitid_value` 并写一行说明；真不存在的列会点名「`x` 没有返回：这个名字不能 select（或大小写不对），不是记录里为空」。
- `d365_data sample` 不再自己发 `$top`（那会让分页探测失效、`hasMore` 恒假），行数够了会写「（还有更多，样例只取前几条）」；默认列也不再拿 `@odata.etag` 当表头。
- 每个环境的标题现在带「N 请求 / 秒数」，一眼看出这次查询是不是被降级重试拖慢了。
- 定义端点（`EntityDefinitions` / `RelationshipDefinitions` / `GlobalOptionSetDefinitions`）不发 `$top`：以前每次都要先被拒一次再降级，白花一个请求（元数据查询从 2–3 个请求降到 1 个）；被去掉的列也会点名。
- `0x80060888` 的 hint 重写：以前说「工具会逐列剔除并重试」，但 `$filter` 场景根本修不好。

## 0.34.4

发布进了仓库：`.github/workflows/publish.yml` 会在推送的 `package.json` 版本还没上架 npm 时自动发布。

- 幂等：不改版本号再推 `main`，任务绿着退出、不动 registry，所以「随手 push」是安全的；`v*` tag 可选，只用来和 `package.json` 校验一致；
- 发布前先跑 `node --check` —— 已经发出去的 npm 版本撤不回、也盖不掉；
- 认证是显式的：用 `NPM_TRUSTED_PUBLISHING` 变量开启 npm trusted publishing（OIDC、`id-token: write`、带 `--provenance`），或者配 `NPM_TOKEN` secret；两者都没有时只打一条 notice，不让 push 变红；
- 安装文档不再说「推 tag 就会发布」。
- `0.34.2` 没有发出来：更早一次手动发布已经把这个版本号留在了注册表的暂存队列里，再发同一个版本会被拒（`E409 Cannot publish over previously staged version "0.34.2"`）。
- `0.34.3` 由 CI 发了，但只进了那个暂存队列：trusted publisher 当时只允许 stage 发布、不允许直接发布，而「进暂存」时 `npm publish` 同样退出 0，看上去像成功了。后来打开直接发布后它才上线。`0.34.4` 是第一个直接发布、不需要人批的版本。

## 0.34.1

`d365_flows show` 的触发器多一行「条件」。这也是第一个发到 npm 注册表的版本（`install_bundle target="dsh-d365-kit@0.34.1"`），并顺手修掉安装页上过时的工具数（`15` / `16 个` → 19）。

- 之前只解析 `subscriptionRequest/filteringattributes`（监控哪些列），没解析 `subscriptionRequest/filterexpression`（真正的判断条件），于是「当记录创建，条件：`statuscode eq 1 and msdyn_activitytype eq 419550000`」这种最关键的过滤被漏掉；
- 实测 UAT 401 条云流里，带 `filterexpression` 的有二十多条，例如 `Contoso Evaluation Flow` 的四个 `and` 条件、`Contoso Insights Flow` 的 `msdyn_processedstage eq null and msdyn_opportunitypayload ne null`。

## 0.34.0

新工具 `d365_flows`：查 Power Automate 云流。

云流在 Dataverse 里就是 `workflow` 表 `category = 5` 的行，所以它和经典工作流同表、同权限、走同一套认证——不新增任何权限闸，也不需要 Power Automate 的 API 权限。

- **`list`**：目录（名称、状态、owner、托管、修改时间），支持 `filter`；owner 名从 `systemusers`/`teams` 批量解析（`ownerid` 是多态查找，`$expand` 会被服务端拒绝）；
- **`show`**：一条流程的骨架——触发器（含「当记录创建或更新，范围：组织，过滤列：…」这类细节）、动作数、涉及的表、连接器、连接引用，以及前 40 个动作的嵌套路径（`（否则）`、`（caseName）` 标出分支）；
- **`refs`**：哪些云流会碰某张表。触发器或任意动作命中就列出行，`account` 在 DEV 274 条云流里命中 6 条、`opportunity` 命中 11 条。输出写明「扫描 N/M 条」，扫描被 `scanLimit` 截断时不会说成「没有」；
- **踩到的坑**：`refs` 最初显式传 `$top: 50`，Dataverse 把显式 `$top` 当成**总量**，正好返回 50 行且不给 `@odata.nextLink`，于是「仅扫 50 条」看起来像「扫完了、没有碰这张表」。现在不传 `$top`，交给分页探测；
- **`primaryentity` 为什么是 `none`**：云流不绑定单表，表名藏在 `clientdata` 每个动作的参数里（`entityName`），`refs` 就是把它们解析出来反查——这也是 `d365_metadata resource=workflows` 答不了「谁碰了这张表」的原因；
- **运行历史查不到**：失败在第几次、卡在哪个动作、耗时多少只在 Power Automate 服务侧（另一套 audience 与 `Flow.Read.All`）。这个工具只到「定义」层，文档里写清楚了；
- 没纳入解决方案的云流同样能看到（落在默认解决方案里，`ismanaged = false`）。

## 0.33.2

文档：工具参考与排查 skill 的开头各加一张「按问题查」的路由表。

- **`docs/zh/tools.md` / `docs/en/tools.md` 开头新增路由表**——16 个问题、对应工具，以及「容易误用成什么」（改一批记录该用 `d365_data_sync plan-update` 而不是 `d365_data_write`；「这个字段为什么不在表单上」该用 `d365_refs` + `d365_layers` 而不是只看 `attributes`；「两个环境差在哪」该用 `d365_snapshot` + `d365_diff` 而不是两边各查一遍对眼）；
- **`skills/d365-troubleshooting/SKILL.md` 也带上同一张表**，排查时随 skill 一起加载，不用先查文档；
- 「只读与写入」的约定补上 `d365_invoke`（POST）也属于会改环境、需要确认的调用。

## 0.33.1

自检剩下的 medium 项——都是同一个小毛病的小一号版本：答案看着合理，但数据撑不住。

- **`d365_layers solution=` 原来在分页之后过滤**：层数超过 `top`（默认 500）时，明明存在的层会被报成「该解决方案没有层」。现在过滤进 `$filter`，服务端先筛再截（UAT 实测：`solution: "Active"` 正好返回 `contoso_taxcategoryos` 那一层 Active）；
- **`d365_diff` 比较 `solution_components` 时用了每个组织各自分配的 GUID**，DEV↔Build 一次报出 22.7 万新增 + 21.8 万删除。现在按 `componenttype` 计数比较，报告里写明；同一次 DEV↔Build 变成「新增 0 / 删除 0 / 修改 362」（计数层面）；
- **`d365_migrate` 把被导入的解决方案本身和 `Active` 伪解决方案**也算进「将被遮蔽的解决方案」。这两个都不会失去什么：被导入的那个是替换这些层，`Active` 根本不是解决方案；
- **`d365_code_check` 的「不确定匹配」分支不可达**：相近名返回 `assembly: null`，于是被报成「没有这个程序集」，「请确认映射」的提问从不触发。现在只有一个相近名时会带人工确认，多个相近名仍作为未解决列出；
- **HTTP 超时原来只管到响应头**：`timedFetch` 在 `fetch` 一解决就清了定时器，服务端发完响应头再卡住正文时，`response.text()` 不受超时约束。现在定时器保持到正文读完，卡住的正文报网络错误；
- **`d365_reports` 按报告文件计数**：每次分析写的是 `.json` + `.md` 一对，`reportKeep: 20` 实际只留 10 份，而且写完立即清理可能删掉同一对里的另一半。现在一对算一份，一起删；
- **选项集计划忽略 `language`**：`plan-add-options` / `plan-relabel` 固定写 `languageCode: 1033`，`UpdateOptionValue` 还带 `MergeLabels: false`，把其它语言的标签一起换成了英文。现在计划遵守 `language`（实测 `language: 2052` 落成 `languageCode: 2052`），改标签只合并到指定语言。

## 0.33.0

全仓自检一遍（`lib/` 47 个模块 + `index.js` + 1.7K 行的 `client.js`），修掉十几个「不报错、但给出错误结论」的 bug。

- **权限页「全部取消」原本无效**：一个环境全不勾选时整条被丢弃，而「没有条目」等于用默认授权（元数据读又回来了）。现在空数组照样写入，保存后按服务端重读，而不是相信自己的草稿；
- **保存设置页可能抹掉环境的凭据来源**：页面没有 `tenantIdEnv` / `clientIdEnv` / `note` 的输入框，服务端又把「请求里没有的字段」当删除。现在客户端把它们原样带回，服务端只改请求里出现的字段；
- **保存环境的接口没有同源校验**：其它写路由都要求 `x-d365-meta-write` 头，唯独写 URL 与 client secret 的这个没有。页面补上请求头，路由补上守卫；
- **执行确认卡写的与实际执行相反**：卡上只有四个可覆盖项，`保持 GUID` / `保留创建时间` / `抑制重复检测` 因此全显示「否」，实际执行却按计划里的「是」来。现在从计划的完整选项集出发；
- **批量更新第一次执行会「写成功又判失败」**：runs 目录只有迁移路径建过，批量更新写完所有 PATCH 后写执行记录 ENOENT，计划被标 failed。顺带：引用回填失败计入失败行而不是藏在结果里；`onMissingLookup: "fail"` 终于会拒绝——「这条记录有未解析引用」原本是按同一个策略算的，所以守卫永远看不到；
- **批量更新接受任意大小写的列名**，但只归一化了字段表、没归一化值，预览打印 `undefined`、PATCH 发的是计划里没显示的键。现在值按逻辑名归一；
- **`update-attribute` / `delete-attribute` / `update-entity` 忽略默认解决方案**：三个 planner 都校验了解决方案却不把 `solutionUniqueName` 放进 operation，设了默认解决方案时改动落到默认层。视图列调整另外补了列名校验，并改用函数式替换，layoutxml 里的 `$&` 不再被展开；
- **`d365_data` 把实体名原样拼进 `$filter`**（`odataString` 导入了却没用）：名字里有单引号会被 400 吞成「实体不存在」，构造的名字还能扩大过滤范围。现在只接受逻辑名形态；
- **`d365_health` 没权限时报「0 个失败」**：三个作业查询都是 `catch(() => null)` 再 `?? 0`，缺 `data.read` / 403 时在排查工具上给出假的安全结论。现在三列显示 `—` 并写明原因；
- **`d365_trace` 只在 `get` 里屏蔽凭据**：`list` 与 `summary` 把原始 `exceptiondetails` 写进产物和对话。现在三个动作都屏蔽；
- **`d365_snapshot` 提供按实体取的资源却没有实体参数**（`attributes`、`keys`、`*_relationships`），会拼出 `LogicalName='undefined'`；现在跳过并在「问题」里说明。`d365_contract` 补上「已过期豁免」计数，`handler-missing` 改为按环境去重（以前同一个缺函数只在第一个环境报）；
- 设置/配置 JSON 的临时文件名加了随机后缀：同一进程两次并发保存共用 `${path}.tmp-${pid}`，可能把彼此写了一半的内容改名落盘。

## 0.32.1

上一版把 skill 写好了，却让人手工复制到 `~/.dsh/skills/`——装插件不会带过去，等于没装。这一版改成插件自己注册。

- 新增 `lib/skill.js`：读包里的 `skills/d365-troubleshooting/SKILL.md`，解析 front matter，交给 Host 的 `skills` 服务注册（`source: "bundled"`、`modelInvocable`/`userInvocable` 都为真）。注册走 `ctx.inject(["skills"], …)` 晚绑定：宿主没有这个服务时静默跳过，老版本 Host 仍然只有工具；
- 因此 `install_bundle` 之后 skill 就在技能目录里，agent 按描述自动路由，用户不需要按名字调用；
- 卸载/禁用插件时注册随之撤销（技能目录里同步消失），不存在「删了插件、skill 还留着」的残留；
- INSTALL 中英两段从「手动复制」改成「装完即有；要改就改包里那份」；`package.json` 的 `files` 已包含 `skills/**`，发布包带得走。

## 0.32.0

这一版加的是 skill，不是工具：能力早就有，但「先看什么、后看什么」没写下来。

- 新增 `skills/d365-troubleshooting/SKILL.md`——插件失败的排查 skill：先确认环境、`data.read`、跟踪级别；先看异步作业再怀疑插件；用 `d365_trace summary` 把几百条失败归成签名；`get` 取一条完整调用；核对步骤到底注册在哪（消息 / 阶段 / 模式 / 过滤属性）；最后用 `d365_invoke` 复现；
- 顺带把错误码表固化了（`0x80048d19` 请求体形状、`0x80040216` 记录不存在、`0x80040333` 重复检测、`0x80044150` 并发冲突、`0x80048423` 受管组件、`0x8004a0f6` 状态转换、`0x80060888` 不支持的属性），以及三个真花过时间的坑：成功执行的 trace 存空串、`$count` 在 5000 截断、元数据读与业务数据读是两道闸；
- 安装方式：复制到 `~/.dsh/skills/d365-troubleshooting/`（见 INSTALL）。就是纯 Markdown，按各自环境改。

## 0.31.0

批量改数：在一个环境里按显式 id 清单改多条记录的字段，形态与迁移一样——先只读预演，再人工确认。

- `d365_data_sync` 新增 `action=plan-update`：一个环境、一份显式 `ids`（去重，上限 1000 条）加一份 `values`（字段逻辑名 → 新值）。预演会读出现有值做 **before → after** 预览（前几条），列出不存在的 id，并让你确认「记录范围、更新字段、Bypass」三项；
- **故意不接受 `filter` / `fetchXml`**：按查询条件批量改没有撤销键。先用 `d365_data action=query` 查出 id，再传进来；
- 只支持标量字段：`values` 里出现 lookup 会以 `lookup-unsupported` 拒绝，因为 lookup 必须按导航属性名绑定（单条改走 `d365_data_write`）；
- 执行沿用迁移那套保障：`plan-update` 要 `data.read`，`execute` 要 `data.write` 且人在确认卡片上批准；写请求按有界并发跑、默认带 `MSCRM.BypassCustomPluginExecution`，逐 id 的执行记录落在 `.d365/data-sync/runs`。只改不删。

## 0.30.0

这一版补的是「看现场」：能查一条记录、能调一条消息、能读插件跟踪日志。

- 新工具 `d365_trace`（读插件跟踪日志）：`list` 列最近的失败、`get` 看某一条的异常全文与 messageblock、`summary` 按「插件类型 + 消息 + 表 + 异常首行」归并签名——300 条失败通常只有几个签名，签名一样就是同一个 bug 在反复发生。默认只看抛异常的记录；顺带修正一个真问题：**成功执行的 trace 存空串而不是 null**，只写 `exceptiondetails ne null` 会把成功执行也列成失败（实测 sit 168 小时从 300 条 / 25 个签名收敛到 104 条 / 7 个签名）；
- `d365_trace` 会屏蔽插件写进 messageblock 的凭据（`secureConfig` 里的 `ClientSecret`、`Authorization: Bearer …`），输出与产物里都是 `***` 并告知屏蔽了几处。跟踪日志按业务数据处理，需要「读取业务数据」；
- 新工具 `d365_invoke`（调一条 action / function）：返回 HTTP 状态与响应体，**失败不抛异常**，把状态码、Dataverse 错误码和响应体原样给出来——复现问题时这一步最有用。权限按方法分：`GET` function 走「读取业务数据」，`POST` action 走「调用消息」（`message.invoke`，默认关闭，每次都在对话里确认）；
- `d365_data` 新增 `action=query`：自选列、排序、`$expand`、按主键取一条（支持带引号的备用键），标题区分「共 N 行 / 已列 N / 共 M 条 / 可能还有更多」。以前只有 count/group/sample，想看具体某几条得自己拼 OData 再绕过工具。

## 0.29.0

这一版修的是「看结构」时最容易误导人的几个地方：错误码被丢掉、清单被静默截断、派生列读不到、产物读不回来。

- 修复：`D365Error` 现在保留 Dataverse 错误码与响应体。以前 `0x80048d19` 只活在一行中文消息里，模型复制不出来也搜不到；现在错误对象带 `errorCode`、`body`，并在消息里附上该码的成因与下一步（`0x80048d19` 载荷形状、`0x80060888` 属性或查询参数不被支持、`0x80040333` 重复检测、`0x80044150` 并发冲突等）；
- `d365_metadata` 新增 `step_images` 资源（插件步骤的注册镜像：镜像类型、别名、参与镜像的字段），`plugin_steps` 默认 `$expand` 插件类型与消息名——步骤的 `name` 经常是空的，以前摘要里认不出是哪一步；
- 清单型资源（`plugin_steps`、`plugin_types`、`step_images`、`attributes`）默认上限从 200 提到 1000。成熟组织的 `sdkmessageprocessingsteps` 实测 5000 条以上，200 行 + 按名称排序会让要找的步骤「看起来不存在」；
- 结果被截断时摘要改成「已列 N 条 / 共 M 条（M 取自服务端 `$count`，其上限 5000 显示为 ≥5000）」，不再只有一句「还有更多」；
- `d365_metadata` 支持按字段 keyed 读取并 cast 到派生类型（`attribute` + `cast`）：`DefaultValue`、`OptionSet`、`Targets` 这些列不在 `AttributeMetadata` 基类型上，以前 select 它们只能拿到 400；
- 显式传 `select` 时摘要表格跟着显示这些列（以前固定按资源默认列渲染，"我要的 DefaultValue" 会被四列默认字段挡掉）；
- `d365_health` 增加「插件跟踪」列（组织 `plugintracelogsetting`：关闭 / 仅异常 / 全部）。查不到跟踪日志最常见的原因就是它是关的，而这一列以前完全不可见；
- `d365_reports` 新增 `action=view`：按行窗口读回一个产物，支持 `match` 过滤、`offset`/`limit` 翻页、`wrap` 折行，`.json` 默认缩进展开；只允许读 `.d365` 目录内的文件，越界的绝对路径会被拒绝。以前只有「文件名 + 大小」，500 KB 的结果等于没保存。

## 0.28.1

迁移写入改用真实的导航属性名，设置页的语言也跟着 DSH 切了。

- 修复：`d365_data_sync` 原来拿字段逻辑名拼 `@odata.bind`，而 Web API 认的是关系的**导航属性名**。自定义关系里两者常常不同（`contoso_approverid` 要绑 `contoso_ApproverId`、`contoso_geographicunitid` 要绑 `contoso_GeographicUnitId`），这类字段原来 100% 报 `0x80048d19 … An undeclared property`，而预演看不出来。现在每个实体先从 `RelationshipDefinitions` 读一张「逻辑名 → 导航名」映射，写请求按导航名绑定；预演会把两者不同的字段单独列出来，读不到映射时退回逻辑名并在「需要注意」里说明；
- 修复：旧版本存下的待执行计划没有这张映射，`execute` 现在直接以 `stale-plan` 拒绝，提示重新 `plan`，不再把旧错误重复一遍；
- 写请求的 `content-type` 补上 `charset=utf-8`，非 ASCII 值不再依赖服务端猜编码；
- 修复：设置页原来在 `apply` 里只读一次 `ctx.get('locale')`，locale 服务晚到就永远拿不到，整页恒为英文。改成 `ctx.inject(['locale'])` 等它就绪，并用模块级订阅把语言变化推给已挂载的页面；词典也改成一次 `register('d365-meta', DICT)`。

## 0.28.0

删未受管层不再只限表和字段，`d365_layers` 认识的组件类型全部支持。

- `d365_metadata_write plan-remove-layer` 接受全部 11 种 `componentType`（`Entity`、`Attribute`、`OptionSet`、`SavedQuery`、`Workflow`、`SystemForm`、`WebResource`、`PluginType`、`PluginAssembly`、`SdkMessageProcessingStep`、`CustomAPI`）；发给 `RemoveActiveCustomizations` 的数值 `ComponentType` 取自真实服务上的 `solutioncomponent.componenttype` 选项集，不是猜的（`CustomAPI` 用它所在表自身的 object type code，10519）；
- 计划里先完整列出层栈，再说明删完由哪一层接管，删之前不用打开 JSON 也能核；
- 删除后的发布范围跟着组件走：表或字段发布该表，表单或视图发布其所属表，选项集发布该选项集，其余走全量发布——归属查不到时不猜，退回全量发布而不是发错范围；
- 修复：不归属任何表的表单，Dataverse 的 `objecttypecode` 会返回字面量 `none`，原先会被当成表名传进发布；现在按「不缩小发布范围」处理。

## 0.27.0

全局选项集能查层了，层输出说清了 `Active` 是什么，令牌也从「每个请求取一次」改成「并发只取一次」。

- `d365_layers` 支持 `componentType: OptionSet`：先用 `GlobalOptionSetDefinitions(Name='…')` 取 `MetadataId`，再按 `msdyn_solutioncomponentname = 'OptionSet'` 查层表。本地选项集跟着字段走，仍用 `componentType: Attribute` 加 `entity` 查；
- 层输出把未受管层标成 `Active（未受管）`，每个环境末尾明确一句：最上层是未受管层，还是这个环境根本没有未受管层。Active 层的更新时间显示「不记录」（它的 `msdyn_overwritetime` 恒为 `1900-01-01`，原来会渲染成一个假日期）；
- `d365_metadata` 的 `option_sets` 新增 `name` 参数：一次 keyed 请求取一个，不用再拉全部 987 个；找不到返回 404，报「该环境没有名为 X 的全局选项集定义」；
- 给 `option_sets` 传 `filter` 会被当场拒绝（`filter-unsupported`），不再把原始的 `$filter is not supported` 抛给用户——该端点返回 HTTP 405；
- 取令牌改成并发合流：同一环境的并发请求共用一个令牌请求（实测 8 个并发原本发 8 次 OAuth，现在 1 次），提前刷新窗口从 1 分钟放宽到 2 分钟；
- `d365_layers` 的 description 现在列出全部 11 种支持的组件类型，传错 `componentType` 不必再靠一次失败去发现。

## 0.26.0

解决方案层现在可写了，但只开一种：移除未受管的自定义层。

- `d365_metadata_write` 新增 action `plan-remove-layer` 与能力 `layer.remove`（「移除自定义层」，高危、默认关闭）：只有最上面那层显示为 `Active`（未命名的未受管层）时才删，删完由解决方案最后带来的那层重新生效；
- 计划里写出整条层栈、被删的层、以及接手的是哪一层（没有下层就是「系统定义」）；执行仍走同一张确认卡片和同一次发布，发布范围收窄到受影响的表；
- 背后只有 `RemoveActiveCustomizations` 一个消息。最上层属于某个解决方案时直接拒绝（`not-active-layer`）：那种定义归那个解决方案管，要么在解决方案里移除组件，要么发一个新 patch 覆盖它；
- `DeleteAndPromote` 与 `RemoveSolutionComponent` 明确不做；
- 层的解析函数（`COMPONENT_TYPES`、`resolveComponentId`、`buildComponentFilter`）从 `lib/tool-layers.js` 导出，读和写共用同一套解析；
- `RemoveActiveCustomizations` 加入元数据写白名单，所以这个操作要的是 `layer.remove`，而不是 `data.write`。

## 0.25.0

元数据读取变成一项独立权限，权限页也从一个宽表改成按环境分块。

- 新增能力 `metadata.read`（「读取元数据」），默认开启、排在权限页最前：关掉它连表、字段、表单、视图、层都读不到；至此每一次访问都会先查权限，请求没通过闸就到不了环境；
- `lib/client.js` 一处判定：元数据实体集要 `metadata.read`（`metadata-read-forbidden`），其余 `GET` 要 `data.read`（`data-read-forbidden`），非 `GET` 的写要 `data.write`（`data-write-forbidden`）——都在取令牌之前；
- 权限页每个环境单独一块、用分隔线隔开，块头显示该环境「已授权 x/y」；「元数据默认可读」的说明只在标题下出现一次；
- `write.environments` 的条目改为三态：没有条目 = 未配置（元数据默认可读）、空数组 = 全部关掉、列表 = 只开列出的这些。之前空数组在读取时会被丢掉，等于悄悄把默认值又打开了；
- `write.capabilityVersion`（2）用来区分「旧文件里的条目还没见过 metadata.read」：这些条目会被自动补上它，升级后行为不变。

## 0.24.1

第一次真写 550 条全部失败：每个请求都返回 `0x80048d19 … A 'PrimitiveValue' node with non-null value was found when trying to read the value of the property 'contoso_bg'`。一条也没写进去，修好后用同一个计划重跑。

- lookup 改为按 `@odata.bind` 导航属性发送 —— `"contoso_bg@odata.bind": "/contoso_geographicunits(<guid>)"` —— 而不是把裸 GUID 写进属性列；Dataverse 对任何 lookup 都拒绝后者；
- `ownerid` 同样用 `@odata.bind`，按源所有者实际类型指向 `/systemusers(...)` 或 `/teams(...)`，且只在所有者需要重映射时才写；
- 延后解析的 lookup（父记录创建后才拿到目标 GUID）不再塞进新建请求体，改为创建后用 `PATCH` 补；原代码只处理了普通列；
- 离线写路径测试改为断言请求体的真实形状，不再只判断「有某个键」——这正是裸 GUID 之前能混过去的原因。

## 0.24.0

`d365_data_sync` 按真实测试的用法改预演流程：第一次真迁移（SIT → DEV）暴露了「不问条件就出全量计划」的问题。

- 预演报告必须列清三件事并请执行者确认：**迁移条件**（默认整表；数据量大时建议用 `since` / `filter` / `ids` / `fetchXml` 缩小）、**迁移字段**（默认全部；清单里含主键就等于保持 GUID 一致）、**是否 Bypass 自定义插件**（默认跳过）；
- 不给条件不再报错：默认按整表预演，并在「需要注意」里说明读到多少条、是否已到 `maxRecords` 上限、其余未纳入本次计划；
- 预演报告新增「权限（execute 需要）」段：源读取 / 目标读取 / 目标写入各自是否已开启；缺 `data.write` 时当场提示去设置页「权限」勾「新增/修改业务数据」，而不是等 `execute` 才被拦下；
- Bypass 默认改为开（跳过目标环境的同步插件，避免触发下游通知/集成）；`execute` 时也可以显式传 `bypassPlugins=false` 关掉。

## 0.23.0

新增 `d365_data_sync`：业务记录跨环境迁移。

- 两段式：`plan` 只读预演（落 `.d365/data-sync/plans`），`execute` 在确认卡片上批准后才写（记录落 `.d365/data-sync/runs`）。计划里写明数据量、字段清单、每个 lookup 的解析结果、owner 映射、冲突与「是否 Bypass 自定义插件」；
- 默认镜像：保持源 GUID（带 `overriddencreatedon` 保留创建时间、`MSCRM.SuppressDuplicateDetection`）；`keepGuid=false` 时由目标分配主键，批内引用按依赖顺序重映射并在创建后二次 `PATCH` 补齐（环也能走通）；
- lookup 先按 GUID 在目标找同一条，再按主名精确匹配；命不中记「缺失」，多处同名记「歧义」。多态 lookup 先在源环境确定它指向哪张表——`Targets` 在基础 `AttributeMetadata` 上不可选（0x80060888），改从 `LookupAttributeMetadata` 读；
- 范围必须明确（`since` / `filter` / `ids` / `fetchXml`，或 `mode=all` 配 `maxRecords`），范围不明直接报错要求补充，不猜「今天新增的」；
- 目标已存在同 GUID 默认只报告不写，`conflict="overwrite"` 才逐条 `PATCH`；缺失引用默认跳过这些记录，`null` 清空、`fail` 整体拒绝；
- 权限沿用两道闸：`plan` 要源和目标 `data.read`，`execute` 还要目标 `data.write`；只新增/修改，不删记录。

## 0.22.2

真实 UAT 环境上发现的问题修复。

- `d365_health` 不再把 Completed 的异步作业算成失败、把 Ready 算成挂起：`asyncoperation` 的 `statecode` 是 0 Ready / 1 Suspended / 3 Completed，失败要再看 `statuscode 31`（Completed 下还有 30 Succeeded、32 Canceled）。在 UAT 上「近期失败」从 59,293 降到 124——正是 `statecode eq 3 and statuscode eq 31` 的条数——失败清单也不再混入成功的作业（原先列出的某作业 577/577 行都是 statuscode 30）。Ready 的作业单独有「排队中」一列，失败行带上真实的 `operationtype`；
- `d365_metadata` 的 `workflows`（以及 `business_rules`）默认只返回定义行（`type eq 1`）：Dataverse 给每个流程另存一条同名、`workflowid` 不同的激活行（`type 2`），于是每个流程出现两次、计数翻倍。显式传 `filter` 时默认过滤让位而不是 AND（所以 `type eq 2` 可用），`type` 也进入展示列；
- `d365_layers` 在多环境查询时，某个环境没有该组件不再让整次调用失败：键值元数据查询的 404 视为「该环境没有」，只在该环境报告，其它环境照常返回层并参与对比；全部环境都没有才报错；
- 产物路径改为绝对路径（`writeArtifact`），返回里打印的路径可以直接从会话工作区打开，不再是相对插件 cwd 的 `../../../Documents/...`。

## 0.22.1

按 npm 包的要求补齐。

- `package.json` 增加 `repository`、`homepage`、`bugs`、`keywords`、`author` 与 `publishConfig.access: public`，npm 页面上不会是一片空白；
- 文档把 npm 装法提到第一位（`install_bundle target="dsh-d365-kit@<版本>"`），Git 与本地目录作备选；`PUBLISH.md` 补了公网 npm 与内网 registry 两种 `npm publish` 写法。

## 0.22.0

配置可移植。

- Handler 检查不再内置项目前缀：`handlerPrefixes` 默认为空，改从源环境的未受管解决方案推断（占多数的发布者前缀，再加 `new_`）。合作方与示例解决方案被排除——它们压缩过的脚本会让每个 Handler 都像缺失；
- 漂移报告与工具输出会说明用了哪些前缀、来自配置还是自动推断；
- `d365.config.example.json` 增加 `handlerPrefixes`。

已在真实环境验证：用自动推断出的前缀，Handler 检查结果与原先写死的前缀完全一致（同样 14 条）。

## 0.21.0

发布整理版。

- 文档重组：README 作为入口，新增 `docs/`（安装、工具参考、场景、权限、检查规则、故障排查、结构）与 `examples/`；
- 新增 `CHANGELOG.md`、根目录 `.gitignore`；
- 每份文档都有中英两版：`README.md` / `README.zh-CN.md`、`INSTALL.md` / `INSTALL.zh-CN.md`、`CHANGELOG.md` / `CHANGELOG.zh-CN.md`、`docs/en/` / `docs/zh/`（文件名一致）、`examples/prompts.en.md` / `examples/prompts.zh-CN.md`，每篇顶部都有语言切换；
- `d365.config.example.json` 补齐权限、保留策略、GitLab 段；
- `package.json` 的 `files` 加入文档与示例；
- 采用 MIT 许可证（`LICENSE` 与 `package.json` 的 `"license": "MIT"`）。

代码与 0.20.0 一致，无行为变更。

## 0.20.0

改名为 `dsh-d365-kit`。

- 包名、bundle entry id、`index.js` 的 `name`、`client.js` 的模块 id 统一为 `dsh-d365-kit`；
  后两个是运行时自报名字，漏改会让加载器把同一模块执行两次，报 `duplicate factory registration` 并让整个设置页消失；
- 设置页标题改为「D365 工具箱 / D365 Toolkit」，描述覆盖读、写、检查三类能力；
- `locale/{zh,en}.json` 的 `tools` 补到 15 条；
- 新增 `INSTALL.md`；`cordis.patch.yml` 注释恢复 UTF-8。

## 0.19.1

审查后的四项修复。

- `/write/cancel` 检查计划状态：非 `pending` 一律 409，不再能删掉正在执行的计划；
- `/write/publish` 重新校验写权限与环境空闲，忙时返回 409 而不是原始 429；
- 删除文件的阻断只在确实还有表单引用时报；
- JS 引用分析拆成「字段 / 列 / 需人工判断」三组，字段缺失按字段聚合：所有表单都没有 = 阻断，只有部分没有 = 警告。

## 0.19.0

- `executePlan` 增加计划状态机 `pending → running → done/failed`，第一次写入前落 `running`；工具与设置页都拒绝非 `pending` 计划；
- 重试策略按方法区分：`GET`/`HEAD` 在网络错误与 5xx 上重试，`POST`/`PATCH`/`DELETE` 只在 429 时重试；
- 表单 Handler 检查收敛：只看项目脚本、先查自己的库、预算 400 个脚本，误报从 306 条降到 14 条；
- `d365_reports` 的总数改用磁盘统计，截断时明确标注；
- 健康检查不再渲染空的失败原因。

## 0.18.0

数据治理。

- 保留策略：快照 / 报告 / diff / 查询留证 / 变更记录各有份数与天数上限，写产物后自动清理；
- `d365_reports` 增加 `cleanup`（默认预演）与 `compact`（缩进 JSON 压成单行）；
- 设置页新增「数据」标签：占用、每类明细、预演与执行、压缩；
- 快照写入改为单行 JSON，实测四份快照省 68 MB；
- 修复设置页某路由未声明请求体模式导致 GET 返回裸 400 的问题。

## 0.17.0

- 契约豁免（`waivers.json`，必须有过期时间）与漂移趋势（`contract-history.json`）；
- 契约检查补充表单引用的 Web 资源、站点地图、表单 Handler；
- 新增 `d365_health`（挂起/失败作业、正在进行的导入发布）；
- 新增 `d365_reports`（产物索引）；
- 同一 `message|stage` 多步骤时提示 rank 冲突；JS 取值写法扩到 9 种；
- 快照过期提示、权限「复制到其他环境」。

## 0.16.0

契约矩阵与漂移引擎 `d365_contract`：程序集、插件类型、步骤（消息 + stage + mode）、选项值。

## 0.14.0 – 0.15.0

- `data.write` 与 `d365_data_write`：新建/修改业务记录，需授权且每次确认，审计不落值；
- `d365_code_check` 增加 C# 分支：程序集精确匹配、类型/步骤/镜像/过滤属性核对，共享工程降为警告。

## 0.11.0 – 0.13.0

- `d365_code_check`：GitLab MR → Web 资源 → 表单字段/Handler 核对，输出阻断/警告/人工确认；
- 设置页新增 GitLab 标签（地址、默认项目、只读令牌、连通性测试）；
- `d365_refs`：字段 / Web 资源 / 程序集的反向索引；
- `d365_data`：count / group by / sample，受 `data.read` 管控。

## 0.7.0 – 0.10.0

- 设置页改为六标签（环境、权限、计划、数据、GitLab、常规），语言跟随 DSH；
- 执行前检查：环境正在导入/发布时拒绝写入；
- 只发布受影响的组件（`PublishXml` 而非 `PublishAllXml`），后台执行并记录结果；
- 迁移评估 `d365_migrate`：层遮蔽、缺失、选项值丢失、版本与受管状态。

## 0.1.0 – 0.6.0

- 元数据查询（19 类资源）、多环境对齐；
- 解决方案层 `d365_layers`（虚拟实体，必须组件 id + 类型）；
- 快照 `d365_snapshot` 与对比 `d365_diff`（manifest 记录完整性、噪声过滤）；
- 环境配置与设置页；
- 写入能力：选项集增/改/删值、字段增/改/删、表显示名、系统视图列；计划 → 人工确认 → 执行 → 审计；
- 修掉一批真实环境差异：`organization` 列缺失、元数据端点不支持 `$top`/`$orderby`、换用户后令牌缓存未失效、层表必须带类型。
