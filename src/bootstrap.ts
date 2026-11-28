/**
 * 运行环境初始化（必须最先加载）。
 *
 * 1) 路径锚定：脚本内所有相对路径（./input、./output、config/... 等）都以项目根为基准。
 *    这里把工作目录切到项目根，这样无论从哪个目录启动（npm run 还是 node/tsx 直接调用），
 *    读写位置都一致，不需要任何写死的绝对路径，也不会因为 cwd 不同而找不到数据。
 *
 * 2) 线程池：libuv 默认只有 4 个线程，脚本里有大量小文件读写（数万个 JSON），
 *    4 个线程会把并发 I/O 串行化。UV_THREADPOOL_SIZE 必须在首次使用线程池之前设置。
 */
import path from 'path';
import { PROJECT_ROOT } from './paths.js';

if (!process.env.UV_THREADPOOL_SIZE) {
    process.env.UV_THREADPOOL_SIZE = '64';
}

try {
    if (path.resolve(process.cwd()) !== PROJECT_ROOT) {
        process.chdir(PROJECT_ROOT);
    }
} catch {
    // 切换失败时保持原工作目录（后续路径仍会以项目根为基准解析）
}

export {};
