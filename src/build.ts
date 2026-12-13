import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import { fingerprint } from './buildCache.js';

const [mode, ...args] = process.argv.slice(2);
if (mode !== 'start' && mode !== 'page') throw new Error('Expected start or page');
const page = mode === 'page';
const cache = 'node_modules/.cache/wiki-dnd-parser';
const marker = cache + '/' + mode + '.json';
const tsx = createRequire(import.meta.url).resolve('tsx/cli');
const inputs = async () => JSON.stringify([
    await fingerprint(['src', 'config', 'input']),
    ...await Promise.all(['package.json', 'package-lock.json', 'tsconfig.json'].map(file => fs.readFile(file, 'utf8'))),
]);
const outputs = () => page
    ? fingerprint(['output', 'output_page'])
    : fingerprint(['output'], ['output/_json-page-wiki.json', 'output/json-page.json']);

async function build() {
    const start = Date.now();
    const previous = await fs.readFile(marker, 'utf8').then(JSON.parse).catch(() => null);
    const before = await inputs().catch(() => null);
    if (!args.length && before && previous?.inputs === before && previous.outputs === await outputs().catch(() => null)) {
        console.log(`[${mode}] 输入和输出均未变化，复用上次结果，用时 ${((Date.now()-start)/1000).toFixed(2)}s`);
        return;
    }
    await fs.rm(marker, { force: true });
    const forwarded = args.filter(arg => arg !== '--force');
    const flags = page ? ['--page', '--all-pages'] : forwarded;
    const result = spawnSync(process.execPath, [tsx, 'src/prepareData.ts', ...flags], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        return;
    }
    if (before && !forwarded.length) {
        try {
            const output = await outputs();
            if (before !== await inputs()) return;
            await fs.mkdir(cache, { recursive: true });
            await fs.writeFile(marker, JSON.stringify({ inputs: before, outputs: output }));
        } catch (error) {
            console.warn('无法保存构建缓存', error);
        }
    }
}
await build();
