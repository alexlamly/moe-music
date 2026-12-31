/**
 * 歌曲下载服务。
 *
 * 设计要点（为什么这么做）：
 * 1. 下载在主进程做。渲染进程只能拿到 blob，几十 MB 的 FLAC 经 IPC 传回来再落盘既慢又容易把渲染进程内存顶爆；
 *    主进程用流式写文件，边下边写，内存占用恒定。
 * 2. 先写 .part 再改名。中途失败/取消不会留下一个看起来正常的半截音频文件。
 * 3. 下载记录由主进程独占维护（downloads.json）。前端不自己存一份，避免"页面看到的和实际文件不一致"。
 * 4. 音源 URL 有时效（几分钟），所以记录里只存文件信息，不存 URL。
 */
import { app, ipcMain, shell, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';

const TASKS = new Map();   // id -> { req, canceled }
let recordPath = null;
let getWindow = () => null;

const DEFAULT_FOLDER = 'moe';

function ensureReady() {
    if (!recordPath) recordPath = path.join(app.getPath('userData'), 'downloads.json');
}

export function getDownloadDir() {
    ensureReady();
    const storePath = path.join(app.getPath('userData'), 'download-config.json');
    try {
        const cfg = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
        if (cfg?.dir) {
            fs.mkdirSync(cfg.dir, { recursive: true });
            return cfg.dir;
        }
    } catch {
        // 首次运行没有配置文件，走默认目录
    }
    const dir = path.join(app.getPath('music'), DEFAULT_FOLDER);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function saveConfigDir(dir) {
    const storePath = path.join(app.getPath('userData'), 'download-config.json');
    const tmp = storePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ dir }), 'utf-8');
    fs.renameSync(tmp, storePath);
}

function readRecords() {
    ensureReady();
    try {
        const list = JSON.parse(fs.readFileSync(recordPath, 'utf-8'));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function writeRecords(list) {
    ensureReady();
    const tmp = recordPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf-8');
    fs.renameSync(tmp, recordPath);
}

function sanitize(name) {
    // Windows 文件名非法字符 + 结尾的空格与点都要清掉，否则写文件会失败
    return String(name || '')
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/[\r\n\t]/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim()
        .slice(0, 120) || '未命名';
}

function uniquePath(dir, base, ext) {
    let candidate = path.join(dir, `${base}.${ext}`);
    let i = 1;
    while (fs.existsSync(candidate)) {
        candidate = path.join(dir, `${base} (${i}).${ext}`);
        i += 1;
    }
    return candidate;
}

function requestStream(url, redirects = 0, task = null) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('重定向次数过多'));
        let parsed;
        try {
            parsed = new URL(url);
        } catch {
            return reject(new Error('下载地址无效'));
        }
        const client = parsed.protocol === 'https:' ? https : http;
        const req = client.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
                'Referer': 'https://www.kugou.com/'
            },
            timeout: 20000
        }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.resume();
                resolve(requestStream(new URL(res.headers.location, url).toString(), redirects + 1, task));
                return;
            }
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`服务器返回 ${res.statusCode}`));
                return;
            }
            resolve(res);
        });
        req.on('timeout', () => req.destroy(new Error('连接超时')));
        req.on('error', reject);
        if (task) task.req = req;
    });
}

function notify(channel, payload) {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// 开始下载：同步登记记录 + 立刻返回 { id }，真正的传输在后台跑。
// 之前是把整个 Promise 等到下载结束才 resolve，导致前端"已开始下载"提示要等几十秒、
// 期间下载按钮还被锁死。
function startDownload(payload) {
    const { url, name, artist, hash, quality, qualityLabel, ext } = payload || {};
    if (!url) return { error: '缺少下载地址' };

    let dir;
    try {
        dir = getDownloadDir();          // 目录不可写时给出明确错误，而不是抛到 IPC 外
    } catch (e) {
        return { error: `下载目录不可用：${e.message}` };
    }

    const extName = (ext || 'mp3').replace(/^\./, '').toLowerCase();
    const base = sanitize(artist ? `${artist} - ${name}` : name);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const filePath = uniquePath(dir, base, extName);
    const partPath = filePath + '.part';

    const record = {
        id,
        name: name || '',
        artist: artist || '',
        hash: hash || '',
        quality: quality || '',
        qualityLabel: qualityLabel || '',
        ext: extName,
        fileName: path.basename(filePath),
        filePath,
        size: 0,
        status: 'downloading',
        createdAt: Date.now()
    };
    const list = readRecords();
    list.unshift(record);
    writeRecords(list);

    // 一开始就登记任务，连接阶段也能被取消
    const task = { canceled: false, res: null, req: null, finish: null };
    TASKS.set(id, task);
    setImmediate(() => runDownloadTask({ id, task, url, filePath, partPath, record }));

    return { id, filePath, fileName: record.fileName };
}

function patchRecord(id, patch) {
    const l = readRecords();
    const idx = l.findIndex(x => x.id === id);
    if (idx < 0) return false;          // 记录已被删除
    l[idx] = { ...l[idx], ...patch };
    writeRecords(l);
    return true;
}

async function runDownloadTask({ id, task, url, filePath, partPath, record }) {
    let res;
    try {
        res = await requestStream(url, 0, task);
    } catch (e) {
        TASKS.delete(id);
        patchRecord(id, { status: 'failed', error: e.message });
        notify('download:error', { ...record, status: 'failed', error: e.message });
        return;
    }
    if (task.canceled) {
        TASKS.delete(id);
        try { res.destroy(); } catch { /* 已结束 */ }
        return;
    }

    const total = Number(res.headers['content-length'] || 0);
    const out = fs.createWriteStream(partPath);
    let received = 0;
    let lastTick = 0;
    task.res = res;

    let settled = false;
    const finish = (ok, message) => {
        if (settled) return;
        settled = true;
        TASKS.delete(id);

        // 无论如何先关写入流，否则 Windows 上文件句柄挂着，
        // unlink 只是标记删除，磁盘空间不会释放
        try { if (!out.closed) out.destroy(); } catch { /* ignore */ }

        let success = ok;
        if (success) {
            try {
                fs.renameSync(partPath, filePath);
            } catch (e) {
                success = false;
                message = `重命名失败：${e.message}`;
            }
        }

        if (success) {
            const exists = patchRecord(id, { status: 'done', size: received });
            if (!exists) {
                // 记录在下载期间被删掉了：不留无人认领的文件
                try { fs.unlinkSync(filePath); } catch { /* ignore */ }
                return;
            }
            notify('download:done', { ...record, status: 'done', size: received });
        } else {
            const status = message === 'canceled' ? 'canceled' : 'failed';
            patchRecord(id, { status, error: message, size: received });
            try { fs.unlinkSync(partPath); } catch { /* 可能本来就没建出来 */ }
            notify('download:error', { ...record, status, error: message });
        }
    };

    task.finish = finish;

    res.on('data', (chunk) => {
        if (task.canceled) {
            res.destroy();
            return;
        }
        received += chunk.length;
        const now = Date.now();
        if (now - lastTick > 250) {
            lastTick = now;
            notify('download:progress', { id, received, total });
        }
    });
    res.pipe(out);

    out.on('finish', () => finish(true, ''));
    out.on('error', (e) => finish(false, e.message));
    res.on('error', (e) => finish(false, e.message));
    res.on('aborted', () => finish(false, 'canceled'));
}

export function initDownloadService(windowGetter) {
    ensureReady();
    getWindow = windowGetter || (() => null);

    // 上次退出时还在下载的记录不可能继续，标记为中断，避免页面上一直显示"下载中"
    try {
        const list = readRecords();
        let changed = false;
        for (const r of list) {
            if (r.status === 'downloading') {
                r.status = 'interrupted';
                r.error = '应用退出导致中断';
                changed = true;
            }
        }
        if (changed) writeRecords(list);
    } catch (e) {
        console.error('[Download] 清理中断记录失败:', e);
    }

    ipcMain.handle('download:list', () => {
        const list = readRecords();
        return list.map(r => ({
            ...r,
            // 正在下载的记录文件还没落盘，不能据此判定"缺失"（否则会被"清理失效记录"误删）
            exists: r.status === 'downloading' ? true : fs.existsSync(r.filePath)
        }));
    });

    ipcMain.handle('download:start', (_e, payload) => startDownload(payload));

    ipcMain.on('download:cancel', (_e, id) => {
        const task = TASKS.get(id);
        if (!task) return;
        task.canceled = true;
        // 直接走收尾逻辑，别等 destroy 触发哪种事件（error/aborted 因环境而异）
        if (typeof task.finish === 'function') {
            task.finish(false, 'canceled');
        } else {
            // 还没进入写文件阶段（等待响应头），断请求即可，任务会在 runDownloadTask 里自行收尾
            try { task.req?.destroy(new Error('canceled')); } catch { /* ignore */ }
        }
        try { task.res?.destroy(); } catch { /* 已结束 */ }
    });

    ipcMain.handle('download:delete', (_e, id) => {
        const list = readRecords();
        const idx = list.findIndex(x => x.id === id);
        if (idx < 0) return { error: '记录不存在' };
        const rec = list[idx];
        try {
            if (rec.filePath && fs.existsSync(rec.filePath)) fs.unlinkSync(rec.filePath);
        } catch (e) {
            return { error: `文件删除失败：${e.message}` };
        }
        list.splice(idx, 1);
        writeRecords(list);
        return { success: true };
    });

    ipcMain.handle('download:open-folder', (_e, target) => {
        const dir = target && fs.existsSync(target) ? target : getDownloadDir();
        shell.openPath(fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : getDownloadDir());
        return { success: true };
    });

    ipcMain.handle('download:reveal', (_e, filePath) => {
        if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
        else shell.openPath(getDownloadDir());
        return { success: true };
    });

    ipcMain.handle('download:pick-dir', async () => {
        const result = await dialog.showOpenDialog(getWindow(), {
            title: '选择下载目录',
            defaultPath: getDownloadDir(),
            properties: ['openDirectory', 'createDirectory']
        });
        if (result.canceled || !result.filePaths?.length) return { canceled: true };
        const dir = result.filePaths[0];
        try {
            saveConfigDir(dir);
            return { success: true, dir };
        } catch (e) {
            return { error: e.message };
        }
    });

    ipcMain.handle('download:get-dir', () => getDownloadDir());

    ipcMain.handle('download:set-dir', async (_e, dir) => {
        if (!dir) return { error: '目录无效' };
        try {
            fs.mkdirSync(dir, { recursive: true });
            saveConfigDir(dir);
            return { success: true, dir };
        } catch (e) {
            return { error: e.message };
        }
    });

    ipcMain.handle('download:clear-missing', () => {
        const list = readRecords();
        // 只看已结束且文件真的没了的记录；正在下载的不能算缺失，否则一键就把任务记录抹掉
        const isMissing = (r) => r.status !== 'downloading'
            && (!r.filePath || !fs.existsSync(r.filePath));
        const removed = list.filter(isMissing);
        const keep = list.filter(r => !isMissing(r));
        // 顺带清掉这些记录的 .part 残留
        for (const r of removed) {
            if (!r.filePath) continue;
            try {
                const part = r.filePath + '.part';
                if (fs.existsSync(part)) fs.unlinkSync(part);
            } catch { /* ignore */ }
        }
        writeRecords(keep);
        return { removed: removed.length };
    });

    ipcMain.handle('download:play-path', (_e, filePath) => {
        // 交给渲染进程自己用 file:// 播放，这里只做存在性校验
        if (!filePath || !fs.existsSync(filePath)) return { error: '文件不存在' };
        return { url: 'file:///' + filePath.replace(/\\/g, '/').replace(/^\/+/, '') };
    });

    // 把已下载的文件读成二进制交给渲染进程构造 File 对象。
    // 本地音乐播放链路吃的是 File/Blob（Filesystem Access API），不接受绝对路径，所以必须这样转一手。
    ipcMain.handle('download:read-file', async (_e, filePath) => {
        try {
            if (!filePath || !fs.existsSync(filePath)) return { error: '文件不存在' };
            const stat = fs.statSync(filePath);
            if (stat.size > 200 * 1024 * 1024) return { error: '文件过大，无法在应用内播放' };
            const buf = await fs.promises.readFile(filePath);
            const ext = path.extname(filePath).replace('.', '').toLowerCase();
            const mime = ext === 'flac' ? 'audio/flac'
                : ext === 'm4a' ? 'audio/mp4'
                    : ext === 'wav' ? 'audio/wav'
                        : 'audio/mpeg';
            return { data: new Uint8Array(buf), mime, fileName: path.basename(filePath) };
        } catch (e) {
            return { error: e.message };
        }
    });
}
