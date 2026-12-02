import './bootstrap.js';
import fs from 'fs/promises';
import { execSync } from 'child_process';
import path from 'path';
import config from './config.js';
import { resolveCopiesInBothDirectories, resolveCopiesInHomebrewDirectories } from './copyResolver.js';
import { normalizeChineseDirectory } from './zhNormalizer.js';

interface ChangedArray {
    name: string;
    type: 'added' | 'modified' | 'removed';
    count?: number;
    changedUids?: string[];
    addedUids?: string[];
    removedUids?: string[];
}

interface ChangedFile {
    filePath: string;
    locale: 'zh' | 'en';
    status: 'added' | 'modified' | 'deleted';
    changedArrays: ChangedArray[];
}

interface CommitInfo {
    hash: string;
    message: string;
    author: string;
    date: string;
}

const getItemUid = (item: any, arrayName: string): string | null => {
    if (!item || typeof item !== 'object') return null;
    
    if (item.id !== undefined) {
        return String(item.id);
    }
    
    const nameField = item.ENG_name || item.name;
    const sourceField = item.source;
    if (nameField && sourceField) {
        return `${String(nameField).trim()}|${String(sourceField)}`;
    }
    
    if (nameField && item.page !== undefined) {
        return `${String(nameField).trim()}|${item.page}`;
    }
    
    if (item.name && item.abbreviation) {
        return `${String(item.name).trim()}|${String(item.abbreviation)}`;
    }
    
    return null;
};

/**
 * 细化对比书籍/冒险的 data 章节数组，将变更定位到具体章节。
 * 章节 UID 格式为 `${章节id}|${顶层id}`（如 "000|AitFR-ISF"）。
 * 若无 id 的条目发生变化，无法定位到具体章节，回退为该顶层元素标记。
 */
const compareBookDataSections = (
    oldItem: any,
    newItem: any,
    topId: string
): { added: string[]; removed: string[]; modified: string[] } => {
    const oldData = Array.isArray(oldItem?.data) ? oldItem.data : [];
    const newData = Array.isArray(newItem?.data) ? newItem.data : [];

    const getSectionUid = (section: any): string | null => {
        if (section && typeof section === 'object' && section.id !== undefined) {
            return String(section.id);
        }
        return null;
    };

    const oldMap = new Map<string, any>();
    const newMap = new Map<string, any>();
    const oldNoUid: any[] = [];
    const newNoUid: any[] = [];

    for (const section of oldData) {
        const sectionUid = getSectionUid(section);
        if (sectionUid !== null) {
            oldMap.set(sectionUid, section);
        } else {
            oldNoUid.push(section);
        }
    }
    for (const section of newData) {
        const sectionUid = getSectionUid(section);
        if (sectionUid !== null) {
            newMap.set(sectionUid, section);
        } else {
            newNoUid.push(section);
        }
    }

    const added: string[] = [];
    const removed: string[] = [];
    const modified: string[] = [];

    for (const [sectionUid, newSection] of newMap) {
        if (!oldMap.has(sectionUid)) {
            added.push(`${sectionUid}|${topId}`);
        } else if (JSON.stringify(oldMap.get(sectionUid)) !== JSON.stringify(newSection)) {
            modified.push(`${sectionUid}|${topId}`);
        }
    }
    for (const sectionUid of oldMap.keys()) {
        if (!newMap.has(sectionUid)) {
            removed.push(`${sectionUid}|${topId}`);
        }
    }

    // 无 id 条目变化时无法定位具体章节，回退为该顶层元素整体标记
    if (JSON.stringify(oldNoUid) !== JSON.stringify(newNoUid)) {
        modified.push(topId);
    }

    return { added, removed, modified };
};

const analyzeJsonDiff = (oldContent: string, newContent: string): ChangedArray[] => {
    const changedArrays: ChangedArray[] = [];
    try {
        const oldJson = JSON.parse(oldContent);
        const newJson = JSON.parse(newContent);
        
        const compareArrays = (oldArr: any[], newArr: any[], arrayName: string): ChangedArray | null => {
            const oldUidMap = new Map<string, any>();
            const newUidMap = new Map<string, any>();
            const oldNoUid: any[] = [];
            const newNoUid: any[] = [];
            
            for (const item of oldArr) {
                const uid = getItemUid(item, arrayName);
                if (uid !== null) {
                    oldUidMap.set(uid, item);
                } else {
                    oldNoUid.push(item);
                }
            }
            
            for (const item of newArr) {
                const uid = getItemUid(item, arrayName);
                if (uid !== null) {
                    newUidMap.set(uid, item);
                } else {
                    newNoUid.push(item);
                }
            }
            
            const addedUids: string[] = [];
            const removedUids: string[] = [];
            const modifiedUids: string[] = [];
            
            // adventureData / bookData 需要细化到 data 数组下的具体章节
            const isBookLikeArray = arrayName === 'adventureData' || arrayName === 'bookData';
            
            for (const [uid, newItem] of newUidMap) {
                if (!oldUidMap.has(uid)) {
                    addedUids.push(uid);
                } else {
                    const oldItem = oldUidMap.get(uid);
                    if (JSON.stringify(oldItem) !== JSON.stringify(newItem)) {
                        if (isBookLikeArray) {
                            const sectionResult = compareBookDataSections(oldItem, newItem, uid);
                            addedUids.push(...sectionResult.added);
                            removedUids.push(...sectionResult.removed);
                            modifiedUids.push(...sectionResult.modified);
                            // 顶层元素非 data 字段（如 source、name）变化而章节未变时，回退为顶层 id
                            if (sectionResult.added.length === 0 && sectionResult.removed.length === 0 && sectionResult.modified.length === 0) {
                                modifiedUids.push(uid);
                            }
                        } else {
                            modifiedUids.push(uid);
                        }
                    }
                }
            }
            
            for (const [uid] of oldUidMap) {
                if (!newUidMap.has(uid)) {
                    removedUids.push(uid);
                }
            }
            
            const noUidChanged = JSON.stringify(oldNoUid) !== JSON.stringify(newNoUid);
            
            if (addedUids.length === 0 && removedUids.length === 0 && modifiedUids.length === 0 && !noUidChanged) {
                return null;
            }
            
            let type: 'added' | 'modified' | 'removed' = 'modified';
            const countDiff = newArr.length - oldArr.length;
            if (countDiff > 0 && modifiedUids.length === 0 && removedUids.length === 0) {
                type = 'added';
            } else if (countDiff < 0 && modifiedUids.length === 0 && addedUids.length === 0) {
                type = 'removed';
            }
            
            const result: ChangedArray = {
                name: arrayName,
                type,
                count: newArr.length
            };
            
            if (addedUids.length > 0) {
                result.addedUids = addedUids;
            }
            if (removedUids.length > 0) {
                result.removedUids = removedUids;
            }
            if (modifiedUids.length > 0) {
                result.changedUids = modifiedUids;
            }
            
            return result;
        };
        
        const compareObjects = (obj1: any, obj2: any, prefix: string = '') => {
            const keys1 = new Set(Object.keys(obj1));
            const keys2 = new Set(Object.keys(obj2));
            
            for (const key of keys2) {
                const fullKey = prefix ? `${prefix}.${key}` : key;
                const val1 = obj1[key];
                const val2 = obj2[key];
                
                if (Array.isArray(val2)) {
                    if (Array.isArray(val1)) {
                        const diffResult = compareArrays(val1, val2, fullKey);
                        if (diffResult) {
                            changedArrays.push(diffResult);
                        }
                    } else {
                        const uids: string[] = [];
                        for (const item of val2) {
                            const uid = getItemUid(item, fullKey);
                            if (uid !== null) uids.push(uid);
                        }
                        changedArrays.push({
                            name: fullKey,
                            type: 'added',
                            count: val2.length,
                            addedUids: uids.length > 0 ? uids : undefined
                        });
                    }
                } else if (typeof val2 === 'object' && val2 !== null && !Array.isArray(val2) && key !== '_meta') {
                    compareObjects(val1 || {}, val2, fullKey);
                }
            }
            
            for (const key of keys1) {
                const fullKey = prefix ? `${prefix}.${key}` : key;
                if (!keys2.has(key)) {
                    const val1 = obj1[key];
                    if (Array.isArray(val1)) {
                        const uids: string[] = [];
                        for (const item of val1) {
                            const uid = getItemUid(item, fullKey);
                            if (uid !== null) uids.push(uid);
                        }
                        changedArrays.push({
                            name: fullKey,
                            type: 'removed',
                            count: 0,
                            removedUids: uids.length > 0 ? uids : undefined
                        });
                    }
                }
            }
        };
        
        compareObjects(oldJson, newJson);
    } catch {
        changedArrays.push({
            name: 'content',
            type: 'modified'
        });
    }
    
    return changedArrays;
};

const getCommitInfo = (commitHash: string, repoDir: string): CommitInfo => {
    try {
        // -s / --no-patch: 只输出 commit 元信息，不输出 patch（blobless clone 下 patch 会触发网络拉取所有 blob）
        const result = execSync(`git show -s ${commitHash} --format='%H||%s||%an||%ad' --date=iso-strict`, {
            cwd: repoDir,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        
        const [hash, message, author, date] = result.split('||');
        return {
            hash: hash.trim(),
            message: message.trim(),
            author: author.trim(),
            date: date.trim()
        };
    } catch {
        return {
            hash: commitHash,
            message: 'Unknown',
            author: 'Unknown',
            date: 'Unknown'
        };
    }
};

const getCommonParentDir = (path1: string, path2: string): string => {
    const dir1 = path.dirname(path1);
    const dir2 = path.dirname(path2);
    const parts1 = dir1.split(/[\\/]/);
    const parts2 = dir2.split(/[\\/]/);
    const commonParts: string[] = [];
    const minLength = Math.min(parts1.length, parts2.length);
    for (let i = 0; i < minLength; i++) {
        if (parts1[i] === parts2[i]) {
            commonParts.push(parts1[i]);
        } else {
            break;
        }
    }
    return commonParts.length > 0 ? commonParts.join('/') : dir1;
};

const isCommitAvailable = (repoDir: string, commitHash: string): boolean => {
    try {
        execSync(`git cat-file -e ${commitHash}^{commit}`, {
            cwd: repoDir,
            stdio: ['ignore', 'ignore', 'ignore']
        });
        return true;
    } catch {
        return false;
    }
};

const generateReplaceLogs = async (repoDir: string, zhDir: string, enDir: string) => {
    const commonParentDir = getCommonParentDir(zhDir, enDir);
    const outputPath = path.join(commonParentDir, 'replace-logs.json');

    const replaceLogs: {
        commit: CommitInfo;
        previousCommit: CommitInfo;
        changedFiles: ChangedFile[];
        generatedAt: string;
    } = {
        commit: { hash: '', message: '', author: '', date: '' },
        previousCommit: { hash: '', message: '', author: '', date: '' },
        changedFiles: [],
        generatedAt: new Date().toISOString()
    };

    // 读取上一次的 replace-logs，用于确定本次 diff 的基准提交（即上次已处理的提交）
    let previousHash = '';
    try {
        const prevContent = await fs.readFile(outputPath, 'utf-8');
        const prevParsed = JSON.parse(prevContent) as { commit?: { hash?: string } };
        previousHash = prevParsed?.commit?.hash || '';
    } catch {
        previousHash = '';
    }

    try {
        const latestCommit = execSync('git rev-parse HEAD', {
            cwd: repoDir,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim();

        // 优先用上一次记录的 commit 作为基准，从而覆盖「上次拉取到本次之间的所有提交」；
        // 若该 commit 不在本地（浅克隆历史被截断）或不再是祖先（上游强推），则退回 HEAD~1
        let baseCommit = '';
        if (previousHash && isCommitAvailable(repoDir, previousHash)) {
            try {
                execSync(`git merge-base --is-ancestor ${previousHash} ${latestCommit}`, {
                    cwd: repoDir,
                    stdio: ['ignore', 'ignore', 'ignore']
                });
                baseCommit = previousHash;
            } catch {
                baseCommit = '';
            }
        }
        if (!baseCommit) {
            try {
                baseCommit = execSync('git rev-parse HEAD~1', {
                    cwd: repoDir,
                    encoding: 'utf-8',
                    stdio: ['ignore', 'pipe', 'ignore']
                }).trim();
            } catch {
                baseCommit = '';
            }
        }

        replaceLogs.commit = getCommitInfo(latestCommit, repoDir);
        replaceLogs.previousCommit = getCommitInfo(baseCommit, repoDir);

        if (baseCommit) {
            const diffOutput = execSync(`git diff ${baseCommit} ${latestCommit} --name-status`, {
                cwd: repoDir,
                encoding: 'utf-8',
                stdio: ['ignore', 'pipe', 'ignore']
            });

            const lines = diffOutput.trim().split('\n');

            for (const line of lines) {
                const [status, filePath] = line.split('\t');
                if (!filePath) continue;

                const jsonMatch = filePath.match(/(data|data-bak)\/(.+\.json)/);
                if (!jsonMatch) continue;

                const locale = jsonMatch[1] === 'data' ? 'zh' : 'en';

                let changedArrays: ChangedArray[] = [];

                if (status !== 'D') {
                    try {
                        const newContent = await fs.readFile(path.join(repoDir, filePath), 'utf-8');
                        let oldContent = '';
                        if (status !== 'A') {
                            try {
                                oldContent = execSync(`git show ${baseCommit}:${filePath}`, {
                                    cwd: repoDir,
                                    encoding: 'utf-8',
                                    stdio: ['ignore', 'pipe', 'ignore']
                                }).trim();
                            } catch {
                                oldContent = '';
                            }
                        }
                        const changedArraysResult = analyzeJsonDiff(oldContent, newContent);
                        changedArrays = changedArraysResult;
                    } catch {
                        changedArrays = [{ name: 'content', type: 'modified' }];
                    }
                }

                let fileStatus: 'added' | 'modified' | 'deleted' = 'modified';
                if (status === 'A') fileStatus = 'added';
                if (status === 'D') fileStatus = 'deleted';

                replaceLogs.changedFiles.push({
                    filePath: jsonMatch[2],
                    locale,
                    status: fileStatus,
                    changedArrays
                });
            }
        }
    } catch (error) {
        console.warn(`[${getTimestamp()}] 生成 replace-logs.json 失败:`, error);
    }

    await fs.mkdir(commonParentDir, { recursive: true });
    await fs.writeFile(outputPath, JSON.stringify(replaceLogs, null, 2), 'utf-8');
    console.log(`[${getTimestamp()}] 已生成 replace-logs.json: ${outputPath}`);
};

const getTimestamp = () => {
    const now = new Date();
    return now.toTimeString().split(' ')[0]; // HH:MM:SS
};

type ProxyConfig = {
    http?: string;
    https?: string;
    all?: string;
};

const parseProxyServerValue = (value: string): ProxyConfig => {
    const trimmed = value.trim();
    if (!trimmed) return {};
    if (!trimmed.includes('=')) {
        return { http: trimmed, https: trimmed };
    }
    const result: ProxyConfig = {};
    for (const part of trimmed.split(';')) {
        const [rawKey, rawValue] = part.split('=');
        const key = rawKey?.trim().toLowerCase();
        const proxyValue = rawValue?.trim();
        if (!key || !proxyValue) continue;
        if (key === 'http') result.http = proxyValue;
        else if (key === 'https') result.https = proxyValue;
        else if (key.startsWith('socks')) result.all = proxyValue;
    }
    return result;
};

const readGitProxy = (key: string): string | undefined => {
    try {
        const value = execSync(`git config --global --get ${key}`, {
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf-8',
        })
            .toString()
            .trim();
        return value || undefined;
    } catch {
        return undefined;
    }
};

const readWinInetProxy = (): ProxyConfig | undefined => {
    if (process.platform !== 'win32') return undefined;
    try {
        const output = execSync(
            'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyEnable /v ProxyServer /v AutoConfigURL',
            {
                stdio: ['ignore', 'pipe', 'ignore'],
                encoding: 'utf-8',
            }
        ).toString();
        const enableMatch = output.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/);
        const enabled = enableMatch ? parseInt(enableMatch[1], 16) !== 0 : false;
        if (!enabled) return undefined;
        const serverMatch = output.match(/ProxyServer\s+REG_SZ\s+(.+)/);
        if (!serverMatch) return undefined;
        return parseProxyServerValue(serverMatch[1]);
    } catch {
        return undefined;
    }
};

const readWinHttpProxy = (): ProxyConfig | undefined => {
    if (process.platform !== 'win32') return undefined;
    try {
        const output = execSync('netsh winhttp show proxy', {
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf-8',
        }).toString();
        if (/Direct access/i.test(output)) return undefined;
        const serverMatch = output.match(/Proxy Server\(s\)\s*:\s*(.+)/i);
        if (!serverMatch) return undefined;
        return parseProxyServerValue(serverMatch[1]);
    } catch {
        return undefined;
    }
};

const mergeProxy = (base: ProxyConfig, fallback: ProxyConfig): ProxyConfig => ({
    http: base.http ?? fallback.http,
    https: base.https ?? fallback.https,
    all: base.all ?? fallback.all,
});

const buildProxyEnv = () => {
    const env = { ...process.env };
    const envProxy: ProxyConfig = {
        http: env.HTTP_PROXY || env.http_proxy,
        https: env.HTTPS_PROXY || env.https_proxy,
        all: env.ALL_PROXY || env.all_proxy,
    };
    const gitProxy: ProxyConfig = {
        http: readGitProxy('http.proxy'),
        https: readGitProxy('https.proxy'),
    };
    const winInetProxy = readWinInetProxy();
    const winHttpProxy = readWinHttpProxy();
    const winProxy = mergeProxy(winInetProxy ?? {}, winHttpProxy ?? {});
    const merged = mergeProxy(envProxy, mergeProxy(gitProxy, winProxy));

    const sources: string[] = [];
    if (envProxy.http || envProxy.https || envProxy.all) sources.push('env');
    if (gitProxy.http || gitProxy.https) sources.push('git');
    if (winInetProxy?.http || winInetProxy?.https || winInetProxy?.all) sources.push('wininet');
    if (winHttpProxy?.http || winHttpProxy?.https || winHttpProxy?.all) sources.push('winhttp');

    if (merged.http) {
        env.HTTP_PROXY = merged.http;
        env.http_proxy = merged.http;
    }
    if (merged.https) {
        env.HTTPS_PROXY = merged.https;
        env.https_proxy = merged.https;
    }
    if (merged.all) {
        env.ALL_PROXY = merged.all;
        env.all_proxy = merged.all;
    }

    return { env, sources };
};

/**
 * 将特定repo的data/data-bak/js目录克隆到目标路径。
 * @param repoUrl 仓库地址，例如 https://github.com/tjliqy/5etools-mirror-2.github.io.git
 * @param targetPaths 目标路径，例如 { zh: '<DATA_ZH_DIR父目录>', en: '<DATA_EN_DIR父目录>' }
 * @param branch 分支名（可选），默认使用仓库默认分支
 * @returns
 */
const getRepoData = async (
    repoUrl: string,
    targetPaths: { zh: string; en: string },
    branch?: string,
    mode: 'clone' | 'pull' = 'clone'
) => {
    const isIncremental = mode === 'pull';
    const branchText = branch ? ` (分支: ${branch})` : '';
    const proxy = buildProxyEnv();
    if (proxy.sources.length > 0) {
        console.log(
            `[${getTimestamp()}] 检测到代理来源(${proxy.sources.join(
                '+'
            )})，优先级 env > git > windows`
        );
    }
    const execOptions = { stdio: 'inherit' as const, env: proxy.env };
    console.log(
        `[${getTimestamp()}] 正在${isIncremental ? '增量拉取' : '克隆'}仓库: ${repoUrl}${branchText}`
    );
    const tempDir = isIncremental ? './repo-cache' : './temp-git-clone';

    // 安全删除目录，带重试
    const safeRmdir = async (dir: string, retries = 3) => {
        for (let i = 0; i < retries; i++) {
            try {
                await fs.rm(dir, { recursive: true, force: true });
                return true;
            } catch (err: any) {
                if (err.code === 'EBUSY' && i < retries - 1) {
                    // console.log(`[${getTimestamp()}] 目录繁忙，等待重试...`);
                    await new Promise(r => setTimeout(r, 1000));
                } else {
                    throw err;
                }
            }
        }
        return false;
    };

    try {
        if (isIncremental) {
            const gitDir = path.join(tempDir, '.git');
            const isRepo = await fs.access(gitDir).then(() => true).catch(() => false);
            let networkUnavailable = false;

            if (!isRepo) {
                // 首次运行：克隆仓库到持久化缓存目录（depth 50 保留历史，便于后续增量 diff）
                console.log(`[${getTimestamp()}] 首次运行，克隆仓库到缓存目录...`);
                const cloneArgs = [
                    'clone',
                    '--depth',
                    '50',
                    ...(branch ? ['--branch', branch] : []),
                    repoUrl,
                    tempDir,
                ];
                console.log(`[${getTimestamp()}] 执行: git ${cloneArgs.join(' ')}`);
                execSync(`git ${cloneArgs.join(' ')}`, execOptions);
            } else {
                // 增量拉取：fetch + reset，仅下载后续变更
                console.log(`[${getTimestamp()}] 缓存仓库已存在，增量拉取最新提交...`);
                try {
                    let remoteBranch = branch;
                    if (!remoteBranch) {
                        try {
                            const originHead = execSync('git rev-parse --abbrev-ref origin/HEAD', {
                                cwd: tempDir,
                                encoding: 'utf-8',
                                stdio: ['ignore', 'pipe', 'ignore']
                            }).trim();
                            if (originHead.startsWith('origin/')) {
                                remoteBranch = originHead.slice('origin/'.length);
                            }
                        } catch {
                            remoteBranch = '';
                        }
                    }
                    if (!remoteBranch) remoteBranch = 'HEAD';
                    // 不带 refspec 的 fetch 会更新 refs/remotes/origin/*，供后续 reset 使用；
                    // 保留一段历史（depth 50）以便与上次记录的 commit 做 diff，而非只比对最近一次提交
                    // 这里把 stderr 捕获下来，用于判断失败原因是「网络不可达」还是「历史错乱」
                    execSync(`git fetch --depth 50 --force origin`, {
                        ...execOptions,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        cwd: tempDir
                    });
                    execSync(`git reset --hard origin/${remoteBranch}`, {
                        ...execOptions,
                        cwd: tempDir
                    });
                } catch (pullErr) {
                    const stderrText = String((pullErr as { stderr?: unknown })?.stderr ?? '');
                    const messageText = String((pullErr as Error)?.message ?? '');
                    const combined = `${messageText}\n${stderrText}`;
                    const isNetworkError = /could not connect|failed to connect|unable to access|connection (timed out|refused)|could not resolve host|network is unreachable|operation timed out/i.test(combined);

                    if (isNetworkError) {
                        // 网络不通时回退全量克隆也必然失败（还要再等一次连接超时），
                        // 直接跳过拉取，继续使用本地已有缓存。
                        const fatalLine = (stderrText.match(/fatal:[^\r\n]*/) || [])[0] || messageText.trim();
                        networkUnavailable = true;
                        console.warn(`[${getTimestamp()}] 无法连接远端仓库，本次跳过拉取，继续使用本地缓存数据`);
                        if (fatalLine) console.warn(`[${getTimestamp()}]   ${fatalLine}`);
                        console.warn(`[${getTimestamp()}]   网络恢复前可用 "npm run getCnRepo:offline" 直接跳过网络请求`);
                    } else {
                        // 增量拉取失败（如上游强推导致浅克隆历史错乱）时，回退为全量克隆；
                        // 先克隆到临时目录，成功后再替换缓存，避免克隆失败时丢失已有缓存
                        console.warn(`[${getTimestamp()}] 增量拉取失败，回退为全量克隆:`, pullErr);
                        const tmpCloneDir = `${tempDir}.tmp`;
                        await safeRmdir(tmpCloneDir);
                        const cloneArgs = [
                            'clone',
                            '--depth',
                            '50',
                            ...(branch ? ['--branch', branch] : []),
                            repoUrl,
                            tmpCloneDir,
                        ];
                        try {
                            execSync(`git ${cloneArgs.join(' ')}`, execOptions);
                        } catch (cloneErr) {
                            await safeRmdir(tmpCloneDir);
                            throw cloneErr;
                        }
                        // 克隆成功，用新缓存替换旧缓存
                        await safeRmdir(tempDir);
                        await fs.rename(tmpCloneDir, tempDir);
                    }
                }
            }
            if (networkUnavailable) {
                console.log(`[${getTimestamp()}] 已跳过拉取，使用本地缓存仓库`);
            } else {
                console.log(`[${getTimestamp()}] 缓存仓库已更新`);
            }
        } else {
            console.log(`[${getTimestamp()}] 清理临时目录...`);
            // 移除临时目录
            await safeRmdir(tempDir);

            console.log(`[${getTimestamp()}] 开始克隆仓库...`);
            // 使用 --depth 2 来获取最近两次提交，以便比较差异
            const cloneArgs = [
                'clone',
                '--depth',
                '2',
                ...(branch ? ['--branch', branch] : []),
                repoUrl,
                tempDir,
            ];
            console.log(`[${getTimestamp()}] 执行: git ${cloneArgs.join(' ')}`);
            execSync(`git ${cloneArgs.join(' ')}`, execOptions);
            console.log(`[${getTimestamp()}] 克隆完成！`);
        }
        
        // 生成 replace-logs.json
        console.log(`[${getTimestamp()}] 生成 replace-logs.json...`);
        await generateReplaceLogs(tempDir, config.DATA_ZH_DIR, config.DATA_EN_DIR);
        
        // 检查目录结构
        const tempContent = await fs.readdir(tempDir, { withFileTypes: true });
        // console.log(`[${getTimestamp()}] 临时目录内容:`);
        for (const entry of tempContent) {
            // console.log(`[${getTimestamp()}]   - ${entry.name} (${entry.isDirectory() ? '目录' : '文件'})`);
        }

        // console.log(`[${getTimestamp()}] 移动数据文件到目标目录...`);
        // 将tempDir的data/data-bak目录移动到目标路径的data子目录（使用rename方法更快），然后删除tempDir
        const zhSourcePath = path.join(tempDir, 'data');
        const enSourcePath = path.join(tempDir, 'data-bak');
        const jsSourcePath = path.join(tempDir, 'js');
        const zhTargetPath = path.join(targetPaths.zh, 'data');
        const enTargetPath = path.join(targetPaths.en, 'data');
        const zhJsTargetPath = path.join(targetPaths.zh, 'js');
        const enJsTargetPath = path.join(targetPaths.en, 'js');
        
        // 确保目标目录存在
        await fs.mkdir(targetPaths.zh, { recursive: true });
        await fs.mkdir(targetPaths.en, { recursive: true });
        
        // 检查源文件是否存在
        const zhExists = await fs.access(zhSourcePath).then(() => true).catch(() => false);
        const enExists = await fs.access(enSourcePath).then(() => true).catch(() => false);
        const jsExists = await fs.access(jsSourcePath).then(() => true).catch(() => false);
        
        // console.log(`[${getTimestamp()}] 源文件检查 - data: ${zhExists}, data-bak: ${enExists}, js: ${jsExists}`);
        
        if (zhExists) {
            await fs.rm(zhTargetPath, { recursive: true, force: true });
            await fs.cp(zhSourcePath, zhTargetPath, { recursive: true });
            // console.log(`[${getTimestamp()}] 中文数据已复制到: ${zhTargetPath}`);
            
            // 验证复制结果
            const zhTargetContent = await fs.readdir(zhTargetPath);
            // console.log(`[${getTimestamp()}] 中文目标目录内容: ${zhTargetContent.join(', ')}`);
        } else {
            console.warn(`[${getTimestamp()}] 警告: 找不到中文数据源目录: ${zhSourcePath}`);
        }
        
        if (enExists) {
            await fs.rm(enTargetPath, { recursive: true, force: true });
            await fs.cp(enSourcePath, enTargetPath, { recursive: true });
            // console.log(`[${getTimestamp()}] 英文数据已复制到: ${enTargetPath}`);
            
            // 验证复制结果
            const enTargetContent = await fs.readdir(enTargetPath);
            // console.log(`[${getTimestamp()}] 英文目标目录内容: ${enTargetContent.join(', ')}`);
        } else {
            console.warn(`[${getTimestamp()}] 警告: 找不到英文数据源目录: ${enSourcePath}`);
        }
        
        if (jsExists) {
            await fs.rm(zhJsTargetPath, { recursive: true, force: true });
            await fs.rm(enJsTargetPath, { recursive: true, force: true });
            await fs.cp(jsSourcePath, zhJsTargetPath, { recursive: true });
            await fs.cp(jsSourcePath, enJsTargetPath, { recursive: true });
            // console.log(`[${getTimestamp()}] JS文件已复制`);
        } else {
            console.warn(`[${getTimestamp()}] 警告: 找不到JS源目录: ${jsSourcePath}`);
        }
        
        // 验证关键文件是否存在
        const zhBooksPath = path.join(zhTargetPath, 'books.json');
        const enBooksPath = path.join(enTargetPath, 'books.json');
        const zhBestiaryIndexPath = path.join(zhTargetPath, 'bestiary', 'index.json');
        const enBestiaryIndexPath = path.join(enTargetPath, 'bestiary', 'index.json');
        
        // console.log(`[${getTimestamp()}] 验证关键文件:`);
        const zhBooksExists = await fs.access(zhBooksPath).then(() => true).catch(() => false);
        const enBooksExists = await fs.access(enBooksPath).then(() => true).catch(() => false);
        const zhBestiaryIndexExists = await fs.access(zhBestiaryIndexPath).then(() => true).catch(() => false);
        const enBestiaryIndexExists = await fs.access(enBestiaryIndexPath).then(() => true).catch(() => false);
        
        // console.log(`[${getTimestamp()}]   - zh/books.json: ${zhBooksExists}`);
        // console.log(`[${getTimestamp()}]   - en/books.json: ${enBooksExists}`);
        // console.log(`[${getTimestamp()}]   - zh/bestiary/index.json: ${zhBestiaryIndexExists}`);
        // console.log(`[${getTimestamp()}]   - en/bestiary/index.json: ${enBestiaryIndexExists}`);
        
        // 全量克隆模式清理临时目录；增量模式保留缓存仓库以便下次继续增量拉取
        if (!isIncremental) {
            try {
                await safeRmdir(tempDir);
                console.log(`[${getTimestamp()}] 临时目录已清理`);
            } catch (rmErr) {
                console.warn(`[${getTimestamp()}] 警告: 无法清理临时目录 ${tempDir}，忽略错误继续执行...`);
            }
        }
        
        console.log(
            `[${getTimestamp()}] 数据克隆成功: zh=${zhTargetPath}, en=${enTargetPath}, js=(${zhJsTargetPath}, ${enJsTargetPath})`
        );
    } catch (error) {
        // 即使克隆过程出错，也尝试处理 _copy
        console.error(`[${getTimestamp()}] 克隆过程中出错: ${error}`);
        console.log(`[${getTimestamp()}] 继续尝试处理 _copy...`);
        // 不再抛出错误，让程序继续执行
    }
};

/**
 * 为 homebrew 仓库生成 replace-logs。
 * 分别处理英文和中文 homebrew 仓库，合并输出到 replace-logs-homebrew.json。
 */
const generateHomebrewReplaceLogs = async (
    enRepoDir: string,
    zhRepoDir: string,
    outputPath: string
) => {
    // 读取上一次的 replace-logs，确定本次 diff 的基准提交（上次已处理的提交，按语言分别记录）
    let prevEnHash = '';
    let prevZhHash = '';
    try {
        const prevContent = await fs.readFile(outputPath, 'utf-8');
        const prevParsed = JSON.parse(prevContent) as {
            en?: { commit?: { hash?: string } };
            zh?: { commit?: { hash?: string } };
        };
        prevEnHash = prevParsed?.en?.commit?.hash || '';
        prevZhHash = prevParsed?.zh?.commit?.hash || '';
    } catch {
        prevEnHash = '';
        prevZhHash = '';
    }

    const processRepo = async (repoDir: string, locale: 'en' | 'zh', previousHash: string) => {
        const result = {
            commit: { hash: '', message: '', author: '', date: '' } as CommitInfo,
            previousCommit: { hash: '', message: '', author: '', date: '' } as CommitInfo,
            changedFiles: [] as ChangedFile[],
            generatedAt: new Date().toISOString()
        };

        try {
            console.log(`[${getTimestamp()}]   [${locale}] 读取 commit 信息...`);
            const latestCommit = execSync('git rev-parse HEAD', {
                cwd: repoDir,
                encoding: 'utf-8',
                stdio: ['ignore', 'pipe', 'ignore']
            }).trim();

            // 优先用上次记录的 commit 作为基准，从而覆盖「上次拉取到本次之间的所有提交」；
            // 若该 commit 不在本地（浅克隆历史被截断）或不再是祖先（上游强推），则退回 HEAD~1
            let baseCommit = '';
            if (previousHash && isCommitAvailable(repoDir, previousHash)) {
                try {
                    execSync(`git merge-base --is-ancestor ${previousHash} ${latestCommit}`, {
                        cwd: repoDir,
                        stdio: ['ignore', 'ignore', 'ignore']
                    });
                    baseCommit = previousHash;
                } catch {
                    baseCommit = '';
                }
            }
            if (!baseCommit) {
                try {
                    baseCommit = execSync('git rev-parse HEAD~1', {
                        cwd: repoDir,
                        encoding: 'utf-8',
                        stdio: ['ignore', 'pipe', 'ignore']
                    }).trim();
                } catch {
                    console.log(`[${getTimestamp()}]   [${locale}] 仓库 depth=1，跳过 previous commit 对比`);
                }
            }

            result.commit = getCommitInfo(latestCommit, repoDir);
            if (baseCommit) {
                result.previousCommit = getCommitInfo(baseCommit, repoDir);
            }

            if (baseCommit) {
                console.log(`[${getTimestamp()}]   [${locale}] 计算 diff...`);
                const diffOutput = execSync(`git diff ${baseCommit} ${latestCommit} --name-status`, {
                    cwd: repoDir,
                    encoding: 'utf-8',
                    stdio: ['ignore', 'pipe', 'ignore']
                });

                const lines = diffOutput.trim().split('\n');
                for (const line of lines) {
                    const [status, filePath] = line.split('\t');
                    if (!filePath) continue;

                    const jsonMatch = filePath.match(/(.+\.json)$/);
                    if (!jsonMatch) continue;

                    // blobless clone 下跳过逐文件内容比对（避免逐个网络拉取旧版 blob）
                    let fileStatus: 'added' | 'modified' | 'deleted' = 'modified';
                    if (status === 'A') fileStatus = 'added';
                    if (status === 'D') fileStatus = 'deleted';

                    result.changedFiles.push({
                        filePath: jsonMatch[1],
                        locale,
                        status: fileStatus,
                        changedArrays: []
                    });
                }
            }
            console.log(`[${getTimestamp()}]   [${locale}] 完成，变更文件数: ${result.changedFiles.length}`);
        } catch (error) {
            console.warn(`[${getTimestamp()}] 生成 homebrew replace-logs 失败 (${locale}):`, error);
        }

        return result;
    };

    const [enResult, zhResult] = await Promise.all([
        processRepo(enRepoDir, 'en', prevEnHash),
        processRepo(zhRepoDir, 'zh', prevZhHash)
    ]);

    const output = { en: enResult, zh: zhResult, generatedAt: new Date().toISOString() };
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
    console.log(`[${getTimestamp()}] 已生成 replace-logs-homebrew.json: ${outputPath}`);
};

const HOMEBREW_SPARSE_PATTERNS = [
    '*.json',
    '**/*.json',
];

/**
 * 数据键名 → 类别目录名的映射。
 * 未列出的键（如 card, citation, sense 等）无对应目录，保留在原文件中。
 * 
 * 重组逻辑：遍历所有目录下的 JSON 文件，检查每个键是否映射到其他目录。
 * 若键的目标目录与当前文件所在目录不同，则将数据移动到目标目录的对应文件中。
 * 解决 homebrew 数据中各类别目录下参杂其他类别数据的问题。
 */
const KEY_TO_DIR: Record<string, string> = {
    // 直接对应
    'action': 'action',
    'adventure': 'adventure',
    'adventureData': 'adventure',
    'background': 'background',
    'backgroundFluff': 'background',
    'baseitem': 'baseitem',
    'book': 'book',
    'bookData': 'book',
    'boon': 'boon',
    'charoption': 'charoption',
    'class': 'class',
    'classFeature': 'class',
    'classFluff': 'class',
    'condition': 'condition',
    'conditionFluff': 'condition',
    'cult': 'cult',
    'deck': 'deck',
    'deity': 'deity',
    'disease': 'disease',
    'diseaseFluff': 'disease',
    'encounter': 'encounter',
    'encounterData': 'encounter',
    'feat': 'feat',
    'featFluff': 'feat',
    'hazard': 'hazard',
    'item': 'item',
    'itemEntry': 'item',
    'itemFluff': 'item',
    'itemGroup': 'item',
    'itemMastery': 'item',
    'itemProperty': 'item',
    'itemType': 'item',
    'itemTypeAdditionalEntries': 'item',
    'language': 'language',
    'languageFluff': 'language',
    'legendaryGroup': 'creature',
    'magicvariant': 'magicvariant',
    'makebrewCreatureTrait': 'makebrew',
    'monster': 'creature',
    'monsterFluff': 'creature',
    'object': 'object',
    'objectFluff': 'object',
    'optionalfeature': 'optionalfeature',
    'optionalfeatureFluff': 'optionalfeature',
    'race': 'race',
    'raceFluff': 'race',
    'recipe': 'recipe',
    'recipeFluff': 'recipe',
    'reward': 'reward',
    'rewardFluff': 'reward',
    'spell': 'spell',
    'spellFluff': 'spell',
    'subclass': 'subclass',
    'subclassFeature': 'subclass',
    'subclassFluff': 'subclass',
    'subrace': 'subrace',
    'table': 'table',
    'trap': 'trap',
    'variantrule': 'variantrule',
    'vehicle': 'vehicle',
    'vehicleFluff': 'vehicle',
    'vehicleUpgrade': 'vehicle',
};

/**
 * 全类别数据重组：遍历 homebrew 所有类别目录下的 JSON 文件，
 * 将其中不属于当前目录的数组数据剪切到正确的类别目录。
 * 
 * 覆盖所有类别目录（action, background, class, creature, spell, item, race,
 * subrace, table, trap, variantrule, vehicle, encounter, feat, language,
 * optionalfeature, subclass 等），不仅限于 collection 目录。
 * 
 * 解决 homebrew 数据中各类别目录下参杂其他类别数据的问题，
 * 确保每个类别目录下只包含该类型的数据。
 * 
 * @param homebrewDir homebrew 根目录（en 或 zh）
 */
const reorganizeAllHomebrewData = async (homebrewDir: string): Promise<void> => {
    // 扫描所有子目录
    let dirNames: string[];
    try {
        const entries = await fs.readdir(homebrewDir, { withFileTypes: true });
        dirNames = entries.filter((e: any) => e.isDirectory()).map((e: any) => e.name);
    } catch {
        console.log(`[${getTimestamp()}] homebrew 目录不存在，跳过重组: ${homebrewDir}`);
        return;
    }

    if (dirNames.length === 0) {
        console.log(`[${getTimestamp()}] 无子目录，跳过重组: ${homebrewDir}`);
        return;
    }

    // 收集所有目录下的 JSON 文件: { filePath, dirName, fileName, data }
    const allFiles: any[] = [];

    for (const dir of dirNames) {
        const dirPath = path.join(homebrewDir, dir);
        let files: string[];
        try {
            files = await fs.readdir(dirPath);
        } catch {
            continue;
        }

        const jsonFiles = files.filter((f: string) => f.endsWith('.json'));
        for (const file of jsonFiles) {
            const filePath = path.join(dirPath, file);
            try {
                const content = await fs.readFile(filePath, 'utf-8');
                const data = JSON.parse(content);
                allFiles.push({ filePath, dirName: dir, fileName: file, data });
            } catch {
                // 跳过不可读的文件
            }
        }
    }

    // 第一遍扫描：收集需要移动的键
    const moves: Array<{ source: any; targetDir: string; key: string; array: any[] }> = [];
    const keysToRemove = new Map<any, string[]>();

    for (const fileData of allFiles) {
        const { data, dirName } = fileData;
        const keys = Object.keys(data);

        for (const key of keys) {
            // 跳过元数据、特殊键名和非数组
            if (key.startsWith('_') || key.startsWith('$') || key.startsWith('foundry')) continue;
            if (!Array.isArray(data[key])) continue;
            if (data[key].length === 0) continue;

            const targetDir = KEY_TO_DIR[key];
            if (!targetDir) continue;           // 无对应目录，保留在原位
            if (targetDir === dirName) continue; // 已在正确目录，跳过

            // 需要移动此键的数据到目标目录
            moves.push({ source: fileData, targetDir, key, array: data[key] });
            if (!keysToRemove.has(fileData)) keysToRemove.set(fileData, []);
            keysToRemove.get(fileData)!.push(key);
        }
    }

    if (moves.length === 0) {
        console.log(`[${getTimestamp()}] 所有数据已在正确目录，无需重组 (${homebrewDir})`);
        return;
    }

    // 按目标 (targetDir, fileName) 分组，以便合并到同一文件
    const movesByTarget = new Map<string, Array<{ key: string; array: any[] }>>();

    for (const move of moves) {
        const targetKey = `${move.targetDir}/${move.source.fileName}`;
        if (!movesByTarget.has(targetKey)) {
            movesByTarget.set(targetKey, []);
        }
        movesByTarget.get(targetKey)!.push({ key: move.key, array: move.array });
    }

    // 写入目标文件（合并已有数据）
    for (const [targetKey, keyArrays] of movesByTarget) {
        const [targetDir, ...fileNameParts] = targetKey.split('/');
        const fileName = fileNameParts.join('/');
        const targetDirPath = path.join(homebrewDir, targetDir);
        const targetFilePath = path.join(targetDirPath, fileName);

        await fs.mkdir(targetDirPath, { recursive: true });

        let targetData: any = {};
        try {
            const existingContent = await fs.readFile(targetFilePath, 'utf-8');
            targetData = JSON.parse(existingContent);
        } catch {
            // 目标文件不存在，使用空对象
        }

        for (const { key, array } of keyArrays) {
            if (Array.isArray(targetData[key])) {
                targetData[key].push(...array);
            } else {
                targetData[key] = array;
            }
        }

        await fs.writeFile(targetFilePath, JSON.stringify(targetData, null, 2), 'utf-8');
    }

    // 从源文件中删除已移动的键
    for (const [fileData, keys] of keysToRemove) {
        for (const key of keys) {
            delete fileData.data[key];
        }
        await fs.writeFile(fileData.filePath, JSON.stringify(fileData.data, null, 2), 'utf-8');
    }

    const totalMoved = moves.reduce((sum, m) => sum + m.array.length, 0);
    const sourceDirs = [...new Set(moves.map(m => m.source.dirName))];
    const targetDirs = [...new Set(moves.map(m => m.targetDir))];
    console.log(`[${getTimestamp()}] 全类别数据重组完成: 扫描 ${dirNames.length} 个目录，` +
        `从 ${sourceDirs.join(', ')} 移动 ${moves.length} 个键 ` +
        `到 ${targetDirs.join(', ')}，共 ${totalMoved} 条数据`);
};

/**
 * 需要保留不合并的目录列表。
 * _generated 目录只有 5 个文件，且是系统自动生成的，无需合并。
 * 其他所有类别目录（adventure, book, class, creature, spell, subclass 等）
 * 均可安全合并为 _all.json，因为 loadHomebrewByKeys 和 loadAllHomebrewFiles
 * 都已支持优先读取 _all.json。
 */
const PER_PUBLICATION_CATEGORIES = new Set([
    '_generated',
]);

/**
 * 合并 homebrew 所有分类目录下的 JSON 文件为单个 _all.json 文件。
 * 将所有小文件合并为一个 _all.json，将数千个小文件读取减少到几十个，
 * 大幅加快后续 start:homebrew 的加载速度。
 */
const consolidateHomebrewData = async (homebrewDir: string): Promise<void> => {
    let dirNames: string[];
    try {
        const entries = await fs.readdir(homebrewDir, { withFileTypes: true });
        dirNames = entries.filter(e => e.isDirectory()).map(e => e.name);
    } catch {
        return;
    }

    let totalConsolidated = 0;
    let totalFiles = 0;

    for (const dir of dirNames) {
        if (PER_PUBLICATION_CATEGORIES.has(dir)) continue;

        const dirPath = path.join(homebrewDir, dir);
        let files: string[];
        try {
            files = await fs.readdir(dirPath);
        } catch {
            continue;
        }

        const jsonFiles = files.filter(f => f.endsWith('.json') && f !== '_all.json');
        if (jsonFiles.length <= 1) continue; // 只有一个文件，没必要合并

        // 读取所有文件，合并数组数据
        const merged: Record<string, any[]> = {};
        for (const file of jsonFiles) {
            try {
                const content = await fs.readFile(path.join(dirPath, file), 'utf-8');
                const data = JSON.parse(content);
                for (const key of Object.keys(data)) {
                    if (key.startsWith('_') || key.startsWith('$') || key.startsWith('foundry')) continue;
                    if (!Array.isArray(data[key])) continue;
                    if (!merged[key]) merged[key] = [];
                    for (const item of data[key]) {
                        merged[key].push(item);
                    }
                }
            } catch {
                // 跳过不可读的文件
            }
        }

        // 写入 _all.json
        await fs.writeFile(
            path.join(dirPath, '_all.json'),
            JSON.stringify(merged, null, 2),
            'utf-8'
        );

        totalConsolidated++;
        totalFiles += jsonFiles.length;
    }

    if (totalConsolidated > 0) {
        console.log(`[${getTimestamp()}] homebrew 数据合并完成: ${totalConsolidated} 个目录，${totalFiles} 个文件 → ${totalConsolidated} 个 _all.json`);
    } else {
        console.log(`[${getTimestamp()}] 无需合并，所有目录已是出版物格式`);
    }
};

/**
 * 克隆单个 homebrew 仓库到目标目录，使用稀疏签出跳过不需要的目录和文件。
 */
const cloneHomebrewRepo = async (
    repoUrl: string,
    targetDir: string,
    execOptions: { stdio: 'inherit'; env: NodeJS.ProcessEnv },
    isIncremental = true
) => {
    // 安全删除目标目录
    const safeRmdir = async (dir: string, retries = 3) => {
        for (let i = 0; i < retries; i++) {
            try {
                await fs.rm(dir, { recursive: true, force: true });
                return true;
            } catch (err: any) {
                if (err.code === 'EBUSY' && i < retries - 1) {
                    await new Promise(r => setTimeout(r, 1000));
                } else {
                    throw err;
                }
            }
        }
        return false;
    };

    // 增量模式：目标目录已存在完整 git 仓库时，仅 fetch + reset 后续变更
    const gitDir = path.join(targetDir, '.git');
    const isRepo = await fs.access(gitDir).then(() => true).catch(() => false);

    if (isIncremental && isRepo) {
        console.log(`[${getTimestamp()}] homebrew 仓库已存在，增量拉取: ${repoUrl}`);
        try {
            let remoteBranch = '';
            try {
                const originHead = execSync('git rev-parse --abbrev-ref origin/HEAD', {
                    cwd: targetDir,
                    encoding: 'utf-8',
                    stdio: ['ignore', 'pipe', 'ignore']
                }).trim();
                if (originHead.startsWith('origin/')) {
                    remoteBranch = originHead.slice('origin/'.length);
                }
            } catch {
                remoteBranch = '';
            }
            if (!remoteBranch) remoteBranch = 'HEAD';

            // 不带 refspec 的 fetch 会更新 refs/remotes/origin/*，供后续 reset 使用；
            // 保留一段历史（depth 50）以便与上次记录的 commit 做 diff，而非只比对最近一次提交
            execSync(`git -C ${targetDir} fetch --depth 50 --force origin`, execOptions);
            execSync(`git -C ${targetDir} reset --hard origin/${remoteBranch}`, execOptions);
            // 重新按稀疏签出模式物化工作区，避免残留已删除的文件
            execSync(`git -C ${targetDir} checkout`, execOptions);
            console.log(`[${getTimestamp()}] homebrew 仓库增量更新完成: ${targetDir}`);
            return;
        } catch (pullErr) {
            console.warn(`[${getTimestamp()}] homebrew 增量拉取失败，回退为全量克隆:`, pullErr);
        }
    }

    console.log(`[${getTimestamp()}] 正在克隆 homebrew 仓库: ${repoUrl}`);
    const tmpTargetDir = `${targetDir}.tmp`;
    await safeRmdir(tmpTargetDir);
    await fs.mkdir(path.dirname(targetDir), { recursive: true });

    // 使用 --filter=blob:none (blobless clone) + --no-checkout，
    // 仅下载 tree 对象，checkout 时按稀疏签出模式按需拉取 JSON 文件；
    // depth 50 保留一段历史，便于后续与上次记录的 commit 做增量 diff
    const cloneArgs = ['clone', '--depth', '50', '--filter=blob:none', '--no-checkout', repoUrl, tmpTargetDir];
    console.log(`[${getTimestamp()}] 执行: git ${cloneArgs.join(' ')}`);
    try {
        execSync(`git ${cloneArgs.join(' ')}`, execOptions);
    } catch (cloneErr) {
        await safeRmdir(tmpTargetDir);
        throw cloneErr;
    }

    // 初始化稀疏签出（no-cone 模式支持排除模式）
    execSync(`git -C ${tmpTargetDir} sparse-checkout init --no-cone`, execOptions);

    // 写入稀疏签出模式
    await fs.writeFile(
        path.join(tmpTargetDir, '.git', 'info', 'sparse-checkout'),
        HOMEBREW_SPARSE_PATTERNS.join('\n') + '\n',
        'utf-8'
    );

    // 执行签出
    execSync(`git -C ${tmpTargetDir} checkout`, execOptions);

    // 克隆并签出成功，用新目录替换旧目录（避免失败时丢失旧数据）
    await safeRmdir(targetDir);
    await fs.rename(tmpTargetDir, targetDir);
    console.log(`[${getTimestamp()}] homebrew 仓库克隆完成: ${targetDir}`);
};

/**
 * 克隆中英文 homebrew 仓库并处理数据。
 */
const getHomebrewRepoData = async (
    enRepoUrl: string,
    zhRepoUrl: string,
    enTargetDir: string,
    zhTargetDir: string,
    isIncremental = true
) => {
    const proxy = buildProxyEnv();
    if (proxy.sources.length > 0) {
        console.log(
            `[${getTimestamp()}] 检测到代理来源(${proxy.sources.join(
                '+'
            )})，优先级 env > git > windows`
        );
    }
    const execOptions = { stdio: 'inherit' as const, env: proxy.env };

    console.log(
        `[${getTimestamp()}] 开始${isIncremental ? '增量拉取' : '克隆'} homebrew 数据...`
    );

    // 克隆英文 homebrew
    try {
        await cloneHomebrewRepo(enRepoUrl, enTargetDir, execOptions, isIncremental);
    } catch (error) {
        console.error(`[${getTimestamp()}] 英文 homebrew 仓库克隆失败: ${error}`);
    }

    // 克隆中文 homebrew
    try {
        await cloneHomebrewRepo(zhRepoUrl, zhTargetDir, execOptions, isIncremental);
    } catch (error) {
        console.error(`[${getTimestamp()}] 中文 homebrew 仓库克隆失败: ${error}`);
    }

    // 生成 replace-logs-homebrew.json
    const commonParentDir = getCommonParentDir(config.DATA_ZH_DIR, config.DATA_EN_DIR);
    const replaceLogsPath = path.join(commonParentDir, 'replace-logs-homebrew.json');

    const enExists = await fs.access(enTargetDir).then(() => true).catch(() => false);
    const zhExists = await fs.access(zhTargetDir).then(() => true).catch(() => false);

    if (enExists && zhExists) {
        console.log(`[${getTimestamp()}] 生成 homebrew replace-logs...`);
        await generateHomebrewReplaceLogs(enTargetDir, zhTargetDir, replaceLogsPath);
    } else {
        console.warn(`[${getTimestamp()}] homebrew 仓库目录不完整，跳过 replace-logs 生成`);
    }

    // 解析 _copy 引用
    // homebrew 仓库没有 data/ 子目录，JSON 文件直接在仓库根目录下的各子目录中
    const enHomebrewDataPath = enTargetDir;
    const zhHomebrewDataPath = zhTargetDir;
    const enMainDataPath = path.join(path.dirname(config.DATA_EN_DIR), 'data');
    const zhMainDataPath = path.join(path.dirname(config.DATA_ZH_DIR), 'data');

    const enHomebrewDataExists = await fs.access(enHomebrewDataPath).then(() => true).catch(() => false);
    const zhHomebrewDataExists = await fs.access(zhHomebrewDataPath).then(() => true).catch(() => false);

    if (!enHomebrewDataExists || !zhHomebrewDataExists) {
        console.error(`[${getTimestamp()}] 错误: homebrew 目录不存在，无法处理 _copy 引用`);
        console.error(`[${getTimestamp()}]   - en homebrew: ${enHomebrewDataExists ? '存在' : '不存在'}`);
        console.error(`[${getTimestamp()}]   - zh homebrew: ${zhHomebrewDataExists ? '存在' : '不存在'}`);
        return;
    }

    console.log(`[${getTimestamp()}] 开始处理 homebrew _copy 引用...`);

    await resolveCopiesInHomebrewDirectories(
        enMainDataPath,
        zhMainDataPath,
        enHomebrewDataPath,
        zhHomebrewDataPath
    );

    console.log(`[${getTimestamp()}] homebrew _copy 引用处理完成`);

    // 第1步：全类别数据重组（先整理数据，确保 _copy 引用在干净的数据上解析）
    console.log(`[${getTimestamp()}] 开始重组 homebrew 全类别数据...`);
    await Promise.all([
        reorganizeAllHomebrewData(enHomebrewDataPath),
        reorganizeAllHomebrewData(zhHomebrewDataPath),
    ]);
    console.log(`[${getTimestamp()}] homebrew 全类别数据重组完成`);

    // 第2步：重新处理 _copy 引用（因为重组后可能改变了文件位置）
    console.log(`[${getTimestamp()}] 重新处理 homebrew _copy 引用...`);
    await resolveCopiesInHomebrewDirectories(
        enMainDataPath,
        zhMainDataPath,
        enHomebrewDataPath,
        zhHomebrewDataPath
    );
    console.log(`[${getTimestamp()}] homebrew _copy 引用二次处理完成`);

    // 第3步：合并非出版物类别的数据为 _all.json（减少文件数，加速 start:homebrew 加载）
    console.log(`[${getTimestamp()}] 开始合并 homebrew 非出版物类别数据...`);
    await Promise.all([
        consolidateHomebrewData(enHomebrewDataPath),
        consolidateHomebrewData(zhHomebrewDataPath),
    ]);
    console.log(`[${getTimestamp()}] homebrew 数据合并完成`);

    // 第4步：中文可读性规范化（半角标点、省略号、中英间距）
    console.log(`[${getTimestamp()}] 开始 homebrew 中文可读性规范化...`);
    const homebrewZhNorm = await normalizeChineseDirectory(zhHomebrewDataPath);
    console.log(
        `[${getTimestamp()}] homebrew 中文规范化完成：扫描 ${homebrewZhNorm.files} 个文件，改写 ${homebrewZhNorm.changedFiles} 个（${homebrewZhNorm.changedStrings} 处），用时 ${(homebrewZhNorm.elapsedMs / 1000).toFixed(1)}s`
    );
};

(async () => {
    const zhRoot = path.dirname(config.DATA_ZH_DIR);
    const enRoot = path.dirname(config.DATA_EN_DIR);

    const isHomebrew = process.argv.includes('--homebrew');

    if (isHomebrew) {
        const enHomebrewDir = path.join(enRoot, 'homebrew');
        const zhHomebrewDir = path.join(zhRoot, 'homebrew');

        const isLightweight = process.argv.includes('--lightweight');
        if (process.argv.includes('--offline')) {
            console.log(`[${getTimestamp()}] 离线模式：homebrew 仓库跳过网络拉取（--offline 目前仅用于官方数据）`);
            return;
        }
        console.log(
            `[${getTimestamp()}] === Homebrew 模式 (${
                isLightweight ? '轻量全量克隆' : '增量拉取'
            }) ===`
        );
        await getHomebrewRepoData(
            'https://github.com/TheGiddyLimit/homebrew.git',
            'https://github.com/tjliqy/homebrew-deploy.git',
            enHomebrewDir,
            zhHomebrewDir,
            !isLightweight
        );
        return;
    }

    const patchedRoot = './input/patched/';

    const isLightweight = process.argv.includes('--lightweight');

    // 预创建目录
    const paths = [zhRoot, enRoot, patchedRoot];
    if (isLightweight) {
        // 轻量模式（旧行为）：先清空目录，再重新全量克隆
        for (const dirPath of paths) {
            await fs.rm(dirPath, { recursive: true, force: true });
            await fs.mkdir(dirPath, { recursive: true });
        }
    } else {
        // 增量模式：仅确保目录存在，保留已有数据，避免拉取失败时丢失旧数据
        for (const dirPath of paths) {
            await fs.mkdir(dirPath, { recursive: true });
        }
    }

    const isOffline = process.argv.includes('--offline');
    if (isOffline) {
        console.log(`[${getTimestamp()}] 离线模式：跳过网络拉取，直接使用 input 下已有数据（replace-logs.json 不会更新）`);
    } else {
        console.log(
            `[${getTimestamp()}] 开始${isLightweight ? '克隆' : '增量拉取'}中英数据...`
        );
        await getRepoData(
            'https://github.com/tjliqy/5etools-mirror-2.github.io.git',
            { zh: zhRoot, en: enRoot },
            undefined,
            isLightweight ? 'clone' : 'pull'
        );
    }
    
    const zhDataPath = path.join(zhRoot, 'data');
    const enDataPath = path.join(enRoot, 'data');
    
    const zhDataExists = await fs.access(zhDataPath).then(() => true).catch(() => false);
    const enDataExists = await fs.access(enDataPath).then(() => true).catch(() => false);
    
    if (!zhDataExists || !enDataExists) {
        console.error(`[${getTimestamp()}] 错误: 数据目录不存在，无法继续处理 _copy 引用`);
        console.error(`[${getTimestamp()}]   - zh/data: ${zhDataExists ? '存在' : '不存在'}`);
        console.error(`[${getTimestamp()}]   - en/data: ${enDataExists ? '存在' : '不存在'}`);
        process.exit(1);
    }
    
    console.log(`[${getTimestamp()}] 开始处理 _copy 引用...`);
    
    await resolveCopiesInBothDirectories(
        enDataPath,
        zhDataPath,
        enDataPath,
        zhDataPath
    );
    
    // 验证处理结果
    const zhBestiaryPath = path.join(zhDataPath, 'bestiary', 'bestiary-lox.json');
    const zhContent = await fs.readFile(zhBestiaryPath, 'utf-8');
    const zhCopyCount = (zhContent.match(/_copy/g) || []).length;
    // console.log(`[${getTimestamp()}] 处理后 bestiary-lox.json 中 _copy 的数量: ${zhCopyCount}`);
    
    if (zhCopyCount > 0) {
        console.log(`[${getTimestamp()}] WARNING: _copy 未完全处理！`);
    } else {
        console.log(`[${getTimestamp()}] SUCCESS: _copy 处理完成！`);
    }

    // 中文可读性规范化（半角标点 → 全角、...... → ……、中英文之间补空格）
    console.log(`[${getTimestamp()}] 开始中文可读性规范化...`);
    const zhNorm = await normalizeChineseDirectory(zhDataPath);
    console.log(
        `[${getTimestamp()}] 中文规范化完成：扫描 ${zhNorm.files} 个文件，改写 ${zhNorm.changedFiles} 个（${zhNorm.changedStrings} 处），用时 ${(zhNorm.elapsedMs / 1000).toFixed(1)}s`
    );

    // console.log(`[${getTimestamp()}] success`);
})();