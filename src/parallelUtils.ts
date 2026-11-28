import { promises as fs } from 'fs';

export interface ParallelTask<T> {
    id: string;
    fn: () => Promise<T>;
}

export async function runParallel<T>(
    tasks: ParallelTask<T>[],
    concurrency: number = 4
): Promise<Array<{ id: string; result: T; error?: Error }>> {
    // 按索引写入结果，保证返回顺序与任务顺序一致。
    // 旧实现用 running.indexOf(running[running.length - 1]) 移除已完成的 Promise，
    // 会移除错误的项，导致并发度失控。
    const results: Array<{ id: string; result: T; error?: Error }> = new Array(tasks.length);
    const workerCount = Math.max(1, Math.min(concurrency, tasks.length));
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
        while (true) {
            const index = nextIndex++;
            if (index >= tasks.length) return;
            const task = tasks[index];
            try {
                results[index] = { id: task.id, result: await task.fn() };
            } catch (error) {
                results[index] = { id: task.id, result: null as any, error: error as Error };
                console.warn(`[Parallel] Task ${task.id} failed:`, error);
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}

/**
 * 以固定并发度运行一组无返回值任务。
 * 用于把「逐个 await 写文件」改为批量并发写，显著减少小文件 I/O 的串行等待。
 */
export async function runWithConcurrency(
    tasks: Array<() => Promise<void>>,
    concurrency: number = 16
): Promise<void> {
    if (tasks.length === 0) return;
    const workerCount = Math.max(1, Math.min(concurrency, tasks.length));
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
        while (true) {
            const index = nextIndex++;
            if (index >= tasks.length) return;
            await tasks[index]();
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

export async function readJsonFilesParallel<T>(filePaths: string[]): Promise<Array<{ path: string; data: T; error?: Error }>> {
    const tasks: ParallelTask<{ path: string; data: T }>[] = filePaths.map(path => ({
        id: path,
        fn: async () => {
            const content = await fs.readFile(path, 'utf-8');
            if (content.charCodeAt(0) === 0xFEFF) {
                return { path, data: JSON.parse(content.slice(1)) as T };
            }
            return { path, data: JSON.parse(content) as T };
        }
    }));

    const results = await runParallel(tasks, 8);
    return results.map(r => ({
        path: r.id,
        data: r.result?.data as T,
        error: r.error
    }));
}

export async function writeJsonFilesParallel(
    files: Array<{ path: string; data: any }>
): Promise<void> {
    const tasks: ParallelTask<void>[] = files.map(f => ({
        id: f.path,
        fn: async () => {
            const dir = require('path').dirname(f.path);
            await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(f.path, JSON.stringify(f.data, null, 2), 'utf-8');
        }
    }));

    await runParallel(tasks, 8);
}
