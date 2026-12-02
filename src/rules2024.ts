import fs from 'fs';
import path from 'path';

/**
 * 规则版本（2024 / 2014）判定，供出版物与图鉴共用。
 *
 * - 2024-09-17 为自动分界；
 * - config/rules-2024.json:
 *   sources          强制 5.5E
 *   legacySources    强制 5E
 *   compatibleSources 5E 但兼容两套
 */

interface RulesConfig {
    force: Set<string>;
    legacy: Set<string>;
    compatible: Set<string>;
}

let cache: RulesConfig | null = null;
let sourceMap: Map<string, boolean> | null = null;

const readJson = (filePath: string): any | null => {
    try {
        let raw = fs.readFileSync(filePath, 'utf-8');
        if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
        return JSON.parse(raw);
    } catch {
        return null;
    }
};

const loadConfig = (): RulesConfig => {
    if (cache) return cache;
    const data = readJson(path.join('config', 'rules-2024.json')) || {};
    cache = {
        force: new Set<string>(Array.isArray(data.sources) ? data.sources.map(String) : []),
        legacy: new Set<string>(Array.isArray(data.legacySources) ? data.legacySources.map(String) : []),
        compatible: new Set<string>(Array.isArray(data.compatibleSources) ? data.compatibleSources.map(String) : []),
    };
    return cache;
};

const loadSourceMap = (): Map<string, boolean> => {
    if (sourceMap) return sourceMap;
    const config = loadConfig();
    const map = new Map<string, boolean>();

    const addAll = (file: string, key: string) => {
        const data = readJson(path.join('input', '5e-en', 'data', file));
        for (const item of data?.[key] || []) {
            const id = String(item?.id || '');
            if (!id) continue;
            map.set(id, String(item?.published || '') >= '2024-09-17');
        }
    };
    addAll('books.json', 'book');
    addAll('adventures.json', 'adventure');

    for (const id of config.legacy) map.set(id, false);
    for (const id of config.force) map.set(id, true);

    sourceMap = map;
    return map;
};

export const isRules2024Source = (source: unknown): boolean => {
    const id = String(source || '');
    if (!id) return false;
    return loadSourceMap().get(id) ?? false;
};

export const isCompatibleSource = (source: unknown, rules2024: boolean): boolean => {
    if (rules2024) return true;
    const id = String(source || '');
    const config = loadConfig();
    return config.legacy.has(id) || config.compatible.has(id);
};
