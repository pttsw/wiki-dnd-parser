import fs from 'fs';
import path from 'path';

/**
 * 出版物排除清单：config/contents-filter.json
 * {
 *   "exclude": ["2026-05-07", "XMtS"]
 * }
 * 列在这里的 id 不会生成目录、章节页和出版物首页。
 */

let cache: Set<string> | null = null;

export const getExcludedPublicationIds = (): Set<string> => {
    if (cache) return cache;
    try {
        const filePath = path.resolve('config', 'contents-filter.json');
        const raw = fs.readFileSync(filePath, 'utf-8');
        const data = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
        cache = new Set<string>(Array.isArray(data?.exclude) ? data.exclude.map(String) : []);
    } catch {
        cache = new Set<string>();
    }
    return cache;
};
