# 权限与写入

**[English](../en/permissions.md)** | 简体中文

## 默认姿态

装好之后是**只读**：

- 元数据（实体、字段、表单、视图、插件、解决方案、层、站点地图…）由 `metadata.read` 控制，**默认开启**——没在配置里显式列出的环境视为已授权；
- **业务记录**默认读不到，需要按环境授权 `data.read`；
- 任何修改都需要按环境授权对应能力，且每次执行要人确认。

「能看什么」和「能改什么」放在同一份按环境的能力表里，因为这两件事本来就该一起管。页面上每个环境单独一块，用分隔线隔开。

## 能力表

配置在 `d365.config.json`：

```json
{
  "write": {
    "capabilityVersion": 2,
    "environments": {
      "dev": ["metadata.read", "data.read", "optionValue.add", "attribute.add", "view.columns"],
      "sit": ["metadata.read", "data.read"],
      "uat": []
    },
    "solutionUniqueName": "ContosoBase"
  }
}
```

- 环境**没有条目** = 还没配过，保持默认（只开 `metadata.read`）；
- 环境条目是**空数组** = 全部关掉，连元数据也读不到；
- `capabilityVersion` 由设置页保存时写入。旧文件（没有这个字段）里已有环境条目会被自动补上 `metadata.read`，也就是维持升级前的「元数据随时可读」行为。

| 能力 | 真实 HTTP 操作 | 分组 | 作用 |
| --- | --- | --- | --- |
| `metadata.read` | 元数据 `GET` | 元数据 | 读表/字段/表单/视图/插件/解决方案层（默认开启） |
| `data.read` | 业务数据 `GET` | 数据 | 读取业务记录 |
| `data.write` | `POST` / `PATCH` | 数据 | 新建或修改业务记录（高危，不含删除） |
| `optionValue.add` | `InsertOptionValue` | 选项集 | 新增选项值（全局或字段本地） |
| `optionValue.updateLabel` | `UpdateOptionValue` | 选项集 | 改选项标签 |
| `optionValue.delete` | `DeleteOptionValue` | 选项集 | **永久删除**选项值（高危） |
| `attribute.add` | `POST EntityDefinitions(...)/Attributes` | 字段 | 新增字段 |
| `attribute.update` | `PUT` 字段 URL（`MSCRM.MergeLabels`） | 字段 | 改显示名、描述、必填级别 |
| `attribute.delete` | `DELETE` 字段 URL | 字段 | **永久删除**字段及其数据（高危） |
| `entity.update` | `PUT` 实体 URL（`MSCRM.MergeLabels`） | 表 | 改表显示名与描述 |
| `view.columns` | `PATCH savedqueries(id)` | 视图 | 在系统视图里增删列（只改 `layoutxml`） |
| `layer.remove` | `RemoveActiveCustomizations` | 组件层 | **永久移除**组件最上面的未受管自定义层（高危；支持表、字段、选项集、表单、视图、流程、Web 资源、插件、自定义 API） |
| `role.admin` | `Associate` / `AddPrivilegesRole` | 安全角色 | 给用户/团队加角色、移除角色、给角色加或减权限（高危：一次误操作可以把数据开给不该看到的人） |
| `message.invoke` | 任意 `POST` action | 消息 | 调一条 Dataverse 消息。消息由目标环境的插件实现，可能写数据、发通知或调外部系统（高危，每次调用都在对话里确认） |
| `solution.create` | `POST solutions` | 解决方案 | 新建**未受管**解决方案；发布者必须已存在，受管一律拒绝 |
| `solution.update` | `PATCH solutions(id)` | 解决方案 | 改未受管解决方案的显示名 / 版本 / 描述；受管一律拒绝 |
| `solution.component.add` | `AddSolutionComponent` | 解决方案 | 把已有组件加入未受管解决方案；只增不减，受管组件跳过 |
| `customapi.create` | `POST customapis` | Custom API | 在选定解决方案中新建未受管 Custom API（含请求参数、响应属性）；名称必须匹配发布者前缀 |
| `customapi.update` | `PATCH customapis(id)` | Custom API | 改未受管 Custom API 的显示名 / 描述 / 可见性 / 执行权限 / 插件类型，或增补参数；受管与不可变字段一律拒绝 |
| `workflow.write` | `PATCH workflows` | 工作流 | 改未受管、未激活定义的名称 / 描述，或启停经典工作流；调用自定义操作另需 `message.invoke` + `data.write` |
| `plugin.write` | `PATCH pluginassemblies` | 插件 | 替换已有未受管程序集的 DLL；不注册、不修改、不删除类型 / 步骤 / 映像 |

设置页「权限」里按环境勾选，支持「复制到其他环境」。

## 三道闸，一处判定

判定收在 `lib/client.js` 一处，新增工具绕不过去——所有请求（含设置页里的「测试连接」）都从这里发出：

- **元数据读**：URL 的实体集名在元数据白名单（`EntityDefinitions`、`systemforms`、`savedqueries`、`webresourceset`、`solutions`、`msdyn_componentlayers`…）里，要求 `metadata.read`，报 `metadata-read-forbidden`；
- **业务数据读**：其余 `GET` 一律按业务数据拦截，要求 `data.read`，报 `data-read-forbidden`；
- **写**：非 `GET` 且不属于元数据消息（`PublishXml`、`InsertOptionValue`、`CreateAttribute`、`RemoveActiveCustomizations`…）的请求，先要求 `data.write`，否则报 `data-write-forbidden`；`d365_invoke` 的 `POST` 需要 `message.invoke`（被拒绝时 `message-invoke-forbidden`）**和** `data.write`（它的插件可能改数据），它的 `GET` function 仍是读，走 `data.read`；`d365_roles` 的写入（`Associate`、`AddPrivilegesRole`、`RemovePrivilegeRole`）走 `role.admin`（被拒绝时 `role-admin-forbidden`），它的四个读动作仍走 `data.read`；

拦截都发生在**取令牌之前**，不会把请求发到环境里。判定结果按环境缓存 2 秒，设置页改了权限后下一次工具调用就生效。

## 权限缺失时：反馈用户，不许绕行

权限配置是访问 D365 的**唯一入口**。被拒绝不是网络抖动，也不是「换个办法就行」：

- 工具结果会给出缺失的能力（如 `metadata.read`）、环境、以及「已在取令牌前中止，未发出请求」；
- 正确的下一步只有一条：**让用户到「D365 工具箱 → 权限」里勾选该环境的能力，然后重试**；用户勾选前重试不会成功，缩小请求、换环境、换工具也不会；
- 工具结果还会说明不勾选的代价：在用户勾选前，所有需要该能力的 `d365_*` 调用都会继续被拒绝，这次没有产生任何改动，重试也只会得到同样的拒绝；
- **禁止绕行**：不得自行获取或手搓 Entra / Dataverse 访问令牌，不得从 shell、脚本、其他工具或网页请求直接调用 Dataverse Web API，不得用「先写个脚本再说」的方式绕过权限；
- 插件的系统提示里常驻同一条规则，工具守卫还会在分发前拒绝命中 `login.microsoftonline.com` / `login.windows.net` / `Get-AzAccessToken` / `az account get-access-token` 或 `*.crm*.dynamics.com`、`dynamics.com/api/data` 的 shell、脚本、网页抓取调用（`direct-access-blocked`）。

这条约束没有开关，也不因工具、环境或提示词而改变。用户授予后，缓存最多 2 秒即刷新，同一调用重试即可继续。

写入前的确认卡同样不可绕过：会话没有提问界面时，`execute` 会以 `approval-required` 拒绝，且不写入任何内容；这是会话的批准设置，不是 D365 权限，不能通过在权限页勾选能力来替代。

## 两步写入

### 第一步：生成计划（只读）

`plan-*` 会读现状、跳过无变化项，把操作写成计划文件（`.d365/pending-writes/`），返回操作列表。

每个会真正产生改动的元数据计划还必须指明用户选定的解决方案（`solutionUniqueName`）：省略会报 `solution-required`，不会回退到设置页默认值；计划与确认卡片显示该名字，执行前再确认它仍存在且未受管。对比后没有任何改动的计划不需要解决方案，也不会被带入任何解决方案。

| 计划 | 约束 |
| --- | --- |
| `plan-add-options` | 按 `\|` 前的代码去重；新值从当前最大值 +1 顺延；已存在的代码进 `skipped` |
| `plan-relabel` | 只把标签确实变化的项放进计划 |
| `plan-option-delete` | 必须 `acknowledge: true`；不存在的值进 `skipped`，已有记录引用时 Dataverse 会拒绝 |
| `plan-add-attribute` | 表必须存在、字段必须不存在；`SchemaName` 必须带发布者前缀 |
| `plan-update-attribute` | 只放真正变化的项 |
| `plan-delete-attribute` | 必须 `acknowledge: true`，否则直接拒绝 |
| `plan-update-entity` | 只改显示名 / 描述 |
| `plan-view-columns` | 按视图名定位系统视图（同名用 `entity` 区分）；只改 `layoutxml` 的 cell 列表，不动筛选条件 |

局部选项集（字段自带的选项集）用 `entity` + `attribute` 指定，全局选项集用 `optionSet`。

### 第二步：执行（要人）

```
执行 mw04aul6-1ci6aa
```

agent 调 `d365_metadata_write action=execute planId=...`，会：

1. 读计划，检查状态必须是 `pending`；
2. 检查该环境**现在**仍持有这项能力；
3. 查环境是否正在导入/发布（见下）；
4. 弹确认卡片：环境、目标、操作条数、前 10 条操作；含删除时额外提示不可恢复；
5. 点「批准执行」→ 逐条写入 → 后台发布 → 记审计。

也可以到设置页「计划」标签里审阅并执行**元数据**计划（同样的二次红色确认）。两条入口共用同一套校验。安全角色计划（`d365_roles`）只在对话里那张卡片上执行：设置页会拒绝并提示「安全角色计划只能在 d365_roles 的对话里执行」——角色、对象与权限是在卡片上写清的。

### 计划状态

`pending → running → done / failed`

第一次写入前就落 `running`，所以进程中途被杀不会留下一个「看起来还能点」的计划。非 `pending` 的计划，工具与设置页**都拒绝**执行和取消——写操作不是幂等的，重跑会重复提交已经生效的部分。要重做必须重新生成计划。

### 执行前检查

Dataverse 在导入或发布期间持有定制化锁。微软第一方更新就是以解决方案导入形式进来的，一个环境一天里很大一部分时间在做这件事——此时写入要么 `0x80071151`，要么一直等锁直到超时。

所以执行前查 `msdyn_solutionhistories` 里 `msdyn_endtime` 为空的行：

| 情况 | 行为 |
| --- | --- |
| 有记录且开始时间在 `busyWindowMinutes`（默认 120 分钟）内 | 拒绝执行，报出正在进行的操作（`environment-busy`） |
| 只有更早的记录（残留僵尸行） | 不阻塞，结果里提示一句 |
| 查不到表（没权限） | 跳过检查，结果注明没检查成 |

`force: true` 可跳过，只在确认是残留时用。

### 默认解决方案

每次元数据修改都记在某个**解决方案层**里。不指定时进活动默认层（Default Solution），导出解决方案带不走，下游表现为「字段不存在」。

所以建议填「变更默认解决方案」：一个**已存在的未受管**解决方案唯一名。计划阶段就校验——名字不存在报 `unknown-solution`，受管报 `managed-solution`，不用等到执行才失败。

### 发布范围

写完只发布**受影响的组件**：

- 选项集操作 → 对应选项集（本地选项集 → 所属表）；
- 字段 / 表 / 视图操作 → 所属表。

负载形如：

```xml
<importexportxml>
  <entities><entity>account</entity></entities>
  <optionsets><optionset>contoso_taxcategoryos</optionset></optionsets>
</importexportxml>
```

一次发布是秒级到十几秒，而不是 `PublishAllXml` 把两千多张表重算一遍的分钟级操作。推不出受影响组件时才退回全量发布。发布在后台进行，结果写 `.d365/changes/publish-<planId>.json`；执行返回里会带 `publishState`（`skipped` / `running`）。

## 业务数据写入

`d365_data_write` 的三条约束：

- 需要 `data.write`，默认关闭；
- 只能写**一个**环境；
- 每次弹确认卡片，批准才发请求。

写入不需要发布（业务数据不是元数据）。审计只记字段名、不落值。没有删除。

## 安全边界

- **写接口挡的是别的页面，不是本机程序**：`/write/policy`、`/write/cancel`、`/write/execute`、`/write/publish` 要求 `x-d365-meta-write: 1` 头。跨站页面要带这个头必须过 CORS 预检，而这些路由不回应预检；若请求里有 `Origin`，还必须同源。认证通道会把 URL 改写成 `http://dsh.internal` 并吞掉 `Origin`，所以不能只靠 Origin 判断。以同一用户身份运行的程序同样能发这个头——它不是「人点过按钮」的证明。真正约束写入的是计划文件：人批准的计划 id 与内容、保证只执行一次的锁、执行前重新核对的权限。被拒的请求记 `.d365/write-guard.log`。
- **重试只对安全方法**：`GET`/`HEAD` 在网络错误与 5xx 上重试；`POST`/`PATCH`/`DELETE` 只在 **429**（服务端明确没执行）时重试。写入超时按「可能已生效」报错，让人去环境核对，而不是悄悄重发。
- **重新发布也要过门槛**：该环境必须仍持有当时那项能力，且先做一次空闲检查（忙时返回 409，而不是原始 429）。
- **取消与执行一样拒绝非 `pending`**：不会出现「页面说取消了、后台还在写」。
- **不可回滚**：元数据删除不可恢复，所以删除必须 `acknowledge: true`，卡片上还会单独提示。
- 写接口不提供批量脚本入口，也没有「跳过确认」的开关；`force` 只跳过空闲检查，不跳过确认。
