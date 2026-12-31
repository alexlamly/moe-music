const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electron', {
    ipcRenderer: {
        send: (channel, ...args) => ipcRenderer.send(channel, ...args),
        invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
        on: (channel, listener) => ipcRenderer.on(channel, listener),
        once: (channel, listener) => ipcRenderer.once(channel, listener),
        removeListener: (channel, listener) => ipcRenderer.removeListener(channel, listener),
        removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel)
    },
    platform: process.platform
});

// 下载与迷你播放器接口（插件功能已移除，此处不再暴露插件相关 API）
contextBridge.exposeInMainWorld('electronAPI', {
    download: {
        list: () => ipcRenderer.invoke('download:list'),
        start: (payload) => ipcRenderer.invoke('download:start', payload),
        cancel: (id) => ipcRenderer.send('download:cancel', id),
        remove: (id) => ipcRenderer.invoke('download:delete', id),
        openFolder: (target) => ipcRenderer.invoke('download:open-folder', target),
        reveal: (filePath) => ipcRenderer.invoke('download:reveal', filePath),
        getDir: () => ipcRenderer.invoke('download:get-dir'),
        pickDir: () => ipcRenderer.invoke('download:pick-dir'),
        clearMissing: () => ipcRenderer.invoke('download:clear-missing'),
        resolvePath: (filePath) => ipcRenderer.invoke('download:play-path', filePath),
        readFile: (filePath) => ipcRenderer.invoke('download:read-file', filePath),
        onProgress: (listener) => {
            const wrapped = (_event, payload) => listener(payload);
            ipcRenderer.on('download:progress', wrapped);
            return () => ipcRenderer.removeListener('download:progress', wrapped);
        },
        onDone: (listener) => {
            const wrapped = (_event, payload) => listener(payload);
            ipcRenderer.on('download:done', wrapped);
            return () => ipcRenderer.removeListener('download:done', wrapped);
        },
        onError: (listener) => {
            const wrapped = (_event, payload) => listener(payload);
            ipcRenderer.on('download:error', wrapped);
            return () => ipcRenderer.removeListener('download:error', wrapped);
        }
    },
    miniMode: {
        toggle: (want) => ipcRenderer.invoke('toggle-mini-mode', want),
        get: () => ipcRenderer.invoke('get-mini-mode'),
        onChange: (listener) => {
            const wrapped = (_event, mini) => listener(mini);
            ipcRenderer.on('mini-mode-changed', wrapped);
            return () => ipcRenderer.removeListener('mini-mode-changed', wrapped);
        }
    },
    openMvWindow: (url) => ipcRenderer.invoke('open-mv-window', url),
    openLogPath: () => ipcRenderer.invoke('open-log-path'),
    exportLog: () => ipcRenderer.invoke('export-log'),
});
