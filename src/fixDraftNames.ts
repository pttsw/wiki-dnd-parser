import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 精校：把「在 output 里找不到」的目录节点，按 5etools 的章节/条目名修正。
 * 候选来源：
 *   - output/{book,adventure}/<id>/ 的章节
 *   - output/<图鉴目录>/<id>/ 的条目
 *   - output/contents/<book|adventure>/<id>.json 里更深层的目录节点
 * 先按 0.6 阈值匹配，再按 0.45 放宽一轮，仍未命中的改为 leastname 占位符。
 */

const DRAFT_DIR = path.join('config', 'contents', '测试');

const STRUCTURAL_TYPES = new Set(['text', 'chapter', 'appendix', 'credits', 'cover']);
const VALID_TYPES = new Set([
    'text', 'chapter', 'appendix', 'credits', 'cover', 'leastname',
    'bestiary', 'class', 'race', 'background', 'feat', 'item', 'spell',
    'reward', 'cultsboon', 'object', 'vehicle', 'bastion', 'psionic',
]);
const TYPE_DIRS: Record<string, string> = {
    bestiary: 'bestiary',
    spell: 'spell',
    item: 'item',
    class: 'class',
    race: 'race',
    background: 'background',
    feat: 'feat',
    vehicle: 'vehicle',
    object: 'object',
    cultsboon: 'boon',
    reward: 'reward',
    bastion: 'bastion',
    psionic: 'psionic',
};

const norm = (value: unknown): string =>
    String(value ?? '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/[\s\u3000]/g, '')
        .replace(/[，。、；：！？,.;:!?\-—_~·"'“”‘’*()\[\]【】《》<>]/g, '')
        .replace(/[A-Z]/g, (c) => c.toLowerCase());

const bigrams = (text: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < text.length - 1; i++) {
        const gram = text.slice(i, i + 2);
        map.set(gram, (map.get(gram) || 0) + 1);
    }
    return map;
};

const similarity = (a: string, b: string): number => {
    const na = norm(a);
    const nb = norm(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na))) return 0.8;
    const ga = bigrams(na);
    const gb = bigrams(nb);
    let overlap = 0;
    let total = 0;
    for (const [gram, count] of ga) {
        total += count;
        overlap += Math.min(count, gb.get(gram) || 0);
    }
    for (const count of gb.values()) total += count;
    return total > 0 ? (2 * overlap) / total : 0;
};

interface Candidate {
    type: string;
    kind: 'section' | 'entity' | 'contents';
    zh: string;
    en: string;
    id: string;
}

const mapType = (value: unknown): string => {
    const type = String(value || 'text').toLowerCase();
    if (VALID_TYPES.has(type)) return type;
    return 'text';
};

const loadBookCandidates = async (bookId: string): Promise<Candidate[]> => {
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    const push = (candidate: Candidate) => {
        const key = `${norm(candidate.zh)}|${norm(candidate.en)}|${candidate.type}|${candidate.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push(candidate);
    };

    for (const kind of ['book', 'adventure']) {
        const dir = path.join('output', kind, bookId);
        let files: string[];
        try {
            files = await fs.readdir(dir);
        } catch {
            continue;
        }
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
                const dn = data?.displayName || {};
                push({ type: 'text', kind: 'section', zh: dn.zh || '', en: dn.en || '', id: data?.textid || '' });
            } catch {
                // ignore
            }
        }
        break;
    }

    for (const [type, dirName] of Object.entries(TYPE_DIRS)) {
        const dir = path.join('output', dirName, bookId);
        let files: string[];
        try {
            files = await fs.readdir(dir);
        } catch {
            continue;
        }
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
                const dn = data?.displayName || {};
                push({ type, kind: 'entity', zh: dn.zh || '', en: dn.en || '', id: '' });
            } catch {
                // ignore
            }
        }
    }

    return candidates;
};

const main = async (): Promise<void> => {
    const files = (await fs.readdir(DRAFT_DIR)).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
    const report: any = { books: [], totalRenamed: 0, totalPlaceholder: 0, totalStillMissing: 0 };
    const THRESHOLDS = [0.6, 0.45];

    for (const file of files.sort()) {
        let data: any;
        try {
            data = JSON.parse(await fs.readFile(path.join(DRAFT_DIR, file), 'utf-8'));
        } catch {
            continue;
        }
        const bookId = String(data.id || '');
        const candidates = await loadBookCandidates(bookId);
        if (candidates.length === 0) {
            report.books.push({ id: bookId, error: 'output 中没有该出版物', renamed: 0, placeholder: 0 });
            continue;
        }
        const exact = new Set<string>();
        for (const c of candidates) {
            if (c.zh) exact.add(norm(c.zh));
            if (c.en) exact.add(norm(c.en));
        }

        const pending: any[] = [];
        let typeAdjusted = 0;
        const collect = (items: any[]) => {
            for (const item of items || []) {
                const type = item?.ordinal?.type || 'text';
                if (type === 'leastname' || item?.alonepage === false) {
                    collect(item.headers || []);
                    continue;
                }
                const name = norm(item?.displayName?.zh || '') || norm(item?.displayName?.en || '');
                if (name && exact.has(name)) {
                    // 名字存在，但类型可能不对（例如把物品页当成 text）：按实际页面类型修正
                    const matched = candidates.find((c) => norm(c.zh) === name || norm(c.en) === name);
                    if (matched) {
                        if (matched.kind === 'entity' && item.ordinal?.type !== matched.type) {
                            item.ordinal = { ...(item.ordinal || {}), type: matched.type };
                            typeAdjusted++;
                        } else if (matched.kind === 'section' && !STRUCTURAL_TYPES.has(item.ordinal?.type || 'text')) {
                            item.ordinal = { ...(item.ordinal || {}), type: 'text' };
                            if (matched.id) item.id = matched.id;
                            typeAdjusted++;
                        }
                    }
                    collect(item.headers || []);
                    continue;
                }
                pending.push(item);
                collect(item.headers || []);
            }
        };
        collect(data.contents || []);

        let renamed = 0;
        const changes: any[] = [];
        const still: any[] = [];

        for (const threshold of THRESHOLDS) {
            if (pending.length === 0) break;
            for (let i = pending.length - 1; i >= 0; i--) {
                const item = pending[i];
                const type = item?.ordinal?.type || 'text';
                const zh = item?.displayName?.zh || '';
                const en = item?.displayName?.en || '';
                const isStructural = STRUCTURAL_TYPES.has(type);

                let best: { candidate: Candidate; score: number } | null = null;
                for (const candidate of candidates) {
                    const candidateStructural = STRUCTURAL_TYPES.has(candidate.type) || candidate.kind === 'section';
                    if (isStructural && !candidateStructural) continue;
                    if (!isStructural && candidate.type !== type) continue;
                    const score = Math.max(
                        similarity(zh, candidate.zh),
                        similarity(en, candidate.en),
                        similarity(zh, candidate.en),
                        similarity(en, candidate.zh)
                    );
                    if (!best || score > best.score) best = { candidate, score };
                }
                if (!best || best.score < threshold) continue;

                const candidate = best.candidate;
                if (!item.displayName) item.displayName = { zh: '', en: '' };
                if (candidate.zh) item.displayName.zh = candidate.zh;
                if (candidate.en) item.displayName.en = candidate.en;
                if (candidate.kind === 'section') {
                    if (!STRUCTURAL_TYPES.has(type)) item.ordinal = { ...(item.ordinal || {}), type: 'text' };
                    item.id = candidate.id || item.id || '';
                } else {
                    item.ordinal = { ...(item.ordinal || {}), type: candidate.type === 'contents' ? 'text' : candidate.type };
                    if (candidate.id) item.id = candidate.id;
                }
                renamed++;
                if (changes.length < 25) changes.push({ from: zh || en, to: candidate.zh || candidate.en, threshold, score: Number(best.score.toFixed(2)) });
                pending.splice(i, 1);
            }
        }

        // 剩余节点：保留占位符
        for (const item of pending) {
            item.ordinal = { ...(item.ordinal || {}), type: 'leastname' };
            item.alonepage = true;
            report.totalPlaceholder++;
            if (still.length < 25) still.push(item.displayName?.zh || item.displayName?.en || '');
        }

        report.totalRenamed += renamed;
        report.totalStillMissing += pending.length;
        if (renamed > 0 || pending.length > 0 || typeAdjusted > 0) {
            await fs.writeFile(path.join(DRAFT_DIR, file), JSON.stringify(data, null, 4) + '\n', 'utf-8');
        }
        report.books.push({ id: bookId, title: data.displayName?.zh || '', renamed, typeAdjusted, placeholder: pending.length, changes, still });
    }

    await fs.writeFile(path.join(DRAFT_DIR, '_命名校正.json'), JSON.stringify(report, null, 4) + '\n', 'utf-8');
    console.log(`[fixDraftNames] 改名 ${report.totalRenamed} 个，转占位符 ${report.totalPlaceholder} 个`);
    for (const book of report.books.filter((b: any) => b.renamed > 0 || b.placeholder > 0).sort((a: any, b: any) => b.renamed - a.renamed).slice(0, 15)) {
        console.log(`  ${book.id}: 改名 ${book.renamed}，占位 ${book.placeholder}`);
    }
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
