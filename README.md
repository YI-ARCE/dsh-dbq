# dsh-dbq

[DSH](https://github.com/deepseek-ai/deepseek-harness) 插件：数据库连接查询与受控写入。在对话里通过 6 个模型工具（`db_connections` / `db_tables` / `db_describe` / `db_query` / `db_write` / `db_ddl`）操作数据库；输入框 `@` 提供表引用选择器。执行层是单文件 Go 网关 `dbq.exe`，支持 **MySQL / PostgreSQL / SQLite**。

> **仅支持 Windows**（网关二进制为 `dbq.exe`）。

## 安装

### 1) 安装插件（网关已内置）

```powershell
# npm
dsh plugin --profile web add dsh-dbq

# 或直接从 GitHub 仓库装（仓库内自带 vendor/dbq.exe，无需单独下载）
dsh plugin --profile web add github:YI-ARCE/dsh-dbq
```

也支持本地 tarball：`dsh plugin --profile web add .\dsh-dbq-0.6.1.tgz`。

> git 安装首次会被 pnpm 拦构建脚本：按提示把打印的 key 加进 profile 目录 `pnpm-workspace.yaml` 的 `allowBuilds` 再重跑即可（本插件无构建脚本，通常不会遇到）。

### 2) 重启 dsh web（桌面壳 = 关掉窗口重开）

boot graph 在启动时组装，插件、模型工具与设置页都在重启后生效。装完打开 **设置 → 数据库连接 → 网关**，「就绪」徽章即一切正常。

## 网关解析顺序与手动放置（可选）

插件按以下顺序取 `dbq.exe`，通常内置副本直接命中：

1. **设置项**：设置 → 数据库连接 → 网关 中填写的完整路径（路径不存在会明确报错，不静默回退）；
2. **插件内置**：插件包内 `vendor/dbq.exe`（npm / git / tarball 安装都自带）；
3. **默认位置**：`%USERPROFILE%\.dsh\dbq\dbq.exe`。

手动放置仅在内置副本缺失时需要——从仓库直接下载
[`vendor/dbq.exe`](https://github.com/YI-ARCE/dsh-dbq/raw/main/vendor/dbq.exe)
放到默认位置，或在设置页填完整路径。

## 配置连接

**设置 → 数据库连接**：

| 字段 | 说明 |
|---|---|
| 连接 id | 对话中引用的名字，如 `shop-mysql` |
| 类型 | MySQL（3306）/ PostgreSQL（5432）/ SQLite（database 填文件路径） |
| 密码来源 | `inline` 明文存当前 profile 的 `cordis.patch.yml`（默认）；`env` 网关进程环境变量；`credential` DSH 凭据库（ref 默认 `dbq/<连接id>`，经 `DBQ_PASSWORD_<ID>` 注入网关） |
| 只读 | 默认开；`db_query` 始终只读，与此设置无关 |
| 允许模型写入数据 | `allowWrite` 控制 `db_write`，默认关闭 |
| 允许模型修改表结构 | `allowDDL` 控制 `db_ddl`，默认关闭，独立于数据写入授权 |
| 允许高风险操作 | `allowDestructive` 默认关闭，开启后仍需对应的写入权限和逐次审批 |
| 禁止表 | `denyTables` 词法黑名单，逗号分隔，如 `users.password_hash` |
| 限额 | 行数 / 超时可按连接覆盖全局默认（默认 200 行 / 8s / 单元格 2000 字符 / 结果 256KB） |

保存即时生效：设置页通过 `configForms` 修改 `tool-dbq` 条目的实时 Config，并持久化到当前 profile 的 Cordis patch。升级自旧版时，请将备份 `settings.yaml.imported` 的 `dsh-dbq` 段迁到 `tool-dbq` 的 `config`；不要删除备份。

## 使用

对话里直接说；或在输入框敲 `@` 打开表引用选择器：第一级列出启用的**连接**，Tab / 回车（或点行尾箭头）进入某个连接后第二级列出该库的**表**，顶部面包屑可返回上级；也可以直接输入 `连接.` 前缀（如 `@shop-mysql.`）直达该库的表列表。查询匹配不到任何连接名时，回退为跨连接的表名搜索。选中后插入表标签，发送为 `#db:连接[.schema].表` 记号；输入框左侧的数据库按钮等价于替你敲了一个 `@`。

> 查一下 shop-mysql 里订单量前十的用户

模型会依次 `db_connections` → `db_tables` / `db_describe` → `db_query`，查询结果以表格卡片展示，超限截断会标记 `truncated`。

### 分级写入（0.6.1）

启用连接并关闭只读，再按需授权。旧配置的 `allowWrite` 沿用原值，新增权限默认关闭。只需建表和加字段时，开启「允许模型修改表结构」即可。`db_connections` 返回各连接的有效配置权限和 `gatewaySupportsMutations`，会话预设和数据库账号仍可能限制操作。

| 工具 | 普通变更 | 还需高风险开关和逐次审批 |
|---|---|---|
| `db_write` | INSERT VALUES、INSERT SELECT、UPSERT、REPLACE INTO、带条件的 UPDATE / DELETE，支持 JOIN、子查询和批量 VALUES | 缺少外层 WHERE、只有常量等未识别出行过滤条件的 UPDATE / DELETE |
| `db_ddl` | 建表、加字段、增索引和约束、重命名、修改默认值或注释 | 删除或清空表、删字段、删索引或约束、替换字段定义、修改类型或非空约束 |

工作区权限下，所有变更都走 DSH 工具审批。完全权限下，普通变更自动执行，高风险操作通过 DSH 的交互式审批卡片逐次确认。卡片展示目标和完整 SQL，只有选择「仅本次允许」才会执行。拒绝、跳过、取消或无法发起交互时，SQL 均不会执行。只读或无法识别的预设仍拒绝写入。执行前核对会话权限、连接配置、网关路径、工具及 SQL。

`analyze` 在本地分析，不连接数据库。执行时 `write` 和 `ddl` 重用同一套规则。混合 ALTER 按最高风险处理。由于不读取现有列定义和索引属性，MODIFY / CHANGE 和 DROP INDEX 都按高风险处理，包括仅通过 MODIFY 调整列注释的场景。REPLACE 可能先删除冲突记录。条件检查无法保证实际影响行数。MySQL DDL 可能隐式提交或锁表，请保留备份并使用最小权限账号。

允许末尾分号、反引号（MySQL）、双引号标识符（PostgreSQL、SQLite）和重复单引号转义。各引擎仍需支持对应语法。写入暂不支持 SQL 注释、CTE、RETURNING、建表同时导入数据、账号管理、实例管理和多语句。

## MySQL 数据库范围（插件强制）

每个 MySQL 连接可在设置中开启或关闭「限制访问配置数据库」（`restrictDatabase`）。默认开启，旧配置未填写该字段时也按开启处理。开启时，连接的 `database` 是插件访问范围，不只是默认库，必须填写明确库名；配置为 `A` 时，插件在查询前、网关在写入预检和执行时拒绝 `B.表`，以及 `db_tables`、`db_describe` 或网页表选择器传入的 `schema=B`。`allowSchemas` 不会扩大 MySQL 的数据库范围。数据库名按精确大小写匹配。

关闭该开关（`restrictDatabase: false`）后，跳过插件的数据库范围及其附带的 SQL 语法校验，恢复按账号权限跨库访问；只读检查、连接写入授权、禁止表和 DSH 审批仍然有效。设置页会显示跨库风险提示，`db_connections` 会返回该开关状态（非 MySQL 为 `null`）。

只读查询开启限制时，当前库的普通表名、`A.表`、表别名、JOIN 和 SELECT/WITH 子查询仍支持。为了避免 MySQL 方言和执行注释绕过范围检查，此校验拒绝注释、双引号和反斜杠转义；请用反引号引用名称、单引号引用字符串、重复单引号转义。SHOW 仅支持当前库的 TABLES / COLUMNS / FIELDS / INDEX / INDEXES / KEYS / CREATE TABLE，以及适用的 LIKE 字符串筛选；不支持 SHOW DATABASES 或 SHOW WHERE 子查询。

此限制覆盖插件工具与表清单 API，包括自定义网关路径，但不是数据库服务器的权限隔离，直接运行网关不经过 DSH 审批。当前库中已有视图、存储函数等数据库对象可能间接访问其他库；严格隔离仍需把数据库账号权限限制在当前库，且审查这些对象的定义与执行者权限。PostgreSQL 的 schema 不等于 database，本次 MySQL 库限制不改变 PostgreSQL/SQLite 行为。

## 安全模型（网关强制）

1. 语句白名单：单条 `SELECT / WITH / SHOW / EXPLAIN / DESC`；禁止引号外分号（多语句）、`FOR UPDATE/SHARE`、`INTO OUTFILE/DUMPFILE`。
2. 会话级只读：PG `default_transaction_read_only`；MySQL 会话 `transaction_read_only`；SQLite `mode=ro`。
3. 限额：行数 / 单元格字符 / 结果字节 / 超时，可全局或按连接、按调用覆盖。
4. 连接级 `denyTables` 词法黑名单。
5. 网关配置经 stdin 传入（`--stdin-config`），密码不落命令行；stdout 恒为 JSON 信封。

## 故障排查

| 现象 | 处理 |
|---|---|
| 模型工具列表没有 db_* | 插件未生效：`dsh plugin --profile web` 确认已装 dsh-dbq，并重启 dsh web |
| 设置页网关显示「未找到」 | 内置副本与默认位置都没有 dbq.exe：按「网关解析顺序」手动放置，或在网关卡填完整路径后「重新检测」 |
| 「已找到但未响应」 | dbq.exe 可能被杀软拦截或损坏：重新下载放入，或加入白名单 |
| 工具报「设置的网关路径不存在」 | 网关卡清空路径，回退插件内置副本 |

## 卸载

```powershell
dsh plugin --profile web remove dsh-dbq
```

（当前 profile 的插件配置不会随插件卸载自动清除；`%USERPROFILE%\.dsh\dbq\` 下手动放置的网关也不会自动删除。）

## 开发

| 文件 | 作用 |
|---|---|
| `lib/index.js` | 宿主半：实时 Config（schemastery）+ 6 个模型工具 + `/dbq-api`（表清单、网关状态） |
| `lib/client.js` | 客户端半（预构建 bundle）：设置页（连接管理 + 网关状态卡）+ `db_query` 表格卡片 + `@` 表引用选择器（连接 → 表 两级 drill） |
| `vendor/dbq.exe` | 随包分发的 Go 网关（Windows x64）；更新网关后需重新发布插件版本 |
| `cordis.patch.yml` | bundle patch：官方层之后插入本插件 row |

从含同级 `dbq` 源码目录的工作区根目录运行以下命令。`pack:local` 先更新内置网关，再生成安装包。

```powershell
npm --prefix ./dsh-dbq run pack:local
dsh plugin --profile web add ./dsh-dbq/dsh-dbq-0.6.1.tgz
```

重启 DSH 后确认网关就绪。若显示「网关需升级」，请清空旧版自定义路径或更新到配套网关。仅替换插件脚本会导致写入预检失败。
