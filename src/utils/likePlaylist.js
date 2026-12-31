/**
 * 判断一个歌单是否是"我喜欢"。
 *
 * 不能靠名字硬编码：酷狗会按昵称拼歌单名（例如 "xxx喜欢的音乐"），
 * 之前多处写死 `name === '我喜欢'`，导致：
 *  - 本地 like id 写不进去
 *  - 播放器拉不到"我喜欢"的曲目索引 → 已喜欢的歌爱心恒为灰色
 *  - 点一次爱心会重复调用"添加喜欢"
 *
 * 判定优先级：
 *  1) 本地记录的 listid（localStorage.like）精确匹配
 *  2) 名称包含"喜欢"
 */
export const isLikePlaylist = (playlist) => {
    if (!playlist) return false;
    const storedId = localStorage.getItem('like');
    if (storedId && String(playlist.listid) === String(storedId)) return true;
    return typeof playlist.name === 'string' && playlist.name.includes('喜欢');
};

/** 从歌单列表里找出"我喜欢"，找不到返回 null */
export const findLikePlaylist = (playlists = []) => {
    if (!Array.isArray(playlists) || playlists.length === 0) return null;
    const storedId = localStorage.getItem('like');
    if (storedId) {
        const byId = playlists.find(p => String(p.listid) === String(storedId));
        if (byId) return byId;
    }
    return playlists.find(p => typeof p.name === 'string' && p.name.includes('喜欢')) || null;
};
