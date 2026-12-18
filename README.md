# wiki-dnd-parser

项目简介

- 用途：把 5etools 的中英文数据整理为适合 MediaWiki/灰机Wiki 导入的结构化 JSON 与 HTML 片段。
- 入口脚本：`src/build.ts` 负责检查缓存，`src/prepareData.ts` 负责生成数据和调度页面生成。
- 辅助脚本：`src/getGitRepo.ts`（`npm run getCnRepo`，按需拉取源数据）、`src/importBuquanshu.ts`（`npm run importBuquanshu`，以不全书目录为蓝本生成 `config/contents/测试` 初稿）、`src/refineContentsDrafts.ts`（`npm run refineContents`，补录 5etools 独有节点并修正图鉴类型）。\
  `src/wikiPageGenerator.ts`（`npm run page`，根据 `./output` 目录下输出的 JSON 文件，生成对应的 wiki 内容页面）
  `src/list-files.ts`（`npm run listFiles`，输出output跟page文件对应页面名的收集表格）
  `src/generateRaceTable.ts`（`npm run racetable`，补全`子种族名字替换词典.xlsx`缺失数据）
- 提供 `:partnered` 和 `:homebrew` 两个版本（如 `npm run start:partnered` / `npm run start:homebrew`），分别用于处理合作方（partnered）和所有第三方自制（homebrew）数据。

日常运行与缓存

先运行 `npm run start` 生成 JSON，再运行 `npm run page` 生成 Wiki 页面。只修改页面模板时可以直接运行后者。页面生成会保留内容相同的文件，清理本轮未生成的旧文件，请勿在 `output_page` 中保存手写文件。

两个默认命令各自把上次成功运行的指纹存到 `node_modules/.cache/wiki-dnd-parser/`。源码、配置、输入和输出均未变化时会直接复用结果，日志和生成时间也保持不变。目录指纹依据文件路径、大小和时间戳判断。Windows 使用系统 PowerShell 枚举目录，无法获取指纹时仍会执行生成流程。

如需跳过整轮缓存检查并重新生成，使用 `npm run start -- --force` 或 `npm run page -- --force`。若用保留时间戳的工具替换了同大小文件，也请使用此选项。`--force` 不清空数据目录，原有的 `npm run start -- --clean` 仍按原规则清理。`:partnered` 和 `:homebrew` 命令不使用整轮缓存。

运行逻辑概览

1. `createOutputFolders` 清空并重建 `./output` 目录结构。
2. 从 `src/config.ts` 的 `DATA_EN_DIR` / `DATA_ZH_DIR` 读取 JSON。
3. 依次处理：书籍、专长、物品基础数据、物品、法术、怪物。
4. 各 \*Mgr / exporter 做中英合并、ID 对齐、缺失记录。
5. `parseContent` 将 entries 解析为 HTML，并把 `{@tag ...}` 转成 `{{@tag|...}}`。
6. 输出产物到 `./output`，最后生成日志、ID 对照与标签统计。

导出架构
所有类型使用独立导出器（`src/exporters/*`），通过 `Promise.all` 并行处理提升性能：

| 导出器文件                        | 负责类型                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `spellExporter.ts`           | spell                                                                                          |
| `bestiaryExporter.ts`        | bestiary                                                                                       |
| `itemExporter.ts`            | item（baseItem + item + magicVariant）                                                           |
| `raceExporter.ts`            | race                                                                                           |
| `backgroundExporter.ts`      | background                                                                                     |
| `hazardExporter.ts`          | hazard                                                                                         |
| `trapExporter.ts`            | trap                                                                                           |
| `classExporter.ts`           | class / subclass                                                                               |
| `adventureExporter.ts`       | adventure（生成 namelist）                                                                         |
| `deityExporter.ts`           | deity                                                                                          |
| `languageExporter.ts`        | language                                                                                       |
| `rewardExporter.ts`          | reward                                                                                         |
| `psionicExporter.ts`         | psionic                                                                                        |
| `recipeExporter.ts`          | recipe                                                                                         |
| `homecraftExporter.ts`       | homecraft                                                                                      |
| `deckExporter.ts`            | deck                                                                                           |
| `bastionExporter.ts`         | bastion                                                                                        |
| `cultExporter.ts`            | cult                                                                                           |
| `boonExporter.ts`            | boon                                                                                           |
| `charOptionExporter.ts`      | charoption                                                                                     |
| `optionalFeatureExporter.ts` | optionalfeature                                                                                |
| `genericFileExporter.ts`     | 通用 file 模式核心逻辑（供上述独立导出器调用）                                                                     |
| `genericProfileExporter.ts`  | 其他通用类型（vehicle、vehicleUpgrade、variantrule、monsterfeature、condition、disease、action、skill、sense、object） |

- 共享 helper：`src/exporters/shared.ts` / `src/exporters/fluff.ts`
  - 负责 ID、重印版本聚合、fluff `_copy/_mod` 继承、双语拆分与文件名去重。

文件名非法字符转义表
文件名中的非法字符会被转义为安全的字符序列（Windows 和 Linux 通用）：

| 符号 | \\    | /(页面分隔符) | :     | \*    | "     | <     | >     | \|    | ?     | /(文本) |
| -- | ----- | -------- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- |
| 转义 | \_0\_ | \_1\_    | \_2\_ | \_3\_ | \_4\_ | \_5\_ | \_6\_ | \_7\_ | \_8\_ | \_9\_ |

输入数据与配置

- `src/config.ts` 定义：
  - `DATA_EN_DIR` 英文数据根目录（应包含 `books.json`、`items.json`、`spells/` 等）。
  - `DATA_ZH_DIR` 中文数据根目录。
  - 默认值为 `./input/5e-en/data` 与 `./input/5e-cn/data`。
- `npm run getCnRepo` 使用 HTTPS 从 `https://github.com/tjliqy/5etools-mirror-2.github.io.git` 拉取数据：
  - `data/` -> `./input/5e-cn/data`（中文）
  - `data-bak/` -> `./input/5e-en/data`（英文）
  - 如果数据不在 `./input/.../data`，请手动调整 `src/config.ts`。
  - 拉取完成后会自动做**中文可读性规范化**（`src/zhNormalizer.ts`）：中文语境里的半角标点转全角、`......` 转 `……`、中英文/数字之间补空格；`{@tag}`/`{{模板}}`/`[[链接]]` 等片段保持原样。homebrew 数据在 `getCnRepo:homebrew` 中同样处理。
- 目录清单会被 `createOutputFolders` 重置，请避免把其他文件放在 `./output` 下。

json 输出产物（`npm run start`）：

- `output/collection/bookCollection.json`
- `output/collection/featCollection.json`
- `output/collection/itemPropertyCollection.json`
- `output/collection/itemTypeCollection.json`
- `output/collection/itemMasteryCollection.json`
- `output/item/{来源}/*.json`（基础物品与物品，按来源分文件夹）
- `output/spell/{来源}/*.json`
- `output/bestiary/{来源}/*.json`
- `output/race/{母种族}/{来源}/*.json`
- `output/background/{来源}/*.json`
- `output/trap/{来源}/*.json`
- `output/hazard/{来源}/*.json`
- `output/class/{母职业}/{来源}/*.json`
- `output/subclass/{来源}/*.json`
- `output/adventure/{来源}/*.json`
- `output/feat/{来源}/*.json`
- `output/deity/{来源}/*.json`
- `output/language/{来源}/*.json`
- `output/reward/{来源}/*.json`
- `output/psionic/{来源}/*.json`
- `output/recipe/{来源}/*.json`
- `output/homecraft/{来源}/*.json`
- `output/deck/{来源}/*.json`
- `output/bastion/{来源}/*.json`
- `output/cult/{来源}/*.json`
- `output/boon/{来源}/*.json`
- `output/charoption/{来源}/*.json`
- `output/optionalfeature/{来源}/*.json`
- `output/vehicle/{来源}/*.json`
- `output/vehicleUpgrade/{来源}/*.json`
- `output/variantrule/{来源}/*.json`
- `output/action/{来源}/*.json`（动作；术语「动作」类型的数据来源）
- `output/monsterfeature/{来源}/*.json`
- `output/condition/{来源}/*.json`
- `output/disease/{来源}/*.json`
- `output/skill/{来源}/*.json`
- `output/sense/{来源}/*.json`
- `output/object/{来源}/*.json`
- `output/tables/{来源}/*.json`（表格数据，特殊处理）
- `output/namelist/*.json`（名字列表）
- `output/contents/book/*.json` / `output/contents/adventure/*.json`（目录）
- `output/logs.json`（缺失或异常记录）
- `output/idMgr.json` / `output/idMgr.xlsx`（中英 ID 对照）
- `output/tags.json`（解析到的 @tag 列表）

输出文件名格式：**英文名.json**（按来源分文件夹存放）

Wiki 页面输出产物（`npm run page`）：

中文页面名默认取当前条目自身的 `displayName.zh`，缺失或为空时才使用对应类型的备用名称。换皮职业沿用本条目的译名，原职业译名可作为重定向别名。例如 WoW 的 Warlock 正文页为「术士」，「魔契师」指向该正文页。

法术的 `classes` 使用英文 `name` 和 `source` 共同标识职业。显示中文名时，应在 `classnamelist.json` 中按 `name|source` 查找 `superior` 为空的主职业。例如 `Warlock|XPHB` 是「魔契师」，`Warlock|WoW` 是「术士」。同来源的主职业与同名子职业共用 Wiki 标题，主职业保留原 JSON 路径，子职业文件名加 ` (Subclass)`，例如 `Hunter (Subclass).json`。

- `output_page/法术/{来源}/*.wiki`（spell）
- `output_page/物品/{来源}/*.wiki`（item）
- `output_page/怪物/{来源}/*.wiki`（bestiary）
- `output_page/种族/{来源}/*.wiki`（race）
- `output_page/专长/{来源}/*.wiki`（feat）
- `output_page/职业/`
  - `output_page/职业/{来源代码}/*.wiki`（主职业和子职业重定向）
  - `output_page/职业/{出版物名}/*.wiki`（换皮职业正文和其他职业重定向）
  - `output_page/职业/2014（或2024）/*.wiki`（class）
- `output_page/背景/{来源}/*.wiki`（background）
- `output_page/扩展/{来源}/*.wiki`（book）
- `output_page/模组/{来源}/*.wiki`（adventure）
- `output_page/据点/{来源}/*.wiki`（bastion）
- `output_page/恩赐/{来源}/*.wiki`（boon）
- `output_page/角色创建选项/{来源}/*.wiki`（charoption）
- `output_page/状态/{来源}/*.wiki`（condition）
- `output_page/动作/{来源}/*.wiki`（action，卡片模板 `{{动作卡|名称|来源}}`）
- `output_page/疾病/{来源}/*.wiki`（disease，卡片模板 `{{疾病卡|名称|来源}}`）
- `output_page/语言/{来源}/*.wiki`（language，卡片模板 `{{语言卡|名称|来源}}`）
- `output_page/牌组/{来源}/*.wiki`（deck）
- `output_page/神祇/{来源}/*.wiki`（deity）
- `output_page/危害/{来源}/*.wiki`（hazard）
- `output_page/物件/{来源}/*.wiki`（object）
- `output_page/可选特性/{来源}/*.wiki`（optionalfeature）
- `output_page/奖励/{来源}/*.wiki`（reward）
- `output_page/陷阱/{来源}/*.wiki`（trap）
- `output_page/变体规则/{来源}/*.wiki`（variantrule）
- `output_page/载具/{来源}/*.wiki`（vehicle）
- `output_page/出版物首页/*.wiki`（出版物首页）
- `output_page/搜索/*.wiki`（按名称生成的搜索页：唯一名称直接重定向，英文名如有对应中文页则重定向到中文页；同名多页面生成 `{{消歧义页}}`，其下注明 `原文：xxx（英文）`，并按「分类 → 5E/5.5E·出版物」或「分类 → 出版物」分组，出版物名链接到 `出版物首页/…`）

Wiki 文件名格式：**中文名.wiki**（按来源分文件夹存放）

使用说明

1. 准备 Node.js 与 git；按需执行 `npm install`（请手动执行）。
2. 获取数据（二选一，也可同时执行）：
   - **官方数据**：运行 `npm run getCnRepo` 拉取官方仓库数据（中英文）。
   - **第三方合作（homebrew）数据（可选）**：运行 `npm run getCnRepo:homebrew` 拉取 homebrew 仓库数据（见下方 Homebrew 模式说明）。
   - 上述命令默认**增量拉取**（首次全量克隆，之后只拉后续变更）；如需「删除目录 + 全量克隆」的旧模式，使用对应的 `-lightweight` 命令或加 `--lightweight` 参数（见下方「数据拉取模式」）。
   - 如果不通过脚本拉取文件，而选择手动放数据，可在`src\config.ts`中修改文件路径。
   - 运行 `npm run racetable` 补全`子种族名字替换词典.xlsx`缺失数据，然后手动补充替换项。
```bash
# 拉取官方数据（增量）
npm run getCnRepo

# 拉取官方数据（全量克隆，旧模式）
npm run getCnRepo-lightweight

# 拉取第三方合作数据（增量）
npm run getCnRepo:homebrew

# 拉取第三方合作数据（全量克隆，旧模式）
npm run getCnRepo:homebrew-lightweight

# 补全子种族名字替换词典
npm run racetable
```
3. 修改 `src/config.ts` 的 `DATA_EN_DIR` / `DATA_ZH_DIR`。
4. 运行 `npm run start` 生成 `./output`（如需合并 homebrew 数据，使用 `npm run start:homebrew`；仅合作方使用 `npm run start:partnered`）。
```bash
# JSON 输出（./output）
npm run start

# JSON 输出（./output，仅合作方内容）
npm run start:partnered

# 处理官方 + 所有自制数据（含合作方和纯玩家自制）
npm run start:homebrew
```
5. 查看 `output/logs.json` 与 `output/idMgr.xlsx` 定位缺失翻译或 ID 不匹配。
6. 确认没有错误后，运行 `npm run page` 生成 `./output_page`（homebrew 模式：`npm run page:homebrew`）。
```bash
# Wiki 页面输出（./output_page）
npm run page

# Wiki 页面输出（./output_page，仅合作方内容）
npm run page:partnered

# 处理官方 + 所有自制数据（含合作方和纯玩家自制）
npm run page:homebrew
```
7. 运行 `npm run listFiles` 可查看`./output`与`./output_page`输出文件列表。
```bash
# 查看输出文件列表
npm run listFiles
```
---

### 数据拉取模式（getCnRepo）

`npm run getCnRepo` 与 `npm run getCnRepo:homebrew` 默认采用**增量拉取**，`--lightweight` 是两者共享的开关，用于退回旧的全量克隆模式：

| 命令 | 等价参数 | 行为 |
| --- | --- | --- |
| `npm run getCnRepo` | 无 | 增量拉取（git fetch + reset） |
| `npm run getCnRepo:homebrew` | `--homebrew` | 增量拉取（复用 blobless + 稀疏签出） |
| `npm run getCnRepo-lightweight` | `--lightweight` | 全量克隆（删除目录后重新克隆，旧模式） |
| `npm run getCnRepo:homebrew-lightweight` | `--homebrew --lightweight` | 全量克隆（旧模式） |

增量机制说明：

- 首次运行仍会全量克隆一次（建立本地缓存）：官方数据缓存到 `./repo-cache`，homebrew 数据直接缓存在 `./input/5e-en/homebrew` / `./input/5e-cn/homebrew` 的 `.git` 中。
- 之后每次运行执行 `git fetch --depth 2 --force` + `git reset --hard origin/<分支>`，只下载后续变更。
- 若增量拉取失败（例如上游强推导致浅克隆历史错乱），会自动回退为全量克隆。
- 也可以手动拼参数：`npm run getCnRepo -- --lightweight`（npm 传参需用 `--` 分隔）。

### Homebrew / Partnered 模式

项目支持处理 5etools 生态的第三方自制（homebrew）数据，并在此基础上支持合作方（partnered）模式，区分商业合作方内容与纯玩家自制内容：

- **Partnered 模式**（`start:partnered` / `page:partnered`）：仅加载标记为 `partnered: true` 的合作方内容，输出标记 `ispartnered: true`
- **Homebrew 模式**（`start:homebrew` / `page:homebrew`）：加载所有第三方自制数据（含合作方和纯玩家自制），合作方标记 `ispartnered: true`，纯玩家自制标记 `ishomebrew: true`

homebrew 数据仓库来自 [TheGiddyLimit/homebrew](https://github.com/TheGiddyLimit/homebrew)（英文）和 [tjliqy/homebrew-deploy](https://github.com/tjliqy/homebrew-deploy)（中文翻译），数据存放于 `./input/5e-en/homebrew` 和 `./input/5e-cn/homebrew`。

#### 指令对照表

| 指令 | 对应脚本 | 作用（相对基础版本的差异） |
| --- | ------- | ------------------------ |
| `npm run getCnRepo:homebrew` | `getGitRepo.ts --homebrew` | **增量拉取** homebrew 仓库数据（首次 blobless clone + sparse-checkout 仅下载 JSON，之后 `git fetch` + `reset` 仅拉后续变更）；生成 `replace-logs-homebrew.json` 跟踪变更；**全类别数据重组**（遍历所有类别目录的 JSON 文件，将参杂到错误目录的数据剪切到正确的类别目录，如 `spell/`、`item/`、`creature/`、`race/`、`class/`、`subrace/`、`table/`、`trap/`、`variantrule/`、`vehicle/`、`encounter/` 等 30+ 种类型）；**最后解析 `_copy` 引用**（在重组后的干净数据上解析 homebrew 引用的官方数据） |
| `npm run getCnRepo:homebrew-lightweight` | `getGitRepo.ts --homebrew --lightweight` | 与 `getCnRepo:homebrew` 相同，但采用旧模式：每次删除目录后全量克隆（`--lightweight` 开关） |
| `npm run start:partnered` | `prepareData.ts --homebrew --partnered` | 在加载官方数据时，自动加载对应的 homebrew 分类数据（**仅限合作方内容**），输出标记 `ispartnered: true` |
| `npm run start:homebrew` | `prepareData.ts --homebrew` | 在加载官方数据时，自动加载**所有** homebrew 分类数据（合作方 + 纯玩家自制），合作方输出标记 `ispartnered: true`，纯玩家自制标记 `ishomebrew: true` |
| `npm run page:partnered` | `prepareData.ts --page --homebrew --partnered` + `generateBookPages.ts` | 先生成含合作方数据的 JSON 输出，再生成对应的 Wiki 页面 |
| `npm run page:homebrew` | `prepareData.ts --page --homebrew` + `generateBookPages.ts` | 先生成含所有 homebrew 数据的 JSON 输出，再生成对应的 Wiki 页面 |
| `npm run generateContents:homebrew` | `generate-contents.ts --homebrew` | 合并 homebrew 的 book/adventure 元数据到出版物目录 `output/contents/` |
| `npm run splitBooks:homebrew` | `split-books.ts --homebrew` | 加载 homebrew 的 book/adventure 数据（含 book data 内容）到分割处理中 |
| `npm run racetable:homebrew` | `generateRaceTable.ts --homebrew` | 合并 homebrew 的 subrace/race 数据到`子种族名字替换词典.xlsx` |

#### `npm run getCnRepo:homebrew` 详细流程

1. **克隆/增量拉取仓库**：首次使用 `git clone --depth 2 --filter=blob:none --no-checkout` 进行 blobless 克隆，仅下载 tree 元数据；之后若本地已有仓库，则改为 `git fetch --depth 2 --force` + `git reset --hard` 增量拉取（失败自动回退全量克隆）
2. **稀疏签出**：通过 `sparse-checkout --no-cone` 仅签出 `*.json` 文件，跳过非 JSON 资源
3. **生成变更日志**：对比最近两次 commit，生成 `replace-logs-homebrew.json`（记录增删改的文件与数组）
4. **全类别数据重组**（第1步）：遍历所有类别目录下的 JSON 文件，检查每个键是否映射到 `KEY_TO_DIR` 中的其他目录。若发现数据参杂到错误目录（如 `spell/` 目录下出现 `monster` 数据、`item/` 目录下出现 `spell` 数据等），则将其剪切到正确的类别目录并合并到已有文件。覆盖所有 30+ 种类型目录，不仅限于 collection。**这是解决 homebrew 数据混乱的关键步骤。**
5. **解析 `_copy` 引用**（第2步）：在重组后的干净数据上解析 `_copy` 引用，确保引用指向正确的目录路径，避免因数据移动导致的引用断裂

#### Homebrew 数据合并机制

- `src/homebrewLoader.ts` 是 homebrew 模式的核心加载模块
- 通过 `loadHomebrewByKeys(locale, keys)` 按需加载指定类型（如 `['spell']`、`['monster']`）的数据
- 支持目录名异常映射（如 `monster` 键对应 `creature/` 目录，`boon` 对应 `boon/` 和 `cultboon/` 目录）
- 数据缓存机制：同一键的多次调用直接从内存缓存返回
- 通过 `mergeHomebrewBilingual()` 自动合并中英文 homebrew 数据到官方数据中

#### 配置项（`src/config.ts`）

```
HOMEBREW_EN_DIR: './input/5e-en/homebrew'   // 英文 homebrew 数据目录
HOMEBREW_ZH_DIR: './input/5e-cn/homebrew'   // 中文 homebrew 数据目录
```

运行日志格式
各类型完成时输出统一格式日志：`[prepareData] {类型} 完成 ({数量})`

- book、feat、itemProperty、itemMastery、itemType、spell、bestiary、item、adventure、race、background、hazard、trap、class、subclass
- deity、vehicle、vehicleUpgrade、variantrule、action、monsterfeature、optionalfeature、condition、disease、language、skill、sense、charoption、bastion、deck、cult、boon、recipe、reward、object、psionic、homecraft

备注

- `src/getGitRepo.ts` 默认增量拉取：官方数据缓存到 `./repo-cache`，homebrew 数据缓存到 `./input/*/homebrew` 的 `.git`，之后 `git fetch` + `reset` 仅拉后续变更；`--lightweight` 参数退回「删除目录 + 全量克隆」旧模式（`git clone` + `sparse-checkout` 仅下载 `data/` 与 `data-bak` 目录）。
- `src/contentGen.ts` 会把表格/列表等结构转为 HTML，并统一收集 `{@tag}` 参数。
- 往数组批量追加**不要**写 `target.push(...items)`：homebrew 全量数据下 `subclassFeature` / `spell` / `monster` 这类数组上万条，展开成实参会超过引擎实参上限并抛 `RangeError: Maximum call stack size exceeded`（`--homebrew` 曾卡在 `classExporter`）。用 `src/arrayUtils.ts` 的 `pushAll(target, items)`。
- `src/preprocess.ts` 未接入脚本流程，如需使用需自行调用。
- 默认配置是相对路径，跨平台可用；如数据位置不同请改 `src/config.ts`。

---

## 附加功能（目录导入 / 首页补全 / 搜索页等）

以下功能是基础解析流程之外补充的，均通过 npm 脚本或生成器自动执行。

### 出版物目录工具链（以不全书为蓝本）

| 命令 | 作用 |
| --- | --- |
| `npm run importBuquanshu` | 读取 `D:\DND5e_chm\不全书.wcp`（UTF-16LE INI）与 `速查\资源简写.htm`，把 7700+ 目录节点映射到 5etools 出版物 id，输出 `config/contents/测试/<id>.json` 初稿、`_report.json`、`_未匹配建议.md`；自动处理「纸质出版物 / 电子出版物」两个合集；子页面正文合计不超过 100 行时把子节点合并进上级（`alonepage=false`）。 |
| `npm run refineContents` | 合并 5etools 独有的目录节点（跳过 `credits`），图鉴类节点按 `output` 索引识别类型；没有实际页面的分组节点转为 `leastname` 占位符。 |
| `npm run fixDraftNames` | 以 `output` 中真实存在的章节/图鉴页面名为准，按 0.6、0.45 两轮阈值修正名称与类型；仍匹配不到的节点转为 `leastname` 占位，避免生成红链。 |
| `npm run checkContents` | 校验草稿中所有非占位节点在 `output` 里是否存在对应章节或图鉴页面，输出 `_校验报告.json`；不存在的会按书汇总。 |

草稿统一写在 `config/contents/测试/`，只作为人工整理和比对用的旧工具链，不再参与扩展目录生成。`generateContents` 现在始终根据当次的 5etools 原始数据重建 `output/contents/book/`，不再读取 `config/contents/<扩展id>.json`；`config/contents` 只保留给额外的自制模组（`dataType: "adventure"`）作手工补充入口。

### 自动目录与图鉴分页

扩展目录由 `src/bookSections.ts` 读取中英文原文，`src/bookCatalog.ts` 按原文结构生成；`generateContents`、`splitBooks` 和 Wiki 页面生成共享同一份 `output/contents` 和 `output/contents/book` 名称数据，不再依赖 `config/contents` 里的旧扩展目录。

图鉴类页面（`type: "statblock"` 的词条）在**同一层超过 30 条**、并且原书在这一层没有用多个并列小节预先区分同一类词条时，会自动增加一级分类页：

- **法术**：按环位分页（戏法、一环……九环）。
- **物品**：按物品类别分页（武器、护甲、药水、戒指、权杖、魔杖、奇物等，含魔法物品变体）。
- **怪物**：先按生物类别分页；有 `tags` 的怪物再按各自的标签分一次，小类放在类别页下；没有标签的留在类别页。可选类别（`type.choose`）会同时归入每个可选类别。
- **其他词条**：有实际主要类别的按主要类别分页（如专长的类别），没有可用类别的按英文名称首字母 A–Z 分页。

例外规则：

- 30 条及以下不拆分；31 条起才拆分。
- 原书已经用 A–Z 字母小节或并列类别小节分过的，不再拆；已经分类过的非怪物词条不会在分类页下继续分类。
- 分类页与词条页共用中英文 ID，原文中的引文、图片和普通章节文字保持原位。

### 出版物首页补全

`npm run page` / `npm run page:partnered` 生成 `output_page/出版物首页/*.wiki` 时，由 `src/bookHomepage.ts` 输出完整模板参数：

- **来自出版物 JSON**：中文名、英文名、图像、常用缩写、规则、作者、出版社、出版日期、类别、翻译来源、常用中文昵称；
- **自动推导**：`规则` 按出版年份加「，2024」；官方书出版社为「威世智」、类别为「威世智第一方出版」，合作第三方则用作者与「第三方出版」；
- **图像信息**：优先取「制作组」章节 JSON 中 gallery 的「封面故事：……」标题；其次取「封面插画师：xxx / 封面画师：xxx」条目；再次取正文里以「封面」开头的描述；
- **封面**：使用 JSON 的 `cover.path`；缺失时按 `D:\5etools-img\covers\<id>.webp` 是否存在推断 `covers-<id>.webp`；
- **网址**：优先 `config/book-extra.json`，否则核心书用固定 D&D Beyond 地址，其余官方书按 `/sources/<id>` 推导；
- **ISBN**：取 `config/book-extra.json`。

`config/book-extra.json` 支持按出版物 id 覆盖任意字段，重跑 `npm run page` 即可生效：

```json
{
  "XXX": {
    "isbn10": "0786965606",
    "isbn13": "9780786965601",
    "url": "https://www.dndbeyond.com/sources/xxx",
    "imageInfo": "封面描述……",
    "image": "covers-XXX.webp",
    "abbr": "XXX",
    "author": "作者",
    "publisher": "出版社",
    "category": "威世智第一方出版"
  }
}
```

配套脚本：

| 命令 | 作用 |
| --- | --- |
| `node scripts/fetch-isbn-openlibrary.mjs` | 通过 Open Library 查询 ISBN，校验 ISBN-10/13 校验位、出版年份，并只保留 Wizards 系前缀，合并写入 `config/book-extra.json`。 |
| `node scripts/fetch-isbn.mjs` | 英文维基百科备用查询（API 容易限流，成功率低）。 |

> 首页模板参数与 wiki 侧 `Module:Book` 的 `book_credit` 对应：`中文名 / 英文名 / 图像 / 图像信息 / 常用缩写 / 规则 / 首席设计师 / 作者 / 出版社 / 制图 / 出版日期 / 类别 / 国际标准书号10 / 国际标准书号13 / 网址 / 翻译来源 / 常用中文昵称`。

### 规则版本标记（Rules2024）

`output/contents` 下每个出版物 JSON 都带 `Rules2024` 布尔字段，图鉴条目（法术/物品/专长/怪物等）也带同名字段且跟随其来源出版物：

- `true`：5.5E（2024 规则）；
- `false`：5E（2014 规则）。

自动判定规则（2024-09-17 为分界）：

- 出版物必须在官方 books/adventures 列表里（homebrew 合并进来的条目不参与）；
- 出版日期 `>= 2024-09-17` 自动标 `true`，早于该日期自动标 `false`。

`config/rules-2024.json` 用于处理「末班车」和例外：

```json
{
  "sources": [],
  "legacySources": ["WttHC"]
}
```

- `sources`：强制标为 5.5E（`true`），用于出版日期早于 2024-09-17、但实际采用 2024 规则的书；
- `legacySources`：强制标为 5E（`false`），用于出版日期晚于 2024-09-17、但仍是旧版 5E 规则的书（例如写在前、赶在 5.5E 发布后出版的《怪奇物语：地狱火俱乐部》）。

当前 `legacySources` 登记了 `WttHC`（Stranger Things: Welcome to the Hellfire Club，5E 旧规则）；之后发现类似情况直接加 id 即可，重跑 `npm run start` 生效。

> 说明：图鉴的 `Rules2024` 不再使用 5etools 的「免费基础规则收录」标记，而是直接取该条目 `source` 对应出版物的 `Rules2024`；旧的 `basicRules2024` 字段不再导出。

### 双版本兼容标记（compatible）

每个出版物 JSON 还带 `compatible` 布尔字段，表示「是否同时兼容 5E 与 5.5E 两套规则」：

- `Rules2024 = true` 的书默认 `compatible = true`（2024 规则向下兼容 5E）；
- 5E 旧规则但声明兼容 2024 规则的书，`Rules2024 = false`、`compatible = true`；
- 其余老书 `compatible = false`。

`config/rules-2024.json` 的 `compatibleSources` 用于登记「5E 版本、但兼容两套规则」的书：

```json
{
  "sources": [],
  "legacySources": ["WttHC"],
  "compatibleSources": ["某本5E但兼容2024的书"]
}
```

`compatibleSources` 里的书会自动 `Rules2024 = false`、`compatible = true`；`legacySources` 里的书同样视为兼容两套。

### 搜索 / 消歧义页

`npm run searchPages`（或 `search:homebrew`）由 `src/generateSearchPages.ts` 为全部中英文名称生成重定向页与消歧义页，输出到 `output_page/搜索/`，并统计名称、重定向、消歧义数量。

### 中文可读性规范化

`src/zhNormalizer.ts` 统一中文标点（，。；：！？）、清理多余空格与异常引号；`getCnRepo` 拉取 5etools 中文数据后会调用，减少生成页面里的标点问题。

### 子种族名字替换词典

`npm run racetable` / `racetable:homebrew` 由 `src/generateRaceTable.ts` 生成或更新 `config/子种族名字替换词典.xlsx`。其中「是否作为单独页面存在」列由 `src/exporters/shared.ts` 的 `isStandalonePageFlag` 解析，接受 `是/否`、`true/false`、`1/0`、`yes/no` 等写法。

### 术语类型（vrtype）与规则类型（ruleType）

术语（variantrule）以及并入术语体系的动作 / 状态 / 危害，文档顶层会带两个分类字段：

| 字段 | 含义 | 取值 |
| --- | --- | --- |
| `vrtype` | 术语类型 | `Action` / `Area of Effect` / `Attitude` / `Condition` / `Hazard` / `Other`（**英文**，wiki 侧翻成中文） |
| `ruleType` | 5etools 原生规则类型（保留） | `C` 核心规则 / `O` 可选规则 / `V` 变体规则 / `VO` 变体可选规则 |

- `vrtype` 用英文值，翻译在 wiki 侧做：`模块:Variantrule` 的 `vrtypeLabels` 把 `Action→动作`、`Area of Effect→效应区域`、`Attitude→态度`、`Condition→状态`、`Hazard→危害`、`Other→其他`；检索器的「术语类型」筛选值是英文、显示文案是中文（`Action-动作,…`）。
- 键名不能叫 `type`：术语文档本身带 5etools 的结构字段 `type`（`entries` / `section`，`output/variantrule` 里约 45 个文档有），会被顶掉；也不要和 `ruleType` 混用。
- 分类来源：
  - `condition` → `Condition`；`action` → `Action`；`hazard` / `trap` → `Hazard`；
  - `variantrule` 按中文名后缀判定：`…[效应区域]` → `Area of Effect`、`…【态度】` → `Attitude`，其余 → `Other`；
  - 疾病（`disease`）不算术语，不写 `vrtype`。
- `npm run start` 输出时会去掉名称里的 `[效应区域]` 标记（全角/半角方括号都认），`【态度】` 后缀保留。
- namelist（`output/namelist/*namelist.json`）每条也带 `vrtype`（术语五类）与 `ruleType`（只有 variantrule 有），wiki 的术语列表与检索器按这两项分组/筛选。

> 实现位置：`src/exporters/vrtype.ts`（分类与后缀清理）；`genericFileExporter.ts` / `baseExporter.ts` 组装文档时调用；`namelistRegistry.ts` 写 namelist 字段。

### 投掷表表头自动包 `{@dice}`

5etools 的表格只要满足「表头首格是纯骰子表达式（`1d4`、`d20`、`2d6+1`，可用 `;` 分隔）」且「第一列每行都是可掷结果（整数、`1-3` 这种区间、或带 `roll` 的单元格）」，页面端就按可投掷的骰子表渲染。wiki 端靠表头里有没有 `{@dice}` 判断，因此 `npm run start` 收尾会对 `output/{book,adventure,contents,recipe}` 做一次后处理，把符合条件的 `colLabels[0]` 包成 `{@dice 原文本}`；已经是 `{@dice}` 的不重复包，可重复执行。

### 配方变体参数 `{=amountN/修饰符}`

5etools 配方食材里的 `{=amount1}`、`{=amount1/v}`、`{=amount1/c}` 等占位符会取同一物件上的 `amountN` 字段，并按 `/` 后面的修饰符转换（与 5etools `Renderer.applyProperties` 一致，顺序 `r,f,c → v,x → l,t,u,a`）：

| 修饰符 | 含义 |
| --- | --- |
| `r` / `f` / `c` | 四舍五入 / 向下取整 / 向上取整 |
| `v` | 分数（`0.5` → `½`） |
| `x` | 数字转英文单词（0–20，超出退化为数字） |
| `l` / `t` / `u` | 小写 / 首字母大写 / 大写 |
| `a` | a / an |

`npm run start` 收尾会在 `output/recipe/**` 与书籍/模组内容里把占位符直接算成文本；缺字段或未知修饰符时保持原样（不造脏数据）。

> 实现位置：`src/entryTransforms.ts` 的 `resolveAmountPlaceholders()` / `transformOutputJson()`，由 `prepareData.ts` 的 `postProcessOutputJson()` 在收尾调用。

### 角色创建选项：optionType 与卡片模板

- 类型列的数据源是**顶层** `optionType`（如 `["SG"]`）。中文数据有、英文数据常缺，所以 charoption 的导出配置里用 `forceCommonKeys: ['optionType']` 把它提到顶层，不要让它落到 `zh` 块里（检索器 `expandFields` 只读顶层）。
- 老数据（顶层没有、只在 `zh.optionType`）靠 wiki 侧兜底：`模块:Charoption.charoption_tr` 会依次读 `optionType` → `zh_optionType` → `en_optionType`；因此检索器的 `expandFields` 里要把 `zh.optionType`（和 `en.optionType`）一起列上，GlobalSearcher 会把 `.` 换成 `_` 传成 `zh_optionType`。
- `npm run page` 生成 `output_page/角色创建选项/…` 时调用 wiki 上真实存在的 `{{其他角色创建选项卡|名称|来源}}`（不是 `{{角色创建选项卡}}`）。
- 没有中文名的条目也会用英文名生成正文页，避免卡片里的链接永远是红链。

### 命令速查

```
npm run importBuquanshu   # 不全书 -> config/contents/测试 初稿
npm run refineContents    # 补录 5etools 独有节点、确定图鉴类型
npm run fixDraftNames     # 按 output 页面名校准名称，未命中转占位
npm run checkContents     # 校验草稿页面是否存在
npm run page:partnered    # 重新生成 JSON + 页面 + 搜索页（含 homebrew）
```
