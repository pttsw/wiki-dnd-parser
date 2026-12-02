import fs from 'fs/promises';
import path from 'path';

/**
 * 通过 Open Library 查询出版物 ISBN，写入 config/book-extra.json。
 * 用法：node scripts/fetch-isbn-openlibrary.mjs
 */

const CONFIG_DIR = 'config/contents';
const EXTRA_PATH = 'config/book-extra.json';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getJson = async (url) => {
    const response = await fetch(url, { headers: { 'User-Agent': 'wiki-dnd-parser/1.0 (isbn lookup)' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

const digits = (s) => String(s || '').replace(/[^0-9Xx]/g, '').toUpperCase();

const validIsbn13 = (isbn) => {
    if (isbn.length !== 13 || !/^97[89]/.test(isbn)) return false;
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(isbn[i]) * (i % 2 === 0 ? 1 : 3);
    return sum % 10 === 0;
};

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

const isbn10To13 = (isbn10) => {
    const core = `978${isbn10.slice(0, 9)}`;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
    return `${core}${(10 - (sum % 10)) % 10}`;
};

const isbn13To10 = (isbn13) => {
    if (!isbn13.startsWith('978')) return '';
    const core = isbn13.slice(3, 12);
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += (10 - i) * Number(core[i]);
    const remainder = (11 - (sum % 11)) % 11;
    return `${core}${remainder === 10 ? 'X' : remainder}`;
};

const yearOf = (date) => {
    const match = String(date || '').match(/(19|20)\d{2}/);
    return match ? Number(match[0]) : 0;
};

const WOTC_PREFIXES = ['97807869', '97819848', '97817373', '97819456'];
const isWotc = (isbn13) => WOTC_PREFIXES.some((prefix) => isbn13.startsWith(prefix));

const pickIsbns = (values) => {
    const isbn13s = [];
    const isbn10s = [];
    for (const raw of values) {
        const value = digits(raw);
        if (value.length === 13 && validIsbn13(value)) isbn13s.push(value);
        if (value.length === 10 && validIsbn10(value)) isbn10s.push(value);
    }
    const unique13 = [...new Set(isbn13s)].filter(isWotc);
    const unique10 = [...new Set(isbn10s)].filter((isbn) => ['07869', '19848', '17373', '19456', '078691'].some((prefix) => isbn.startsWith(prefix)));
    let isbn13 = unique13[0] || (unique10[0] ? isbn10To13(unique10[0]) : '');
    if (isbn13 && !isWotc(isbn13)) isbn13 = '';
    const isbn10 = unique10[0] || (isbn13 ? isbn13To10(isbn13) : '');
    return { isbn13, isbn10 };
};

const loadBooks = async () => {
    const books = [];
    for (const file of await fs.readdir(CONFIG_DIR)) {
        if (!file.endsWith('.json')) continue;
        try {
            const data = JSON.parse(await fs.readFile(path.join(CONFIG_DIR, file), 'utf-8'));
            const nameEn = data?.displayName?.en || '';
            if (data?.id && nameEn) {
                books.push({
                    id: data.id,
                    nameEn,
                    year: yearOf(data.published),
                    published: data.published || '',
                });
            }
        } catch {
            // ignore
        }
    }
    return books;
};

const searchOpenLibrary = async (book) => {
    const base = book.nameEn.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    const query = base;
    const url = `https://openlibrary.org/search.json?limit=5&fields=key,title,first_publish_year,isbn&q=${encodeURIComponent(query)}`;
    const data = await getJson(url);
    const docs = data?.docs || [];
    if (docs.length === 0) return null;
    const target = norm(base);
    const ranked = docs
        .map((doc) => {
            const title = norm(doc.title);
            let score = 0;
            if (title === target) score += 100;
            else if (title.includes(target) || target.includes(title)) score += 60;
            const docYear = Number(doc.first_publish_year || 0);
            if (book.year && docYear === book.year) score += 40;
            else if (book.year && Math.abs(docYear - book.year) <= 1) score += 20;
            else if (book.year && docYear && Math.abs(docYear - book.year) > 2) score -= 100;
            return { doc, score };
        })
        .sort((a, b) => b.score - a.score);
    return ranked[0].score >= 40 ? ranked[0].doc : null;
};

const editionsOf = async (doc, book) => {
    const key = String(doc?.key || '').replace('/works/', '');
    if (!key) return [];
    try {
        const data = await getJson(`https://openlibrary.org/works/${key}/editions.json?limit=100`);
        return data?.entries || [];
    } catch {
        return [];
    }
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
        if (extra[book.id]?.isbn13) {
            results.push({ id: book.id, status: 'cached', isbn13: extra[book.id].isbn13, isbn10: extra[book.id].isbn10 || '' });
            continue;
        }
        try {
            const doc = await searchOpenLibrary(book);
            if (!doc) {
                results.push({ id: book.id, status: 'no-doc' });
                await sleep(300);
                continue;
            }
            const editions = await editionsOf(doc, book);
            let chosen = null;
            if (book.year) {
                chosen = editions.find((edition) => {
                    const year = yearOf(edition.publish_date);
                    return year === book.year && (edition.isbn_13?.length || edition.isbn_10?.length);
                });
                if (!chosen) {
                    chosen = editions.find((edition) => {
                        const year = yearOf(edition.publish_date);
                        return year && Math.abs(year - book.year) <= 1 && (edition.isbn_13?.length || edition.isbn_10?.length);
                    });
                }
            }
            const values = chosen
                ? [...(chosen.isbn_13 || []), ...(chosen.isbn_10 || [])]
                : (doc.isbn || []);
            const picked = pickIsbns(values);
            if (picked.isbn13 || picked.isbn10) {
                extra[book.id] = {
                    ...(extra[book.id] || {}),
                    ...(picked.isbn10 ? { isbn10: picked.isbn10 } : {}),
                    ...(picked.isbn13 ? { isbn13: picked.isbn13 } : {}),
                };
                results.push({ id: book.id, status: 'ok', title: doc.title, isbn13: picked.isbn13, isbn10: picked.isbn10 });
            } else {
                results.push({ id: book.id, status: 'no-isbn', title: doc.title });
            }
        } catch (error) {
            results.push({ id: book.id, status: 'error', error: error.message });
        }
        await sleep(300);
    }

    await fs.writeFile(EXTRA_PATH, JSON.stringify(extra, null, 2) + '\n', 'utf-8');
    const counts = results.reduce((acc, item) => {
        acc[item.status] = (acc[item.status] || 0) + 1;
        return acc;
    }, {});
    console.log(`处理 ${books.length} 本`, counts);
    for (const item of results.filter((r) => r.status === 'ok')) {
        console.log(`  ${item.id}: ${item.isbn13 || ''} ${item.isbn10 || ''} (${item.title || ''})`);
    }
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
