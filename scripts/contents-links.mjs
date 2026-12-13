#!/usr/bin/env node
/**
 * 目录链接预演器（只读）
 *
 * 按 wiki 端 Module:Book 的规则，把 config/contents/<id>.json 里每个节点
 * 会生成的链接算出来，方便校对时对照「灰链 → 应该指向哪里」。
 *
 * Module:Book 关键规则（2026-12，Processgroup_list）：
 *   1. ordinal.type = leastname        → 不生成链接，只显示文字
 *   2. header.source 非空               → 当前模块只返回 source 一个值（见下方 ⚠）
 *   3. alonepage = true
 *        - type = credits              → 空链接
 *        - type ∈ 图鉴类型              → 类别/书名/条目名（先剥掉父路径开头的一层类别前缀）
 *        - 其它（chapter/appendix/text…）→ 父路径/条目名
 *   4. alonepage = false               → 父路径#条目名（锚点）
 *   章节/附录的条目名先加「第X章：」「附录X：」（中文数字；0 不加）。
 *   ⚠ 图鉴类型的书名取法 2026-12-13 已在 Module:Book 修正（不再出现「职业/职业/xxx」）；
 *     若 wiki 上仍是旧模块，子职实际会指向 职业/职业/<子职>（灰链），以线上为准。
 *
 * 用法：
 *   node scripts/contents-links.mjs XPHB
 *   node scripts/contents-links.mjs XPHB --json > xphb-links.json
 *   node scripts/contents-links.mjs XPHB --titles     # 只输出链接目标，供 API 批量查存在性
 *   node scripts/contents-links.mjs --list            # 列出所有可用 id
 *   node scripts/contents-links.mjs XPHB --suspect    # 只输出带标记的可疑行
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONTENTS_DIR = path.join(ROOT, 'config', 'contents');

const PAGETYPE = {
	bestiary: '怪物',
	class: '职业',
	race: '种族',
	background: '背景',
	feat: '专长',
	item: '物品',
	spell: '法术',
	reward: '奖励',
	cultsboon: '恩赐',
	object: '物件',
	vehicle: '载具',
	bastion: '据点',
	psionic: '破解奥秘',
};

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

function chineseNumber(n) {
	// Module:Book 的 NumberToChinese 从 1 开始；0 / 非整数不加前缀
	const num = Number(n);
	if (!Number.isInteger(num) || num < 1) return '';
	if (num <= 10) return CN_NUM[num];
	if (num < 20) return '十' + CN_NUM[num - 10];
	if (num < 100) {
		const tens = Math.floor(num / 10);
		const ones = num % 10;
		return CN_NUM[tens] + '十' + (ones ? CN_NUM[ones] : '');
	}
	return String(num);
}

function ordinalPrefix(type, identifier) {
	if (type === 'chapter') {
		const cn = chineseNumber(identifier);
		return cn ? `第${cn}章：` : '';
	}
	if (type === 'appendix') {
		if (identifier === '' || identifier == null) return '附录：';
		return `附录${identifier}：`;
	}
	return '';
}

function resolveLink(node, superior) {
	const type = node?.ordinal?.type || 'text';
	const identifier = node?.ordinal?.identifier ?? '';
	const rawName = node?.displayName?.zh || node?.displayName?.en || '';
	const pageName = ordinalPrefix(type, identifier) + rawName;
	const source = node?.source || '';
	const alonepage = node?.alonepage === true;

	if (type === 'leastname') {
		const placesrc = superior ? `${superior}/${pageName}` : pageName;
		return { link: null, kind: 'leastname', pageName, childSuperior: placesrc };
	}
	if (source) {
		return { link: source, kind: 'source', pageName, childSuperior: '' };
	}
	if (alonepage) {
		if (type === 'credits') return { link: '', kind: 'credits', pageName, childSuperior: '' };
		const safe = pageName.replaceAll('/', '-');
		if (PAGETYPE[type]) {
			// 父路径可能已经是「职业/书名/职业名」这种带类别前缀的链接，先剥一层再取书名
			let superiorPath = String(superior || '');
			for (const cat of Object.values(PAGETYPE)) {
				const prefix = cat + '/';
				if (superiorPath.startsWith(prefix)) {
					superiorPath = superiorPath.slice(prefix.length);
					break;
				}
			}
			const bookName = superiorPath.split('/')[0] || '';
			const link = `${PAGETYPE[type]}/${bookName}/${safe}`;
			return { link, kind: 'type', pageName, childSuperior: link };
		}
		const link = `${superior}/${safe}`;
		return { link, kind: 'page', pageName, childSuperior: link };
	}
	const link = `${superior}#${pageName}`;
	return { link, kind: 'anchor', pageName, childSuperior: link };
}

function marksFor(row, parentType) {
	const marks = [];
	if (row.creditsTrap) marks.push('Credits截断');
	if (!row.nameZh && !row.nameEn) marks.push('空名');
	if (row.link && row.link.includes('/职业/职业/')) marks.push('子职链接异常(职业/职业)');
	if (row.link && row.link.includes('/危害/危害')) marks.push('类别链接异常');
	if (parentType === 'class' && /^(法术|法术列表|法表|法术详述)$/.test(row.nameZh)) {
		marks.push('法表→法术列表/职业名');
	}
	if (
		parentType === 'class' &&
		/(选项|祈唤|风格|超魔法|奥义|战术|战斗风格|灵能|奇械)/.test(row.nameZh) &&
		!/^(法术|法术列表)$/.test(row.nameZh)
	) {
		marks.push('职业特性→职业能力选项');
	}
	if (row.type === 'class' && !row.id) marks.push('子职无 id');
	if (row.creditsTrap) marks.push('之后同级全丢');
	return marks;
}

function walk(contents, bookNameZh, out = [], depth = 0, superior = bookNameZh, parentType = null) {
	if (!Array.isArray(contents)) return out;
	for (const node of contents) {
		const r = resolveLink(node, superior);
		const type = node?.ordinal?.type || 'text';
		const row = {
			depth,
			type,
			identifier: node?.ordinal?.identifier ?? '',
			nameZh: node?.displayName?.zh || '',
			nameEn: node?.displayName?.en || '',
			alonepage: node?.alonepage === true,
			id: node?.id || '',
			source: node?.source || '',
			link: r.link,
			kind: r.kind,
			parentType,
			creditsTrap: (node?.displayName?.en || '') === 'Credits',
			hasChildren: Array.isArray(node?.headers) && node.headers.length > 0,
		};
		row.marks = marksFor(row, parentType);
		out.push(row);
		if (Array.isArray(node?.headers) && node.headers.length > 0) {
			walk(node.headers, bookNameZh, out, depth + 1, r.childSuperior, type);
		}
	}
	return out;
}

function loadBooks() {
	return fs
		.readdirSync(CONTENTS_DIR)
		.filter((f) => f.endsWith('.json'))
		.map((f) => f.replace(/\.json$/, ''))
		.sort();
}

function main() {
	const args = process.argv.slice(2);
	const flags = new Set(args.filter((a) => a.startsWith('--')));
	const id = args.find((a) => !a.startsWith('--'));

	if (flags.has('--list') || !id) {
		console.log(loadBooks().join('\n'));
		return;
	}

	const book = JSON.parse(fs.readFileSync(path.join(CONTENTS_DIR, `${id}.json`), 'utf8'));
	const bookNameZh = book?.displayName?.zh || id;
	const rows = walk(book.contents, bookNameZh);

	if (flags.has('--titles')) {
		const set = new Set();
		for (const r of rows) if (r.link) set.add(r.link);
		console.log([...set].join('\n'));
		return;
	}

	if (flags.has('--json')) {
		console.log(JSON.stringify({ id, bookNameZh, nodes: rows }, null, 2));
		return;
	}

	const shown = flags.has('--suspect') ? rows.filter((r) => r.marks.length > 0) : rows;
	const pad = (s, n) => String(s ?? '').padEnd(n, ' ');
	console.log(`# ${id} ${bookNameZh}  节点 ${rows.length}，可疑 ${rows.filter((r) => r.marks.length).length}\n`);
	console.log(pad('深度', 5) + pad('类型', 10) + pad('名称', 26) + pad('link 目标', 54) + '标记');
	console.log('-'.repeat(130));
	for (const r of shown) {
		console.log(
			pad(r.depth, 5) +
				pad(r.type, 10) +
				pad((r.nameZh || r.nameEn).slice(0, 24), 26) +
				pad(r.link ?? '(文字)', 54) +
				r.marks.join('；')
		);
	}
}

main();
