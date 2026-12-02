import fs from 'fs/promises';
import path from 'path';

/**
 * 从英文维基百科抓取各出版物的 ISBN，写入 config/book-extra.json。
 * 用法：node scripts/fetch-isbn.mjs
 */

const CONFIG_DIR = 'config/contents';
const EXTRA_PATH = 'config/book-extra.json';
const API = 'https://en.wikipedia.org/w/api.php';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');

const bigrams = (text) => {
    const map = new Map();
    for (let i = 0; i < text.length - 1; i++) {
        const gram = text.slice(i, i + 2);
        map.set(gram, (map.get(gram) || 0) + 1);
    }
    return map;
};

const similarity = (a, b) => {
    const na = norm(a);
    const nb = norm(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.includes(nb) || nb.includes(na)) return 0.85;
    const ga = bigrams(na);
    const gb = bigrams(nb);
    let overlap = 0;
    let total = 0;
    for (const [gram, count] of ga) { total += count; overlap += Math.min(count, gb.get(gram) || 0); }
    for (const count of gb.values()) total += count;
    return total > 0 ? (2 * overlap) / total : 0;
};

const fetchJson = async (url) => {
    const response = await fetch(url, { headers: { 'User-Agent': 'wiki-dnd-parser/1.0 (isbn lookup)' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
};

const wikiPageContent = async (title) => {
    const url = `${API}?action=query&format=json&formatversion=2&redirects=1&prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent(title)}`;
    const data = await fetchJson(url);
    const page = data?.query?.pages?.[0];
    if (!page || page.missing) return null;
    return { title: page.title, content: page.revisions?.[0]?.slots?.main?.content || '' };
};

const wikiSearch = async (query) => {
    const url = `${API}?action=query&format=json&formatversion=2&list=search&srlimit=5&srsearch=${encodeURIComponent(query)}`;
    const data = await fetchJson(url);
    return (data?.query?.search || []).map((item) => item.title);
};

const digitize = (s) => String(s || '').replace(/[^0-9Xx]/g, '').toUpperCase();

const validIsbn10 = (isbn) => {
    if (isbn.length !== 10) return false;
    let sum = 0;
    for (let i = 0; i < 10; i++) {
        const ch = isbn[i];
        const value = ch === 'X' ? 10 : Number(ch);
        if (Number.isNaN(value)) return false;
        sum += (10 - i) * value;
    }
    return sum % 11 === 0;
};

const validIsbn13 = (isbn) => {
    if (isbn.length !== 13 || !/^97[89]/.test(isbn)) return false;
    let sum = 0;
    for (let i = 0; i < 13; i++) {
        const value = Number(isbn[i]);
        if (Number.isNaN(value)) return false;
        sum += value * (i % 2 === 0 ? 1 : 3);
    }
    return sum % 10 === 0;
};

const isbn10To13 = (isbn10) => {
    const core = `978${isbn10.slice(0, 9)}`;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
    const check = (10 - (sum % 10)) % 10;
    return `${core}${check}`;
};

const extractIsbns = (text) => {
    const found = new Set();
    const matches = String(text || '').match(/(?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx]/g) || [];
    for (const raw of matches) {
        const digits = digitize(raw);
        if (digits.length === 13 && validIsbn13(digits)) found.add(digits);
        if (digits.length === 10 && validIsbn10(digits)) found.add(digits);
    }
    return [...found];
};

const loadBooks = async () => {
    const books = [];
    for (const file of await fs.readdir(CONFIG_DIR)) {
        if (!file.endsWith('.json')) continue;
        try {
            const data = JSON.parse(await fs.readFile(path.join(CONFIG_DIR, file), 'utf-8'));
            const nameEn = data?.displayName?.en || '';
            if (data?.id && nameEn) books.push({ id: data.id, nameEn, nameZh: data?.displayName?.zh || '' });
        } catch {
            // ignore
        }
    }
    return books;
};

const main = async () => {
    const books = await loadBooks();
    let extra = {};
    try {
        extra = JSON.parse(await fs.readFile(EXTRA_PATH, 'utf-8'));
    } catch {
        extra = {};
    }

    const results = [];
    for (const book of books) {
        if (extra[book.id]?.isbn13 && extra[book.id]?.isbn10) continue;
        const baseNames = [...new Set([
            book.nameEn,
            book.nameEn.replace(/\s*\([^)]*\)\s*/g, ' ').trim(),
            book.nameEn.replace(/:.*$/, '').trim(),
        ])].filter(Boolean);

        let page = null;
        for (const name of baseNames) {
            try {
                page = await wikiPageContent(name);
            } catch {
                page = null;
            }
            if (page) break;
        }
        if (!page) {
            try {
                const hits = await wikiSearch(`${baseNames[baseNames.length - 1]} Dungeons & Dragons book`);
                for (const title of hits) {
                    const candidate = await wikiPageContent(title);
                    if (!candidate) continue;
                    const score = Math.max(
                        similarity(candidate.title, book.nameEn),
                        ...baseNames.map((name) => similarity(candidate.title, name))
                    );
                    if (score >= 0.55) {
                        page = candidate;
                        break;
                    }
                }
            } catch {
                // ignore
            }
        }
        if (!page) {
            results.push({ id: book.id, nameEn: book.nameEn, status: 'no-page' });
            await sleep(250);
            continue;
        }

        const isbns = extractIsbns(page.content);
        let isbn13 = isbns.find((isbn) => isbn.length === 13) || '';
        let isbn10 = isbns.find((isbn) => isbn.length === 10) || '';
        if (!isbn13 && isbn10) isbn13 = isbn10To13(isbn10);
        if (!isbn10 && isbn13 && isbn13.startsWith('978')) {
            // 由 ISBN-13 反推 ISBN-10
            const core = isbn13.slice(3, 12);
            let sum = 0;
            for (let i = 0; i < 9; i++) sum += (10 - i) * Number(core[i]);
            const remainder = (11 - (sum % 11)) % 11;
            isbn10 = `${core}${remainder === 10 ? 'X' : remainder}`;
        }
        if (isbn13 || isbn10) {
            extra[book.id] = {
                ...(extra[book.id] || {}),
                ...(isbn10 ? { isbn10 } : {}),
                ...(isbn13 ? { isbn13 } : {}),
            };
            results.push({ id: book.id, nameEn: book.nameEn, page: page.title, isbn10, isbn13, status: 'ok' });
        } else {
            results.push({ id: book.id, nameEn: book.nameEn, page: page.title, status: 'no-isbn' });
        }
        await sleep(250);
    }

    await fs.writeFile(EXTRA_PATH, JSON.stringify(extra, null, 2) + '\n', 'utf-8');
    const ok = results.filter((r) => r.status === 'ok');
    console.log(`处理 ${books.length} 本，找到 ISBN ${ok.length} 本，未找到页面 ${results.filter((r) => r.status === 'no-page').length} 本，页面无 ISBN ${results.filter((r) => r.status === 'no-isbn').length} 本`);
    for (const item of ok) console.log(`  ${item.id}: ${item.isbn13 || item.isbn10} (${item.page})`);
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
