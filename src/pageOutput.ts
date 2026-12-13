import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runWithConcurrency } from './parallelUtils.js';

// 只有完整 page 流程才持有整个输出目录。单独调用生成器时仍只写自己的文件。
function fileKey(file: string) {
    const normalized = path.normalize(file);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
const oldFiles = new Map<string, string>();
const oldDirs: string[] = [];
const redirects = new Map<string, boolean>();
let active = false;

export async function beginPages() {
    await fs.mkdir('output_page', { recursive: true });
    async function scan(dir: string) {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) throw new Error('输出目录包含符号链接 ' + file);
            if (entry.isDirectory()) {
                await scan(file);
                oldDirs.push(file);
            } else oldFiles.set(fileKey(file), file);
        }
    }
    if ((await fs.lstat('output_page')).isSymbolicLink()) throw new Error('output_page 是符号链接');
    await scan('output_page');
    active = true;
}

export function isBuildingPages() {
    return active;
}

export function isCurrentContent(file: string) {
    return redirects.get(fileKey(file)) === false;
}

export async function writePage(file: string, text: string) {
    if (active) {
        const key = fileKey(file);
        redirects.set(key, /^(#重定向|#redirect)/i.test(text.trimStart()));
        if (oldFiles.delete(key) && await fs.readFile(file, 'utf8') === text) return;
    }
    await fs.writeFile(file, text, 'utf8');
}

export async function finishPages() {
    await runWithConcurrency([...oldFiles.values()].map(file => () => fs.rm(file, { force: true })), 32);
    for (const dir of oldDirs) {
        try {
            await fs.rmdir(dir);
        } catch (err: any) {
            if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(err.code)) throw err;
        }
    }
    active = false;
}
