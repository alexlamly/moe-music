/**
 * 下载相关的共用逻辑。
 *
 * 这里只负责"把某首歌某音质的可下载地址解析出来"，真正的落盘交给主进程。
 * 之所以解析放前端：请求要带登录态（Authorization 里拼 token/dfid），
 * 这套拦截器在 request.js 里，主进程复用成本高且容易和账号状态脱节。
 */
import { get } from './request';
import { MoeAuthStore } from '../stores/store';

export const DOWNLOAD_QUALITIES = [
    { value: '128', label: '标准 128K', ext: 'mp3' },
    { value: '320', label: '高品质 320K', ext: 'mp3' },
    { value: 'flac', label: '无损 FLAC', ext: 'flac' }
];

const QUALITY_LABELS = { '128': '标准', '320': '高品', flac: '无损', high: 'Hi-Res' };

export function isElectronDownloadAvailable() {
    return typeof window !== 'undefined' && !!window.electronAPI?.download;
}

export function isLoggedIn() {
    try {
        const MoeAuth = MoeAuthStore();
        return !!MoeAuth?.isAuthenticated;
    } catch {
        return false;
    }
}

/** 从 privilege/lite 的响应里挑出某音质对应的真实 hash */
function pickHashFromPrivilege(response, quality) {
    for (const item of response?.data || []) {
        for (const variant of [item, ...(item?.relate_goods || [])]) {
            if (variant?.quality === quality && variant?.hash && variant?.level !== 0) {
                return variant.hash;
            }
        }
    }
    return '';
}

export function getDownloadOptions(song) {
    const options = Array.isArray(song?.qualityOptions) ? song.qualityOptions : [];
    return DOWNLOAD_QUALITIES.map(q => {
        const hit = options.find(o => o.value === q.value);
        // 有可用音质列表时，列表里没有的档位直接标不可用，避免用户点了等半天失败
        const disabled = options.length > 0 && !hit;
        return { ...q, hash: hit?.hash || '', disabled };
    });
}

/**
 * 解析下载地址。
 * 返回 { url, ext, quality, qualityLabel } 或 { error }
 */
export async function resolveDownloadUrl(song, quality) {
    if (!song?.hash) return { error: '当前没有正在播放的歌曲' };
    const auth = isLoggedIn();
    let hash = song.hash;

    if (auth) {
        try {
            const privilege = await get('/privilege/lite', { hash: song.hash });
            const picked = pickHashFromPrivilege(privilege, quality);
            if (picked) hash = picked;
        } catch (e) {
            // privilege 失败不致命：退回原始 hash 直接问 /song/url
            console.warn('[Download] 获取音质列表失败，使用原始 hash', e?.message);
        }
    }

    const params = { hash, quality };
    if (!auth) params.free_part = 1;

    let response;
    try {
        response = await get('/song/url', params);
    } catch (e) {
        const msg = e?.response?.data?.error || e?.message || '网络请求失败';
        return { error: msg };
    }

    if (!response || response.status !== 1) {
        const msg = response?.error || '该音质暂不可下载';
        return { error: msg };
    }
    const url = response.url?.[0];
    if (!url) return { error: '未获取到下载地址' };

    let ext = (response.extName || '').toLowerCase();
    if (!ext) {
        const pathname = url.split('?')[0];
        const m = pathname.match(/\.([a-z0-9]{2,5})$/i);
        ext = m ? m[1].toLowerCase() : (quality === 'flac' ? 'flac' : 'mp3');
    }
    if (ext === 'mp4') return { error: '该歌曲在此音质下只提供 MV 文件，已跳过' };

    return {
        url,
        ext,
        quality,
        qualityLabel: QUALITY_LABELS[quality] || quality,
        timeLength: response.timeLength || 0
    };
}

export async function downloadSong(song, quality) {
    if (!isElectronDownloadAvailable()) return { error: '当前环境不支持下载' };
    const resolved = await resolveDownloadUrl(song, quality);
    if (resolved.error) return resolved;
    const result = await window.electronAPI.download.start({
        url: resolved.url,
        name: song.name,
        artist: song.author,
        hash: song.hash,
        quality: resolved.quality,
        qualityLabel: resolved.qualityLabel,
        ext: resolved.ext
    });
    return { ...result, qualityLabel: resolved.qualityLabel };
}

/** 下载页/迷你播放器里播放本地文件用 */
export function toLocalFileUrl(filePath) {
    if (!filePath) return '';
    const normalized = String(filePath).replace(/\\/g, '/');
    const prefixed = normalized.startsWith('/') ? normalized : '/' + normalized;
    return encodeURI('file://' + prefixed).replace(/#/g, '%23').replace(/\?/g, '%3F');
}
