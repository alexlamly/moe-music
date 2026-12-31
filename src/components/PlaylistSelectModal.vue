<template>
    <Teleport to="body">
        <transition name="fade">
            <div v-if="isOpen" class="modal">
                <div class="modal-content">
                    <h3>{{ t('shou-cang-dao') }}</h3>
                    <ul class="playlist-select-list" v-if="playlists.length > 0">
                        <li v-for="playlist in playlists" :key="playlist.list_id"
                            @click="addToPlaylist(playlist.listid, currentSong); isOpen = false">
                            {{ playlist.name }}
                        </li>
                    </ul>
                    <div v-else>{{ t('mei-you-ge-dan') }}</div>
                    <button class="close-btn-modal" @click="isOpen = false">{{ t('guan-bi-an-niu') }}</button>
                </div>
            </div>
        </transition>
    </Teleport>
</template>

<script setup>
import { ref } from 'vue';
import { get } from '../utils/request';
import { findLikePlaylist } from '../utils/likePlaylist';
import { useI18n } from 'vue-i18n';
import { MoeAuthStore } from '../stores/store';

const MoeAuth = MoeAuthStore();
const { t } = useI18n();

const props = defineProps({
    currentSong: {
        type: Object,
        required: true
    },
    playlists: {
        type: Array,
        default: () => []
    }
});
const playlists = ref([]);
const isOpen = ref(false);

const validateUserAndSong = () => {
    if (!MoeAuth.isAuthenticated) {
        window.$modal.alert(t('qing-xian-deng-lu'));
        return false;
    }
    if (Array.isArray(props.currentSong)) {
        if (!props.currentSong[0].hash) {
            window.$modal.alert('没有选择正确的歌曲');
            return false;
        }
    } else if (!props.currentSong.hash) {
        window.$modal.alert(t('mei-you-zheng-zai-bo-fang-de-ge-qu'));
        return false;
    }
    if (props.currentSong.isCloud) {
        window.$modal.alert('云盘音乐不支持添加到歌单');
        return false;
    }
    if (props.currentSong.isLocal) {
        window.$modal.alert('本地音乐不支持添加到歌单');
        return false;
    }
    return true;
};

const fetchPlaylists = async () => {
    try {
        const playlistResponse = await get('/user/playlist', {
            pagesize: 100
        });
        if (playlistResponse.status !== 1) {
            $message.error(t('huo-qu-ge-dan-shi-bai'));
            return;
        }
        playlists.value = playlistResponse.data.info.filter(
            playlist => playlist.list_create_userid === MoeAuth.UserInfo.userid
        );
        isOpen.value = true;
    } catch (error) {
        $message.error(t('huo-qu-ge-dan-shi-bai'));
        isOpen.value = false;
    }
};

const addToPlaylist = async (listid, song) => {
    if (!validateUserAndSong()) return;
    let song_data = '';
    if (Array.isArray(song)) {
        song_data = song.map(s => `${encodeURIComponent(s.name.replace(',', ''))}|${s.hash}`).join(',');
    } else {
        song_data = `${encodeURIComponent(song.name.replace(',', ''))}|${song.hash}`;
    }
    try {
        await get(`/playlist/tracks/add?listid=${listid}&data=${song_data}`);
        $message.success(t('cheng-gong-tian-jia-dao-ge-dan'));
    } catch (error) {
        $message.error(t('tian-jia-dao-ge-dan-shi-bai'));
    }
    isOpen.value = false;
};

const toLike = () => {
    const like_id = localStorage.getItem('like');
    if (!like_id) { window.$modal.alert('先去看看你的收藏夹吧'); return; }
    addToPlaylist(like_id, props.currentSong);
};

// ---- 喜欢状态 ----
// 原版只有一个"加入我喜欢"的动作，按钮永远不变色。这里维护一份
// "我喜欢"歌单的 hash -> fileid 索引：既用于点亮红心，也用于取消收藏
// （/playlist/tracks/del 要的是 fileid，不是 hash）。
const likedIndex = ref(new Map());
const likedLoaded = ref(false);

const hashKey = (hash) => String(hash || '').toUpperCase();

// localStorage.like 里存的 listid 不一定是能用来取曲目的 id（实测是 "2"，
// /playlist/track/all?id=2 直接报 get other list file fail），所以每次都得先
// 从 /user/playlist 里把"我喜欢"的真实 id 解析出来。
let likedListId = '';

const resolveLikeIds = async () => {
    const res = await get('/user/playlist', { pagesize: 100, t: localStorage.getItem('t') });
    const info = res?.data?.info || [];
    // 不再按字面名匹配：账号里的歌单可能叫 "xxx喜欢的音乐"
    const like = findLikePlaylist(info);
    if (!like) return null;
    // 顺手把 listid 写回本地，后续增删与索引都依赖它
    if (like.listid && String(localStorage.getItem('like')) !== String(like.listid)) {
        localStorage.setItem('like', String(like.listid));
    }
    return {
        listid: like.listid,
        // 取曲目要用 global_collection_id（list_create_gid），listid 只用于增删
        gid: like.list_create_gid || like.global_collection_id || like.listid
    };
};

const loadLikedIndex = async (force = false) => {
    if (likedLoaded.value && !force) return;
    try {
        const ids = await resolveLikeIds();
        if (!ids) return;
        likedListId = ids.listid;
        const res = await get('/playlist/track/all', { id: ids.gid, page: 1, pagesize: 1000 });
        const songs = res?.data?.songs || res?.data?.list || [];
        const map = new Map();
        songs.forEach((s) => {
            if (s?.hash) map.set(hashKey(s.hash), s.fileid || s.file_id || '');
        });
        likedIndex.value = map;
        likedLoaded.value = true;
    } catch (e) {
        // 拉不到就当作空，不影响收藏动作本身
    }
};

const isLiked = (hash) => !!hash && likedIndex.value.has(hashKey(hash));

const toggleLike = async (song) => {
    if (!localStorage.getItem('like')) { window.$modal.alert('先去看看你的收藏夹吧'); return; }
    if (!song?.hash) return;
    if (!likedLoaded.value) await loadLikedIndex();
    const likeId = likedListId || localStorage.getItem('like');

    const key = hashKey(song.hash);
    if (likedIndex.value.has(key)) {
        let fileid = likedIndex.value.get(key);
        if (!fileid) {
            await loadLikedIndex(true);           // 索引里没有 fileid 就重拉一次
            fileid = likedIndex.value.get(key);
        }
        if (!fileid) {
            window.$message?.warning('取消喜欢失败：没取到这首歌的收藏记录，请到「我喜欢」歌单里删除');
            return;
        }
        try {
            const delRes = await get('/playlist/tracks/del', { listid: likeId, fileids: fileid });
            if (delRes?.status !== 1) throw new Error(delRes?.errmsg || '接口返回失败');
            const m = new Map(likedIndex.value);
            m.delete(key);
            likedIndex.value = m;
            // 通知"我喜欢"歌单页把这首歌从列表里去掉
            window.dispatchEvent(new CustomEvent('moe:like-changed', {
                detail: { hash: song.hash, liked: false }
            }));
            if (typeof window.__moeRefreshLikeList === 'function') window.__moeRefreshLikeList();
            window.$message?.success('已取消喜欢');
        } catch (e) {
            window.$message?.error('取消喜欢失败');
        }
        return;
    }

    try {
        const addRes = await get(`/playlist/tracks/add?listid=${likeId}&data=${encodeURIComponent(String(song.name || '').replace(',', ''))}|${song.hash}`);
        if (addRes?.status !== 1) throw new Error(addRes?.errmsg || '接口返回失败');
        const m = new Map(likedIndex.value);
        m.set(key, song.fileid || song.file_id || '');
        likedIndex.value = m;
        window.dispatchEvent(new CustomEvent('moe:like-changed', {
            detail: { hash: song.hash, liked: true }
        }));
        if (typeof window.__moeRefreshLikeList === 'function') window.__moeRefreshLikeList();
        window.$message?.success('已喜欢');
    } catch (e) {
        window.$message?.error('添加喜欢失败');
    }
};

defineExpose({
    toLike,
    fetchPlaylists,
    validateUserAndSong,
    addToPlaylist,
    toggleLike,
    isLiked,
    loadLikedIndex,
    likedIndex
});
</script>

<style lang="scss" scoped>
.modal {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background-color: rgba(0, 0, 0, 0.5);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 1000;

    .close-btn-modal {
        width: 100%;
        padding: 8px;
        background-color: var(--primary-color);
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        margin-top: 10px;

        &:hover {
            opacity: 0.9;
        }
    }
}

.modal-content {
    background-color: var(--background-color);
    padding: 20px;
    border-radius: 8px;
    min-width: 300px;
    max-width: 90%;
    max-height: 90vh;
    overflow-y: auto;
}

.playlist-select-list {
    list-style: none;
    padding: 0;
    margin: 15px 0;
    max-height: 300px;
    overflow-y: auto;

    li {
        padding: 10px;
        cursor: pointer;
        transition: background-color 0.2s;
        border-radius: 8px;

        &:hover {
            background-color: var(--secondary-color);
        }
    }
}
</style>
