#!/bin/bash
# 每半小时同步 /disk2/wiki 下所有 git 仓库（cron 用）
# 对 5etools-img / homebrew-img 额外生成 img-replace.json
#
# 相比旧版修复的问题：
#   1. 仓库只要有任何本地改动（例如 package-lock.json / yarn.lock / img-replace.json）就永远被跳过
#      → 现在更新前自动 stash，更新后再 pop；冲突时保留 stash 并在日志里说明
#   2. cron 下 HTTPS 需要凭据时会卡住等输入 → GIT_TERMINAL_PROMPT=0，直接失败并记录原因
#   3. 大图片仓库（5etools-img / homebrew-img）checkout 会触发 LFS 下载 → GIT_LFS_SKIP_SMUDGE=1
#   4. 没设置上游分支就跳过 → 回退到 origin/<branch>
#   5. replace.json 里旧目录树用 ORIG_HEAD（可能过期）→ 改为显式使用更新前的 commit
#   6. 多个 cron 实例可能并发跑 → flock 互斥

set -uo pipefail

BASE_DIR="${BASE_DIR:-/disk2/wiki}"
LOG_FILE="${LOG_FILE:-/var/log/wiki-repo-sync.log}"
LOCK_FILE="${LOCK_FILE:-/var/lock/wiki-repo-sync.lock}"

export GIT_TERMINAL_PROMPT=0     # 禁止交互式输入账号密码（cron 环境下会挂住）
export GIT_LFS_SKIP_SMUDGE=1     # 只更新文件列表，不下载 LFS 大文件
export LC_ALL=C.UTF-8
# cron 的 PATH 往往很短，补全常用路径，避免找不到 git/python3
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
export HOME="${HOME:-/root}"

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG_FILE"; }

# 防止上一次还没跑完又启动一次
if command -v flock >/dev/null 2>&1 && exec 9>"$LOCK_FILE" 2>/dev/null; then
    if ! flock -n 9; then
        log "上一次同步仍在进行，本次跳过"
        exit 0
    fi
fi

# 生成 replace json：参数1=repo路径 参数2=旧HEAD 参数3=新HEAD 参数4=输出json
gen_replace_json() {
    local repo="$1" old="$2" new="$3" out="$4"
    local name
    name=$(basename "$repo")

    if [ "$old" = "$new" ] || [ -z "$old" ] || [ -z "$new" ]; then
        printf '{\n  "repo": "%s",\n  "folders": [],\n  "files": []\n}\n' "$name" >"$out"
        return
    fi

    local diff_file
    diff_file=$(mktemp)
    if ! git -C "$repo" diff --name-status "$old" "$new" >"$diff_file" 2>>"$LOG_FILE"; then
        log "[$name] git diff $old..$new 失败，replace.json 未更新"
        rm -f "$diff_file"
        return
    fi

    if ! command -v python3 >/dev/null 2>&1; then
        log "[$name] 缺少 python3，跳过 replace.json 生成"
        rm -f "$diff_file"
        return
    fi

    # 注意：旧的实现在 python 里用 ORIG_HEAD 取旧目录树，ORIG_HEAD 可能被其它 git 操作改掉，
    # 这里把更新前的 commit（$old）显式传进去。
    if python3 - "$repo" "$old" "$diff_file" "$out" "$name" <<'PY'
import json
import os
import subprocess
import sys
from collections import defaultdict

repo, old_commit, diff_path, out_path, name = sys.argv[1:6]

changes = []
with open(diff_path, encoding='utf-8', errors='replace') as f:
    for line in f:
        line = line.rstrip('\n')
        if not line:
            continue
        parts = line.split('\t')
        if len(parts) < 2:
            continue
        status = parts[0]
        # R100/C100 格式为 状态\t旧路径\t新路径，取新路径
        path = parts[-1]
        changes.append((status[0], path))

# 更新前 commit 中存在的所有目录
old_dirs = set()
ls = subprocess.check_output(
    ['git', '-C', repo, 'ls-tree', '-r', '--name-only', old_commit],
    stderr=subprocess.DEVNULL,
).decode('utf-8', 'replace')
for p in ls.splitlines():
    d = os.path.dirname(p)
    while d:
        old_dirs.add(d)
        d = os.path.dirname(d)

by_dir = defaultdict(list)
for status, path in changes:
    by_dir[os.path.dirname(path)].append((status, path))

folders = []
files = []
for d, items in by_dir.items():
    if d and d not in old_dirs and all(s == 'A' for s, _ in items):
        folders.append(d)          # 旧版本里不存在的目录，且全是新增 → 整文件夹
    else:
        files.extend(p for _, p in items)

folders_set = set(folders)
files = [p for p in files if not any(p == d or p.startswith(d + '/') for d in folders_set)]

with open(out_path, 'w', encoding='utf-8') as f:
    json.dump({"repo": name, "folders": sorted(folders), "files": sorted(files)}, f,
              ensure_ascii=False, indent=2)
    f.write('\n')
PY
    then
        log "[$name] 已生成 $(basename "$out")"
    else
        log "[$name] 生成 $(basename "$out") 失败（python 返回非 0）"
    fi
    rm -f "$diff_file"
}

log "===== 开始同步 ====="

# 只取 .git 所在目录（-printf '%h' 直接得到仓库路径）
REPOS=()
mapfile -t REPOS < <(find "$BASE_DIR" -maxdepth 2 -type d -name .git -printf '%h\n' 2>/dev/null | sort -u)

if [ "${#REPOS[@]}" -eq 0 ]; then
    log "在 $BASE_DIR 下没有找到任何 git 仓库（检查路径层级或权限）"
fi

for repo in "${REPOS[@]}"; do
    name=$(basename "$repo")

    if ! git -C "$repo" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        log "[$name] 不是有效的 git 工作区，跳过"
        continue
    fi

    # 让 img-replace.json 不参与「是否有本地改动」的判断
    case "$name" in
        5etools-img|homebrew-img)
            exclude_file="$repo/.git/info/exclude"
            mkdir -p "$(dirname "$exclude_file")"
            grep -qxF 'img-replace.json' "$exclude_file" 2>/dev/null || echo 'img-replace.json' >>"$exclude_file"
            ;;
    esac

    # 记录本地是否有改动（不再直接跳过）
    dirty=0
    if ! git -C "$repo" diff --quiet --ignore-submodules HEAD -- 2>/dev/null; then
        dirty=1
    fi
    if [ -n "$(git -C "$repo" ls-files --others --exclude-standard | head -n 1)" ]; then
        dirty=1
    fi

    if ! git -C "$repo" fetch --all --prune >>"$LOG_FILE" 2>&1; then
        log "[$name] fetch 失败（网络/凭据问题，详见上方 git 输出）"
        continue
    fi

    branch=$(git -C "$repo" rev-parse --abbrev-ref HEAD 2>/dev/null)
    if [ -z "$branch" ] || [ "$branch" = "HEAD" ]; then
        log "[$name] 处于游离 HEAD 状态，跳过"
        continue
    fi

    upstream=$(git -C "$repo" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)
    if [ -z "$upstream" ]; then
        if git -C "$repo" rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null; then
            upstream="origin/$branch"
            log "[$name] 分支 $branch 未设置上游，回退使用 $upstream"
        else
            log "[$name] 分支 $branch 未设置上游且不存在 origin/$branch，跳过"
            continue
        fi
    fi

    old_head=$(git -C "$repo" rev-parse HEAD)
    remote_rev=$(git -C "$repo" rev-parse --verify --quiet "$upstream" 2>/dev/null || true)
    if [ -z "$remote_rev" ]; then
        log "[$name] 找不到上游引用 $upstream，跳过"
        continue
    fi

    if [ "$old_head" = "$remote_rev" ]; then
        log "[$name] 已是最新 ($branch)"
        continue
    fi

    # 有本地改动时先 stash，更新后再恢复（旧版在这里直接跳过，导致永远拉不下来）
    stashed=0
    stash_msg="auto-sync-$(date '+%Y%m%d-%H%M%S')"
    if [ "$dirty" = "1" ]; then
        before_stash=$(git -C "$repo" rev-parse -q --verify refs/stash 2>/dev/null || echo none)
        if git -C "$repo" stash push -u -m "$stash_msg" >>"$LOG_FILE" 2>&1; then
            after_stash=$(git -C "$repo" rev-parse -q --verify refs/stash 2>/dev/null || echo none)
            if [ "$before_stash" != "$after_stash" ]; then
                stashed=1
                log "[$name] 检测到本地改动，已 stash（$stash_msg）"
            else
                log "[$name] 没有可暂存的改动，继续更新"
            fi
        else
            log "[$name] 本地改动 stash 失败，跳过本次更新"
            continue
        fi
    fi

    updated=0
    if git -C "$repo" merge --ff-only "$upstream" >>"$LOG_FILE" 2>&1; then
        updated=1
        log "[$name] 已快进更新到 $upstream"
    elif git -C "$repo" merge --no-edit "$upstream" >>"$LOG_FILE" 2>&1; then
        # 本地有分叉时用普通合并（不改写本地历史）
        updated=1
        log "[$name] 快进失败，已合并 $upstream"
    else
        git -C "$repo" merge --abort >>"$LOG_FILE" 2>&1 || true
        log "[$name] 更新失败（分支分叉或冲突），已回滚，需手动处理"
    fi

    if [ "$stashed" = "1" ]; then
        if git -C "$repo" stash pop >>"$LOG_FILE" 2>&1; then
            log "[$name] 已恢复本地改动"
        else
            # 冲突时不能把带冲突标记的工作区留给下一次同步：
            # 回退到干净的 HEAD，改动仍完整保存在 stash 里，由人工决定如何处理。
            git -C "$repo" reset --hard HEAD >>"$LOG_FILE" 2>&1 || true
            git -C "$repo" clean -fd >>"$LOG_FILE" 2>&1 || true
            log "[$name] 本地改动与上游冲突：已回退为干净状态，改动保存在 stash（$stash_msg），请手动 git stash pop 处理"
        fi
    fi

    [ "$updated" = "1" ] || continue

    new_head=$(git -C "$repo" rev-parse HEAD)

    case "$name" in
        5etools-img|homebrew-img)
            gen_replace_json "$repo" "$old_head" "$new_head" "$repo/img-replace.json"
            ;;
    esac
done

log "===== 同步结束 ====="
