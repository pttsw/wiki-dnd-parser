import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * 中文文本可读性规范化（在 `npm run getCnRepo` 拉取数据后、与 _copy 修复一起执行）。
 *
 * 规则：
 *   1. 中文语境里的半角标点 → 全角（两侧是中文/全角字符才算，避免误伤英文、数字、代码）；
 *   2. `......` 这类连续英文句点 → `……`；
 *   3. 中文与英文/数字相邻时补一个空格（中文标点不参与判断）。
 *
 * 保护：`{@tag ...}`、`{{模板}}`、`[[链接]]`、`<html>` 这些片段原样保留，
 * 不参与标点/空格处理，避免破坏 5etools 标签与 wiki 语法。
 */

const CJK_TEXT = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
const FULL_WIDTH = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
const ASCII_ALNUM = /[A-Za-z0-9]/;

const HALF_TO_FULL: Record<string, string> = {
    ',': '，',
    ':': '：',
    ';': '；',
    '?': '？',
    '!': '！',
    '(': '（',
    ')': '）',
    '[': '［',
    ']': '］',
    '.': '。',
};

const PROTECTED_SPLIT = /(\{@[^{}]*\}|\{\{[^{}]*\}\}|\[\[[^\]]*\]\]|<[^<>]*>)/g;

const isCjk = (ch: string): boolean => Boolean(ch) && CJK_TEXT.test(ch);
const isFullWidth = (ch: string): boolean => Boolean(ch) && FULL_WIDTH.test(ch);
const isAsciiAlnum = (ch: string): boolean => Boolean(ch) && ASCII_ALNUM.test(ch);

/** 处理一段未被保护的文本 */
const normalizeSegment = (segment: string, spacing: boolean = true, collapseNameSpaces: boolean = false): string => {
    if (!segment || !CJK_TEXT.test(segment)) return segment;

    let text = segment;

    // 1) 连续英文句点 → 中文省略号
    text = text.replace(/\.{3,}/g, '……');

    // 2) 两侧是中文/全角（中间允许半角空格）的半角标点 → 全角，并去掉多余的半角空格
    text = text.replace(
        /([\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF])\s*([,:;?!.()\[\]])\s*(?=[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF])/g,
        (_match, prev: string, half: string) => `${prev}${HALF_TO_FULL[half] || half}`
    );

    // 3) 清理转换后可能出现的叠标点：句末标点后的逗号、重复的逗号/句号
    text = text.replace(/([。！？])\s*[，,]/g, '$1').replace(/，{2,}/g, '，').replace(/。{2,}/g, '。');

    // 4) 名称/标题类字段：去掉中文与英文/数字之间已有的空格
    if (collapseNameSpaces) {
        text = text
            .replace(/([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF])\s+([A-Za-z0-9])/g, '$1$2')
            .replace(/([A-Za-z0-9])\s+([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF])/g, '$1$2');
    }

    if (!spacing) return text;

    // 5) 中文与英文/数字之间补空格
    let spaced = '';
    for (const ch of text) {
        const prev = spaced.slice(-1);
        if (
            prev &&
            prev !== ' ' &&
            ch !== ' ' &&
            ((isCjk(prev) && isAsciiAlnum(ch)) || (isAsciiAlnum(prev) && isCjk(ch)))
        ) {
            spaced += ' ';
        }
        spaced += ch;
    }

    return spaced;
};

/**
 * 规范化一段中文文本（含受保护片段的安全处理）。
 */
export const normalizeChineseText = (
    input: string,
    options: { spacing?: boolean; collapseNameSpaces?: boolean } = {}
): string => {
    if (!input || !CJK_TEXT.test(input)) return input;
    const spacing = options.spacing !== false;
    const collapseNameSpaces = options.collapseNameSpaces === true;

    const parts = input.split(PROTECTED_SPLIT);
    let result = '';
    for (let i = 0; i < parts.length; i++) {
        // split 带捕获组时，奇数下标是受保护片段
        if (i % 2 === 1) result += parts[i];
        else result += normalizeSegment(parts[i], spacing, collapseNameSpaces);
    }
    return result;
};

// 这些键是标识符/机器字段，不能因为可读性改写
const SKIP_KEYS = new Set([
    'id', 'uid', 'source', 'ENG_name', 'hash', 'url', 'path', 'code',
    'abbreviation', 'inherits', 'template', 'copy',
]);

const NAME_KEYS = new Set([
    'name', 'title', 'caption', 'shortName', 'subclassTitle',
    'className', 'raceName', 'subclassShortName', 'displayName',
    'altNames', 'alias',
]);

const shouldSkipKey = (key: string): boolean =>
    SKIP_KEYS.has(key) || key.startsWith('_') || key.startsWith('$');

interface TransformResult {
    value: any;
    changed: boolean;
    strings: number;
}

/** 递归规范化 JSON 里的所有中文字符串 */
export const normalizeJsonValue = (value: any, key = ''): TransformResult => {
    if (typeof value === 'string') {
        if (shouldSkipKey(key)) return { value, changed: false, strings: 0 };
        const isNameKey = NAME_KEYS.has(key);
        const next = normalizeChineseText(value, { spacing: !isNameKey, collapseNameSpaces: isNameKey });
        return { value: next, changed: next !== value, strings: next !== value ? 1 : 0 };
    }
    if (Array.isArray(value)) {
        let changed = false;
        let strings = 0;
        const next = value.map((item) => {
            const res = normalizeJsonValue(item, key);
            changed = changed || res.changed;
            strings += res.strings;
            return res.value;
        });
        return { value: changed ? next : value, changed, strings };
    }
    if (value && typeof value === 'object') {
        let changed = false;
        let strings = 0;
        const next: Record<string, any> = {};
        for (const [childKey, childValue] of Object.entries(value)) {
            const res = normalizeJsonValue(childValue, childKey);
            changed = changed || res.changed;
            strings += res.strings;
            next[childKey] = res.value;
        }
        return { value: changed ? next : value, changed, strings };
    }
    return { value, changed: false, strings: 0 };
};

interface NormalizeDirResult {
    files: number;
    changedFiles: number;
    changedStrings: number;
    skippedFiles: number;
    elapsedMs: number;
}

interface CacheEntry {
    mtimeMs: number;
    size: number;
}

const CACHE_PATH = path.join('repo-cache', 'zh-normalize-cache.json');
// 规则变化时递增，旧缓存自动失效
const CACHE_VERSION = 3;

const loadCache = async (cachePath: string = CACHE_PATH): Promise<Map<string, CacheEntry>> => {
    try {
        const data = JSON.parse(await fs.readFile(cachePath, 'utf-8'));
        if (data?.version !== CACHE_VERSION) return new Map<string, CacheEntry>();
        return new Map(Object.entries((data.entries || {}) as Record<string, CacheEntry>));
    } catch {
        return new Map();
    }
};

const saveCache = async (cache: Map<string, CacheEntry>, cachePath: string = CACHE_PATH): Promise<void> => {
    try {
        await fs.mkdir(path.dirname(cachePath), { recursive: true });
        await fs.writeFile(cachePath, JSON.stringify({ version: CACHE_VERSION, entries: Object.fromEntries(cache) }), 'utf-8');
    } catch {
        // 缓存写失败不影响主流程
    }
};

/**
 * 递归规范化目录下所有 .json 文件（跳过 .git）。
 * 只有内容真的变化时才写回，尽量保持原文件的缩进风格；
 * 通过 mtime+size 缓存跳过上次已规范化且未变化的文件。
 */
export const normalizeChineseDirectory = async (
    dir: string,
    options: { cacheFile?: string; useCache?: boolean } = {}
): Promise<NormalizeDirResult> => {
    const startedAt = Date.now();
    const useCache = options.useCache !== false;
    const cachePath = options.cacheFile || CACHE_PATH;
    const result: NormalizeDirResult = {
        files: 0,
        changedFiles: 0,
        changedStrings: 0,
        skippedFiles: 0,
        elapsedMs: 0,
    };

    const cache = useCache ? await loadCache(cachePath) : new Map<string, CacheEntry>();

    const walk = async (current: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name === '.git') continue;
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath);
                continue;
            }
            if (!entry.isFile() || !entry.name.endsWith('.json')) continue;

            result.files += 1;

            let stat;
            try {
                stat = await fs.stat(fullPath);
            } catch {
                continue;
            }

            const cached = cache.get(fullPath);
            if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
                result.skippedFiles += 1;
                continue;
            }

            let raw: string;
            try {
                raw = await fs.readFile(fullPath, 'utf-8');
            } catch {
                continue;
            }

            let data: any;
            try {
                data = JSON.parse(raw);
            } catch {
                continue;
            }

            const normalized = normalizeJsonValue(data);
            if (normalized.changed) {
                const indent = raw.includes('\n\t') ? '\t' : 2;
                await fs.writeFile(fullPath, JSON.stringify(normalized.value, null, indent) + '\n', 'utf-8');
                result.changedFiles += 1;
                result.changedStrings += normalized.strings;
                const newStat = await fs.stat(fullPath).catch(() => null);
                if (newStat) cache.set(fullPath, { mtimeMs: newStat.mtimeMs, size: newStat.size });
            } else {
                cache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size });
            }
        }
    };

    await walk(dir);
    if (useCache) await saveCache(cache, cachePath);
    result.elapsedMs = Date.now() - startedAt;
    return result;
};

const isDirectRun = (() => {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return path.resolve(entry) === fileURLToPath(import.meta.url);
    } catch {
        return false;
    }
})();

if (isDirectRun) {
    const target = process.argv[2] || './input/5e-cn/data';
    normalizeChineseDirectory(target).then((res) => {
        console.log(
            `[zhNormalizer] ${target}: 扫描 ${res.files} 个文件（跳过 ${res.skippedFiles} 个未变化），改写 ${res.changedFiles} 个（${res.changedStrings} 处），用时 ${(res.elapsedMs / 1000).toFixed(2)}s`
        );
    });
}
