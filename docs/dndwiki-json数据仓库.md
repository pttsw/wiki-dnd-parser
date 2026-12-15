# dndwiki-json 数据仓库与推送权限

本文说明 `output/` JSON 数据仓库 [pttsw/dndwiki-json](https://github.com/pttsw/dndwiki-json) 的用途、同步方式与推送权限限制。

## 1. 用途

`wiki-dnd-parser` 平时把 5etools 数据输出到本地的 `output/`（Git 忽略）。`dndwiki-json` 仓库用 GitHub 单独保存其中的 `.json` 数据，方便灰机 wiki、检索器或其他工具直接引用。

- 只收录 `.json`，`*.xlsx`、日志等非 JSON 文件不入库。
- 目录结构与本地 `output/` 完全一致，文件直接放在仓库根目录：
  - `collection/`、`namelist/`、`contents/`、`generated/`、`tables/` 等汇总/目录数据
  - `spell/`、`item/`、`bestiary/`、`class/`、`race/`、`adventure/`、`book/` 等按来源分目录的正文数据
  - 根目录的 `idMgr.json`、`tags.json`、`json-page.json`、`_json-page-wiki.json` 等映射/统计文件
- 仓库附带 `*.json text eol=lf` 的 `.gitattributes`，避免 Windows 换行符改写。

首次入库规模（2026-12-15）：**149,114 个 JSON，约 951.6 MB**。

## 2. 推送权限：仅组织所有者可直接推送

仓库属于 **pttsw 组织**（影魔网图书馆），权限按「默认只读 + 组织所有者可写」配置：

| 项目 | 当前配置 |
| --- | --- |
| 组织默认仓库权限 | `read` |
| 可写账号 | 仅组织所有者（admin）：`cherrybird7`、`JamCOCA`、`kagangtuya-star`、`tjliqy` |
| 仓库协作者 / 团队 | 无普通 write 授权（协作者列表中只有上述 4 位所有者） |
| 部署密钥 / Actions | 无 deploy key；Actions 默认 token 为 `read`，且无 workflow |
| `main` 分支保护 | Require PR（需 1 个批准） |
| 管理员（组织所有者） | 可直接 push（`enforce_admins=false`，管理员不受 PR 限制） |
| Force push / 删除分支 | 禁止 |

效果：

- 只有组织所有者能直接 `git push` 更新数据，包括首次写入或后续增量更新；
- 非所有者没有 write 权限；即使以后被授予 write，也必须开 PR 且需要批准，不能直接推；
- 外部用户只能 fork 后提 PR，修改不到原仓库。

> 注意：GitHub 无法在仓库设置里区分“某一位所有者”和“其他所有者”。4 位组织所有者都能推送；如果只想保留一个账号，需要在组织设置中把其他账号移出 Owner 或降为 Member。组织所有者始终可以在 GitHub 后台修改/关闭分支保护。

## 3. 后续如何同步 `output` 到数据仓库

数据仓库本地 clone 在 `C:\Users\rukee\Documents\ai用\ai\dndwiki-json`（示例，可换成任意目录）：

```powershell
# 1. 生成最新数据
npm run start          # 或 npm run start:partnered / npm run start:homebrew

# 2. 只复制 output 下的 JSON，保留目录结构（不含 xlsx、日志等）
robocopy "C:\Users\rukee\Documents\ai用\ai\wiki-dnd-parser\output" `
         "C:\Users\rukee\Documents\ai用\ai\dndwiki-json" `
         "*.json" /E /NFL /NDL /NJH /NJS /MT:16

# 3. 提交并推送（需使用组织所有者账号的凭据）
cd "C:\Users\rukee\Documents\ai用\ai\dndwiki-json"
git add -A
git commit -m "Update JSON data"
git push origin main
```

同步前建议先在数据仓库执行 `git pull`，避免覆盖他人（组织所有者）刚推送的提交。

### 首次推送的注意事项

首次全量约 700 MB 的 pack 一次性推送时，GitHub 连接可能被重置（`RPC failed` / `Connection was reset`）。首次初始化的做法是按类型分批提交推送（每批一个目录或一组小目录），各批全部推送成功即可。之后的增量更新通常只有少量变更文件，可以正常一次性 `git push`。

## 4. 验证权限配置

使用组织所有者账号的 GitHub API 可核对：

```powershell
# 仓库权限与组织默认权限
gh api /orgs/pttsw --jq '.default_repository_permission'
gh api /repos/pttsw/dndwiki-json --jq '.permissions'

# 有权访问仓库的协作者
gh api "/repos/pttsw/dndwiki-json/collaborators?affiliation=all" --jq '.[] | {login, role_name}'

# main 分支保护
gh api /repos/pttsw/dndwiki-json/branches/main/protection `
  --jq '{enforce_admins: .enforce_admins.enabled, reviews: .required_pull_request_reviews.required_approving_review_count, force_push: .allow_force_pushes.enabled, deletions: .allow_deletions.enabled}'

# 组织所有者列表
gh api "/orgs/pttsw/members?role=admin" --jq '.[].login'
```

没有 `gh` 时可用带 `Authorization` 请求头的 `https://api.github.com/...` 等价调用。
