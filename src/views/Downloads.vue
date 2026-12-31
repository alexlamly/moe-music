<template>
    <div class="downloads-page">
        <div class="dl-header">
            <div class="dl-title-row">
                <h1 class="dl-title">下载</h1>
                <span class="dl-count">{{ records.length }} 首</span>
            </div>
            <div class="dl-dir" :title="downloadDir">
                <i class="fas fa-folder-open"></i>
                <span>{{ downloadDir || '加载中…' }}</span>
            </div>
            <div class="dl-actions">
                <button class="dl-btn primary" :disabled="!playableRecords.length" @click="playAll">
                    <i class="fas fa-play"></i> 播放全部
                </button>
                <button class="dl-btn" @click="openFolder">
                    <i class="fas fa-folder-open"></i> 打开目录
                </button>
                <button class="dl-btn" @click="pickDir">
                    <i class="fas fa-sliders-h"></i> 更换目录
                </button>
                <button class="dl-btn" v-if="missingCount > 0" @click="clearMissing">
                    <i class="fas fa-broom"></i> 清理失效记录 ({{ missingCount }})
                </button>
            </div>
        </div>

        <div class="dl-empty" v-if="!records.length">
            <i class="fas fa-download"></i>
            <p>还没有下载的歌曲</p>
            <p class="dl-empty-hint">在播放栏点下载按钮，选择音质即可保存到本地</p>
        </div>

        <div class="dl-list" v-else>
            <div class="dl-row dl-row-head">
                <span class="col-index">#</span>
                <span class="col-name">歌曲</span>
                <span class="col-quality">音质</span>
                <span class="col-size">大小</span>
                <span class="col-status">状态</span>
                <span class="col-ops">操作</span>
            </div>
            <div v-for="(item, index) in records" :key="item.id" class="dl-row" :class="{ missing: !item.exists }">
                <span class="col-index">{{ index + 1 }}</span>
                <span class="col-name">
                    <span class="dl-song-name" :title="item.name">{{ item.name || item.fileName }}</span>
                    <span class="dl-song-artist">{{ item.artist || '未知歌手' }}</span>
                </span>
                <span class="col-quality">{{ item.qualityLabel || item.quality || '-' }}</span>
                <span class="col-size">{{ formatSize(item.size) }}</span>
                <span class="col-status">
                    <template v-if="progress[item.id]">
                        <span class="dl-progress-text">{{ progressText(item) }}</span>
                        <span class="dl-progress-bar"><i :style="{ width: progressPercent(item) + '%' }"></i></span>
                    </template>
                    <!-- 失败/取消/中断要先判：这些记录本来就没有落地文件，
                         放在 !exists 之后会把真实失败原因吞掉，只剩一句"文件缺失" -->
                    <template v-else-if="item.status === 'failed' || item.status === 'canceled' || item.status === 'interrupted'">
                        <span class="dl-badge danger" :title="item.error || ''">{{ statusText(item) }}</span>
                    </template>
                    <template v-else-if="!item.exists">
                        <span class="dl-badge danger" title="文件已被移动或删除">文件缺失</span>
                    </template>
                    <template v-else-if="item.status === 'downloading'">
                        <span class="dl-badge warn">下载中</span>
                    </template>
                    <template v-else>
                        <span class="dl-badge ok">已完成</span>
                    </template>
                </span>
                <span class="col-ops">
                    <button class="dl-icon-btn" title="播放" :disabled="!item.exists" @click="playItem(item)">
                        <i class="fas fa-play"></i>
                    </button>
                    <button class="dl-icon-btn" title="在文件夹中显示" @click="reveal(item)">
                        <i class="fas fa-folder"></i>
                    </button>
                    <button class="dl-icon-btn danger" title="删除文件" @click="removeItem(item)">
                        <i class="fas fa-trash-alt"></i>
                    </button>
                </span>
            </div>
        </div>
    </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';

const props = defineProps({
    playerControl: Object
});

const records = ref([]);
const downloadDir = ref('');
const progress = ref({});
let offProgress = null;
let offDone = null;
let offError = null;

const missingCount = computed(() => records.value.filter(r => !r.exists).length);
const playableRecords = computed(() => records.value.filter(r => r.exists));

const api = () => window.electronAPI?.download;

const load = async () => {
    if (!api()) return;
    try {
        records.value = (await api().list()) || [];
        downloadDir.value = (await api().getDir()) || '';
    } catch (e) {
        window.$message?.error(`读取下载列表失败：${e?.message || e}`);
    }
};

const formatSize = (bytes) => {
    const n = Number(bytes) || 0;
    if (!n) return '-';
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

const progressPercent = (item) => {
    const p = progress.value[item.id];
    if (!p) return 0;
    if (p.total > 0) return Math.min(100, Math.round((p.received / p.total) * 100));
    // 服务器没给 content-length 时按大小估算，只是一个粗略进度
    return item.size > 0 ? Math.min(99, Math.round((p.received / item.size) * 100)) : 0;
};

const progressText = (item) => {
    const p = progress.value[item.id];
    if (!p) return '';
    if (p.total > 0) return `${formatSize(p.received)} / ${formatSize(p.total)}`;
    return formatSize(p.received);
};

const statusText = (item) => {
    if (item.status === 'interrupted') return '已中断';
    if (item.status === 'canceled') return '已取消';
    if (item.status === 'failed') return '失败';
    return item.status || '-';
};

const playItem = async (item) => {
    if (!api() || !props.playerControl) return;
    if (!item.exists) {
        window.$message?.warning('文件已不存在，请先清理或重新下载');
        return;
    }
    try {
        window.$message?.info(`正在载入：${item.name}`);
        const res = await api().readFile(item.filePath);
        if (res?.error) {
            window.$message?.error(`读取失败：${res.error}`);
            return;
        }
        const file = new File([res.data], res.fileName, { type: res.mime });
        await props.playerControl.addLocalMusicToQueue({
            hash: `local_download_${item.id}`,
            name: item.name,
            displayName: item.name,
            author: item.artist,
            file,
            isLocal: true
        });
    } catch (e) {
        window.$message?.error(`播放失败：${e?.message || e}`);
    }
};

const playAll = async () => {
    if (!api() || !props.playerControl) return;
    const items = playableRecords.value;
    if (!items.length) return;
    window.$message?.info(`正在载入 ${items.length} 首`);
    const list = [];
    for (const item of items) {
        try {
            const res = await api().readFile(item.filePath);
            if (res?.error) continue;
            list.push({
                hash: `local_download_${item.id}`,
                name: item.name,
                displayName: item.name,
                author: item.artist,
                file: new File([res.data], res.fileName, { type: res.mime }),
                isLocal: true
            });
        } catch {
            // 单首失败不影响整体
        }
    }
    if (!list.length) {
        window.$message?.error('没有可播放的文件');
        return;
    }
    await props.playerControl.addLocalPlaylistToQueue(list, false);
};

const openFolder = async () => {
    await api()?.openFolder(downloadDir.value);
};

const pickDir = async () => {
    const res = await api()?.pickDir();
    if (res?.success) {
        downloadDir.value = res.dir;
        window.$message?.success('下载目录已更新');
    }
};

const reveal = async (item) => {
    await api()?.reveal(item.filePath);
};

const removeItem = async (item) => {
    const ok = await window.$modal?.confirm(`确定删除《${item.name}》及其本地文件吗？`);
    if (!ok) return;
    // 正在下载的先停任务，否则它跑完会在磁盘上留一个列表里查不到的文件
    if (item.status === 'downloading') {
        api()?.cancel(item.id);
    }
    const res = await api()?.remove(item.id);
    if (res?.error) {
        window.$message?.error(res.error);
        return;
    }
    window.$message?.success('已删除');
    await load();
};

const clearMissing = async () => {
    const res = await api()?.clearMissing();
    window.$message?.success(`已清理 ${res?.removed || 0} 条失效记录`);
    await load();
};

let disposed = false;

onMounted(async () => {
    // 先挂监听再拉列表：await 期间组件可能已被卸载，那时再注册就永远摘不掉了
    if (api()) {
        offProgress = api().onProgress((p) => {
            if (disposed) return;
            progress.value = { ...progress.value, [p.id]: p };
        });
        offDone = api().onDone((rec) => {
            if (disposed) return;
            const next = { ...progress.value };
            delete next[rec.id];
            progress.value = next;
            window.$message?.success(`下载完成：${rec.name}`);
            load();
        });
        offError = api().onError((rec) => {
            if (disposed) return;
            const next = { ...progress.value };
            delete next[rec.id];
            progress.value = next;
            window.$message?.error(`下载失败：${rec.name}（${rec.error || '未知原因'}）`);
            load();
        });
    }
    await load();
});

onUnmounted(() => {
    disposed = true;
    offProgress?.();
    offDone?.();
    offError?.();
});
</script>

<style scoped lang="scss">
.downloads-page {
    padding: 24px 28px 40px;
    color: var(--text-color);
}

.dl-header {
    margin-bottom: 20px;
}

.dl-title-row {
    display: flex;
    align-items: baseline;
    gap: 12px;
}

.dl-title {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
    color: var(--text-color);
}

.dl-count {
    font-size: 13px;
    color: var(--text-color);
    opacity: 0.6;
}

.dl-dir {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
    font-size: 12px;
    color: var(--text-color);
    opacity: 0.6;
    word-break: break-all;
}

.dl-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 16px;
}

.dl-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px;
    border: 1px solid var(--border-color);
    border-radius: 8px;
    background: transparent;
    color: var(--text-color);
    font-size: 13px;
    cursor: pointer;
    transition: all 0.2s;

    &:hover:not(:disabled) {
        border-color: var(--primary-color);
        color: var(--primary-color);
    }

    &:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    &.primary {
        background: var(--primary-color);
        border-color: var(--primary-color);
        color: var(--primary-text-color);

        &:hover:not(:disabled) {
            opacity: 0.9;
            color: var(--primary-text-color);
        }
    }
}

.dl-empty {
    margin-top: 60px;
    text-align: center;
    color: var(--text-color);
    opacity: 0.55;

    i {
        font-size: 42px;
        margin-bottom: 14px;
    }

    p {
        margin: 4px 0;
        font-size: 14px;
    }

    .dl-empty-hint {
        font-size: 12px;
        opacity: 0.75;
    }
}

.dl-list {
    border-radius: 12px;
    overflow: hidden;
}

.dl-row {
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr) 90px 90px 120px 130px;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 13px;

    &:hover:not(.dl-row-head) {
        background: var(--hover-color);
    }

    &.missing {
        opacity: 0.55;
    }
}

.dl-row-head {
    font-size: 12px;
    opacity: 0.55;
    border-bottom: 1px solid var(--border-color);
    border-radius: 0;
    padding-bottom: 8px;

    &:hover {
        background: transparent;
    }
}

.col-index {
    text-align: center;
    opacity: 0.6;
}

.col-name {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.dl-song-name {
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.dl-song-artist {
    font-size: 12px;
    opacity: 0.6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.col-quality,
.col-size {
    opacity: 0.75;
}

.col-status {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
}

.dl-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 10px;
    font-size: 11px;
    width: fit-content;

    &.ok {
        color: #1a9c5b;
        background: rgba(26, 156, 91, 0.12);
    }

    &.warn {
        color: #d98324;
        background: rgba(217, 131, 36, 0.12);
    }

    &.danger {
        color: #d64545;
        background: rgba(214, 69, 69, 0.12);
    }
}

.dl-progress-text {
    font-size: 11px;
    opacity: 0.7;
}

.dl-progress-bar {
    display: block;
    width: 100%;
    height: 3px;
    border-radius: 2px;
    background: var(--background-color);
    overflow: hidden;

    i {
        display: block;
        height: 100%;
        background: var(--primary-color);
        transition: width 0.2s;
    }
}

.col-ops {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
}

.dl-icon-btn {
    width: 28px;
    height: 28px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text-color);
    opacity: 0.7;
    cursor: pointer;
    transition: all 0.2s;

    &:hover:not(:disabled) {
        background: var(--hover-color);
        opacity: 1;
        color: var(--primary-color);
    }

    &:disabled {
        opacity: 0.25;
        cursor: not-allowed;
    }

    &.danger:hover:not(:disabled) {
        color: #d64545;
    }
}
</style>
