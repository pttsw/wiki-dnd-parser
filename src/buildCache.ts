import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

// Windows 目录枚举已包含大小和时间，逐文件 lstat 会额外打开几十万个句柄。
// 通过环境变量传递目录名，文件名不参与命令拼接。
async function windowsEntries(roots: string[]) {
    const script = `
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        foreach ($root in ($env:DND_ROOTS | ConvertFrom-Json)) {
            $dir = [IO.DirectoryInfo]::new([IO.Path]::GetFullPath($root))
            foreach ($file in $dir.EnumerateFiles('*', 'AllDirectories')) {
                [Console]::WriteLine($file.FullName + '|' + $file.Length + '|' + $file.LastWriteTimeUtc.Ticks + '|' + $file.CreationTimeUtc.Ticks)
            }
        }`;
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, maxBuffer: 128 * 1024 * 1024,
        env: { ...process.env, DND_ROOTS: JSON.stringify(roots) },
    });
    return stdout.trimEnd().split(/\r?\n/);
}

export async function fingerprint(roots: string[], excluded: string[] = []) {
    const entries: string[] = [];
    async function visit(name: string): Promise<void> {
        const stat = await fs.lstat(name, { bigint: true });
        if (stat.isSymbolicLink()) throw new Error('无法缓存符号链接 ' + name);
        if (stat.isDirectory()) {
            for (const child of await fs.readdir(name)) await visit(path.join(name, child));
        } else {
            entries.push([name, stat.size, stat.mtimeNs, stat.ctimeNs].join('|'));
        }
    }
    const absolute = roots.map(root => path.resolve(root));
    const files = process.platform === 'win32' ? await windowsEntries(absolute) : entries;
    if (process.platform !== 'win32') for (const root of absolute) await visit(root);
    const skip = new Set(excluded.map(file => path.resolve(file)));
    const hash = createHash('sha256').update(process.version);
    for (const entry of files.sort()) {
        if (!skip.has(entry.split('|', 1)[0])) hash.update(entry).update('\0');
    }
    return hash.digest('hex');
}
