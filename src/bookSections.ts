import fs from 'node:fs/promises';
import path from 'node:path';
import config from './config.js';
import { isHomebrewMode, loadAllHomebrewFiles } from './homebrewLoader.js';
import { paginateBook } from './bookCatalog.js';

const homebrew = new Map<string, Promise<Map<string, any[]>>>();
async function loadHomebrew(locale: 'en' | 'zh', type: 'book' | 'adventure') {
    const result = new Map<string, any[]>();
    for (const file of await loadAllHomebrewFiles(locale, [type])) {
        for (const row of [...(file[type] || []), ...(file[type + 'Data'] || [])]) {
            if (row.id && row.data) result.set(row.id, Array.isArray(row.data) ? row.data : [row.data]);
        }
    }
    return result;
}

async function sections(id: string, locale: 'en' | 'zh', type: 'book' | 'adventure'): Promise<any[]> {
    const dir = locale === 'en' ? config.DATA_EN_DIR : config.DATA_ZH_DIR;
    const file = path.join(dir, type, type + '-' + id.toLowerCase() + '.json');
    try {
        const raw = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
        if (Array.isArray(raw.data)) return raw.data;
        return (raw[type + 'Data'] || []).flatMap((row: any) => row.data || (row.entries ? [row] : []));
    } catch (err: any) {
        if (err.code !== 'ENOENT') throw err;
        if (!isHomebrewMode) return [];
        const key = type + locale;
        if (!homebrew.has(key)) homebrew.set(key, loadHomebrew(locale, type));
        return structuredClone((await homebrew.get(key)!).get(id) || []);
    }
}

// 生成目录与单独运行 splitBooks 时，使用相同的原文和分类规则。
export async function loadBookSections(id: string, type: 'book' | 'adventure' = 'book') {
    const [en, zh] = await Promise.all([sections(id, 'en', type), sections(id, 'zh', type)]);
    if (type === 'adventure') return { en, zh };
    await paginateBook(en, id, false);
    await paginateBook(zh, id, true);
    return { en, zh };
}
