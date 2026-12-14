import fs from 'fs/promises';
import path from 'path';
import { fromRoot } from './paths.js';

/**
 * 生成出版物首页（{{出版物首页|ID|...}}）的模板参数：
 *  - 能从出版物 JSON 补全的：中文名/英文名/图像/常用缩写/规则/作者/出版社/出版日期/类别/翻译来源/中文昵称
 *  - 图像信息：从 input 里该书的「制作组」章节 gallery 标题中提取（封面故事：……）
 *  - 国际标准书号 / 网址：优先取 config/book-extra.json，其次按 D&D Beyond 规则推导
 */

interface BookExtra {
    url?: string;
    isbn10?: string;
    isbn13?: string;
    imageInfo?: string;
    image?: string;
    abbr?: string;
    author?: string;
    publisher?: string;
    category?: string;
}

const EXTRA_PATH = fromRoot('config', 'book-extra.json');

const DNDBEYOND_CORE: Record<string, string> = {
    XPHB: 'https://www.dndbeyond.com/sources/dnd/phb-2024',
    XDMG: 'https://www.dndbeyond.com/sources/dnd/dmg-2024',
    XMM: 'https://www.dndbeyond.com/sources/dnd/mm-2025',
    PHB: 'https://www.dndbeyond.com/sources/phb',
    DMG: 'https://www.dndbeyond.com/sources/dmg',
    MM: 'https://www.dndbeyond.com/sources/mm',
};

let extraCache: Record<string, BookExtra> | null = null;
const descriptionCache = new Map<string, string>();

const readJson = async (filePath: string): Promise<any | null> => {
    try {
        const raw = await fs.readFile(filePath, 'utf-8');
        return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    } catch {
        return null;
    }
};

const loadExtra = async (): Promise<Record<string, BookExtra>> => {
    if (extraCache) return extraCache;
    const loaded = (await readJson(EXTRA_PATH)) || {};
    extraCache = loaded;
    return loaded;
};

const cleanCoverTitle = (title: string): string => {
    let text = String(title || '').trim();
    text = text.replace(/^(封面故事|封面插画师|封面插画|封面设计师|异画封面|封面图|封面|封底故事|封底)\s*[:：]?\s*/, '');
    text = text.replace(/^(封面故事|封面插画|异画封面|封面图|封面|封底故事|封底)$/, '');
    return text.trim();
};

const extractCoverDescription = async (bookId: string): Promise<string> => {
    const key = bookId.toLowerCase();
    if (descriptionCache.has(key)) return descriptionCache.get(key)!;

    const candidates = [
        fromRoot('input', '5e-cn', 'data', 'book', `book-${key}.json`),
        fromRoot('input', '5e-cn', 'data', 'adventure', `adventure-${key}.json`),
    ];

    if (!descriptionCache.get(key)) descriptionCache.set(key, '');
    for (const filePath of candidates) {
        const data = await readJson(filePath);
        if (!data) continue;
        const lists = data.bookData || data.adventureData || [];
        let found = '';
        const textCandidates: string[] = [];
        const labelCandidates: string[] = [];
        const walk = (items: any[]) => {
            for (const item of items || []) {
                if (typeof item === 'string') {
                    if (item.includes('封面')) textCandidates.push(item);
                    continue;
                }
                if (!item || typeof item !== 'object') continue;
                const itemName = String(item.name || '');
                const itemEntry = item.entry;
                if (itemName.includes('封面') && !itemName.includes('章节封面') && typeof itemEntry === 'string' && itemEntry.trim()) {
                    labelCandidates.push(`${itemName.trim()}${itemEntry.trim()}`);
                }
                if (item.type === 'gallery') {
                    for (const img of item.images || []) {
                        const rawTitle = String(img?.title || '');
                        if (!rawTitle.includes('封面')) continue;
                        const cleaned = cleanCoverTitle(rawTitle);
                        if (cleaned.length >= 8 && !found) found = cleaned;
                    }
                }
                for (const value of Object.values(item)) {
                    if (typeof value === 'string' && value.includes('封面')) textCandidates.push(value);
                }
                walk(item.entries);
                walk(item.items);
            }
        };
        for (const section of lists) {
            for (const part of section?.data || []) {
                walk(part?.entries);
                if (found) break;
            }
            if (found) break;
        }
        if (!found && labelCandidates.length > 0) {
            found = labelCandidates[0];
        }
        if (!found) {
            for (const text of textCandidates) {
                if (!/^\s*(封面|封底|异画封面)/.test(text)) continue;
                const cleaned = cleanCoverTitle(text);
                if (cleaned.length >= 6) {
                    found = cleaned;
                    break;
                }
            }
        }
        if (found) {
            descriptionCache.set(key, found);
            return found;
        }
    }
    return '';
};

const formatDate = (published: string): string => {
    const match = String(published || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return String(published || '');
    return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
};

const defaultUrl = (bookId: string, dataType: string): string => {
    if (DNDBEYOND_CORE[bookId]) return DNDBEYOND_CORE[bookId];
    const slug = bookId.toLowerCase();
    const base = dataType === 'adventure'
        ? 'https://www.dndbeyond.com/adventures/'
        : 'https://www.dndbeyond.com/sources/';
    return base + slug;
};

const sanitizeValue = (value: unknown): string =>
    String(value ?? '')
        .replace(/\r?\n/g, ' ')
        .replace(/\|/g, '{{!}}')
        .trim();

export const buildPublicationHomepage = async (bookId: string, config: any): Promise<string> => {
    const extra = (await loadExtra())[bookId] || {};
    const dataType = config?.dataType === 'adventure' ? 'adventure' : 'book';
    const nameZh = config?.displayName?.zh || config?.displayName?.en || bookId;
    const nameEn = config?.displayName?.en || '';
    let coverPath = sanitizeValue(extra.image || config?.cover?.path || '');
    if (!coverPath) {
        // JSON 里没有封面时，按 5etools 图片目录推断上传后的文件名（covers-<id>.webp）
        for (const candidate of [
            `D:\\5etools-img\\covers\\${bookId}.webp`,
            `D:\\homebrew-img\\img\\covers\\${bookId}.webp`,
        ]) {
            try {
                await fs.access(candidate);
                coverPath = `covers-${bookId}.webp`;
                break;
            } catch {
                // 继续尝试
            }
        }
    }
    const imageInfo = sanitizeValue(extra.imageInfo || (await extractCoverDescription(bookId)));
    const published = formatDate(config?.published || '');
    const year = Number(String(config?.published || '').slice(0, 4));
    const rule = year >= 2024 ? 'DND5E，2024' : 'DND5E';
    const isPartnered = config?.booktype === '合作第三方';
    const author = sanitizeValue(extra.author || config?.author || '');
    const publisher = sanitizeValue(extra.publisher || (isPartnered ? config?.author || '' : '威世智'));
    const category = sanitizeValue(extra.category || (isPartnered ? '第三方出版' : '威世智第一方出版'));
    const url = sanitizeValue(config?.source === 'DnDBeyondDrops' ? '' : (extra.url || (isPartnered ? '' : defaultUrl(bookId, dataType))));

    const lines: string[] = [`{{出版物首页|${bookId}`];
    const push = (key: string, value: unknown) => {
        const text = sanitizeValue(value);
        if (text) lines.push(`|${key}=${text}`);
    };
    push('中文名', nameZh);
    push('英文名', nameEn);
    if (coverPath) push('图像', `[[File:${coverPath}]]`);
    push('图像信息', imageInfo);
    push('常用缩写', extra.abbr || bookId);
    push('规则', rule);
    push('作者', author);
    push('出版社', publisher);
    push('出版日期', published);
    push('类别', category);
    push('国际标准书号10', extra.isbn10);
    push('国际标准书号13', extra.isbn13);
    push('网址', url);
    push('翻译来源', config?.translator);
    push('常用中文昵称', config?.id_zh);
    lines.push('}}');
    return lines.join('\n') + '\n';
};
