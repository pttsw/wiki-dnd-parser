/**
 * 运行环境初始化（必须最先加载）。
 *
 * Node 的 libuv 线程池默认只有 4 个线程，脚本里有大量小文件读写（数万个 JSON），
 * 4 个线程会把并发 I/O 串行化，导致整体耗时被拉长。
 * UV_THREADPOOL_SIZE 只有在首次使用线程池之前设置才会生效，因此放在模块导入的第一位。
 */
if (!process.env.UV_THREADPOOL_SIZE) {
    process.env.UV_THREADPOOL_SIZE = '64';
}

export {};
