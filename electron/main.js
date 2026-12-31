import { app, ipcMain, globalShortcut, dialog, Notification, shell, session, powerSaveBlocker, nativeImage, screen } from 'electron';
import {
    createWindow, createTray, createTouchBar, startApiServer,
    stopApiServer, registerShortcut,
    playStartupSound, createLyricsWindow, setThumbarButtons,
    registerProtocolHandler, sendHashAfterLoad, getTray, createMvWindow, showMainWindow, setupMacAppMenu
} from './appServices.js';
import log from 'electron-log';
import { initDownloadService } from './services/downloadService.js';
import apiService from './services/apiService.js';
import statusBarLyricsService from './services/statusBarLyricsService.js';
import customTrayMenuService from './services/customTrayMenuService.js';
import { setupDesktopShortcutIcon } from './services/desktopShortcutIcon.js';
import { openLogPath, exportLog } from './services/logHelper.js';
import Store from 'electron-store';
import path from 'path';
import { fileURLToPath } from 'url';
import { t } from './language/i18n.js';

let mainWindow = null;
let blockerId = null;
const store = new Store();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
    process.exit(0);
} else {
    let protocolHandler;
    app.on('second-instance', (event, commandLine) => {
        if (!protocolHandler) {
            protocolHandler = registerProtocolHandler(null);
        }
        if (mainWindow) {
            showMainWindow(mainWindow);
        }
        protocolHandler.handleProtocolArgv(commandLine);
    });
}

app.on('ready', () => {
    // 先建窗口，后端在后台并行启动：后端约 0.6s 才 ready，而前端渲染要 1s 以上，
    // 串行等它会让窗口晚出 0.6s。后端失败只弹提示，不影响界面显示。
    try {
        mainWindow = createWindow();
        createTray(mainWindow);
        customTrayMenuService.init(() => mainWindow, getTray);

        // 初始化状态栏歌词服务
        statusBarLyricsService.init(mainWindow, store, getTray, createTray);

        if (process.platform === "darwin" && store.get('settings')?.touchBar == 'on') createTouchBar(mainWindow);
        if (process.platform === 'darwin') setupMacAppMenu();
        playStartupSound();
        registerShortcut();
        apiService.init(mainWindow);
        initDownloadService(() => mainWindow);
        registerProtocolHandler(mainWindow);
        sendHashAfterLoad(mainWindow);
        setupDesktopShortcutIcon();
    } catch (error) {
        console.log('初始化应用时发生错误:', error);
        createTray(null);
        dialog.showMessageBox({
            type: 'error',
            title: t('error'),
            message: t('init-error'),
            buttons: [t('ok')]
        }).then(result => {
            if (result.response === 0) {
                app.isQuitting = true;
                app.quit();
            }
        });
        return;
    }

    startApiServer().catch((error) => {
        log.error('API 服务启动失败:', error);
        dialog.showMessageBox({
            type: 'error',
            title: t('error'),
            message: t('api-error'),
            buttons: [t('ok')]
        }).then(result => {
            if (result.response === 0) {
                app.isQuitting = true;
                app.quit();
            }
        });
    });
});

const settings = store.get('settings');
if (settings?.gpuAcceleration === 'on') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('enable-transparent-visuals');
    app.commandLine.appendSwitch('disable-gpu-compositing');
}

if (settings?.preventAppSuspension === 'on') {
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
}

if (settings?.highDpi === 'on') {
    app.commandLine.appendSwitch('high-dpi-support', '1');
    app.commandLine.appendSwitch('force-device-scale-factor', settings?.dpiScale || '1');
}

if (settings?.apiMode === 'on') {
    apiService.start();
}

// 即将退出
app.on('before-quit', () => {
    // 迷你模式下窗口只有 460x118，直接存会把下次启动的窗口也变成这么小
    if (mainWindow && miniState) {
        store.set('windowState', miniState.bounds);
    } else if (mainWindow && !mainWindow.isMaximized()) {
        const windowBounds = mainWindow.getBounds();
        store.set('windowState', windowBounds);
    }
    if (blockerId !== null) {
        powerSaveBlocker.stop(blockerId);
    }

    // 清理状态栏歌词服务
    setImmediate(() => {
        statusBarLyricsService.cleanup();
        customTrayMenuService.cleanup();

        stopApiServer();
        apiService.stop();
        app.exit(0);
    });
});
// 关闭所有窗口
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.isQuitting = true;
        app.quit(); // 非 macOS 系统上关闭所有窗口后退出应用
    }
});
// 图标被点击
app.on('activate', () => {
    if (mainWindow && !mainWindow.isVisible()) {
        showMainWindow(mainWindow);
    } else if (!mainWindow) {
        mainWindow = createWindow();
    }
});

// 处理未捕获的异常
process.on('uncaughtException', (error) => {
    console.error('Unhandled Exception:', error);
});

// 监听渲染进程发送的免责声明结果
ipcMain.on('disclaimer-response', (event, accepted) => {
    if (accepted) {
        store.set('disclaimerAccepted', true);
    } else {
        app.isQuitting = true;
        app.quit();
    }
});

ipcMain.on('window-control', (event, action) => {
    switch (action) {
        case 'close':
            if (store.get('settings')?.minimizeToTray === 'off') {
                app.isQuitting = true;
                app.quit();
            } else {
                mainWindow.close();
            }
            break;
        case 'minimize':
            // 最小化到托盘：直接隐藏窗口，任务栏不再保留窗口按钮（与关闭按钮行为一致）。
            // 设置里关掉"关闭时最小化到托盘"时才走系统默认最小化。
            if (store.get('settings')?.minimizeToTray === 'off') {
                mainWindow.minimize();
            } else {
                mainWindow.hide();
            }
            break;
        case 'maximize':
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
                store.set('maximize', false);
            } else {
                mainWindow.maximize();
                store.set('maximize', true);
            }
            break;
    }
});

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
});
ipcMain.on('save-settings', (event, settings) => {
    store.set('settings', settings);
    if (['on', 'off'].includes(settings?.autoStart)) {
        const openAtLogin = settings?.autoStart === 'on';
        // path 仅 Windows 使用；macOS 的登录项由系统按 App 注册
        app.setLoginItemSettings(process.platform === 'win32'
            ? { openAtLogin, path: app.getPath('exe') }
            : { openAtLogin });
    }
});
ipcMain.on('clear-settings', (event) => {
    store.clear();
    session.defaultSession.clearCache();
    session.defaultSession.clearStorageData();
    const userDataPath = app.getPath('userData');
    shell.openPath(userDataPath);
});
ipcMain.on('custom-shortcut', (event) => {
    registerShortcut();
});

ipcMain.on('lyrics-data', (event, lyricsData) => {
    const lyricsWindow = mainWindow?.lyricsWindow;
    if (lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindow.webContents.send('lyrics-data', lyricsData);
    }

    // 状态栏歌词功能服务处理（仅支持Mac系统）
    if (process.platform === 'darwin') {
        statusBarLyricsService.handleLyricsData(lyricsData);
    }
});

ipcMain.on('server-lyrics', (event, lyricsData) => {
    apiService.updateLyrics(lyricsData);
});

// 监听桌面歌词操作
ipcMain.on('desktop-lyrics-action', (event, action) => {
    switch (action) {
        case 'previous-song':
            mainWindow.webContents.send('play-previous-track');
            break;
        case 'next-song':
            mainWindow.webContents.send('play-next-track');
            break;
        case 'toggle-play':
            mainWindow.webContents.send('toggle-play-pause');
            break;
        case 'close-lyrics':
            const lyricsWindow = mainWindow.lyricsWindow;
            if (lyricsWindow) {
                lyricsWindow.close();
                new Notification({
                    title: t('desktop-lyrics-closed'),
                    icon: path.join(__dirname, '../build/icons/logo.png')
                }).show();
                mainWindow.lyricsWindow = null;
            }
            syncDesktopLyricsSetting('off');
            break;
        case 'display-lyrics':
            if (!mainWindow.lyricsWindow) createLyricsWindow();
            syncDesktopLyricsSetting('on');
            break;
    }
});

const syncDesktopLyricsSetting = (value) => {
    const settings = store.get('settings') || {};
    store.set('settings', {
        ...settings,
        desktopLyrics: value
    });
};

ipcMain.on('set-ignore-mouse-events', (event, ignore) => {
    const lyricsWindow = mainWindow.lyricsWindow;
    if (lyricsWindow) {
        lyricsWindow.setIgnoreMouseEvents(ignore, { forward: true });
    }
});

ipcMain.on('window-drag', (event, { x, y, width, height }) => {
    const lyricsWindow = mainWindow.lyricsWindow;
    if (!lyricsWindow) return
    const bounds = lyricsWindow.getBounds();
    const nextBounds = {
        x: Math.round(x ?? bounds.x),
        y: Math.round(y ?? bounds.y),
        width: Math.round(width ?? bounds.width),
        height: Math.round(height ?? bounds.height)
    };
    lyricsWindow.setBounds(nextBounds)
    store.set('lyricsWindowPosition', { x: nextBounds.x, y: nextBounds.y });
    store.set('lyricsWindowSize', { width: nextBounds.width, height: nextBounds.height });
})

ipcMain.on('lyrics-window-fixed-size', (event, { width, height, fixed }) => {
    const lyricsWindow = mainWindow.lyricsWindow;
    if (!lyricsWindow) return
    if (fixed) {
        lyricsWindow.setMaximumSize(Math.round(width), Math.round(height));
        return
    }
    const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
    lyricsWindow.setMaximumSize(screenWidth, screenHeight);
})

ipcMain.handle('lyrics-window-pointer-state', () => {
    const lyricsWindow = mainWindow.lyricsWindow;
    if (!lyricsWindow) return null
    return {
        cursor: screen.getCursorScreenPoint(),
        bounds: lyricsWindow.getBounds()
    };
})

ipcMain.on('play-pause-action', (event, playing, currentTime) => {
    const lyricsWindow = mainWindow.lyricsWindow;
    if (lyricsWindow) {
        lyricsWindow.webContents.send('playing-status', playing);
    }
    apiService.updatePlayerState({ isPlaying: playing, currentTime: currentTime });
    setThumbarButtons(mainWindow, playing);
    customTrayMenuService.updatePlaybackState(playing, currentTime);
})

ipcMain.on('open-url', (event, url) => {
    shell.openExternal(url);
})

ipcMain.on('set-tray-title', (event, title) => {
    createTray(mainWindow, t('now-playing') + title);
    mainWindow.setTitle(title);
})


ipcMain.handle('open-mv-window', (e, url) => {
    return (async () => {
        const mvWindow = createMvWindow();
        try {
            await mvWindow.loadURL(url);
            mvWindow.show();
            return true;
        } catch (error) {
            console.error('[open-mv-window] loadURL failed:', url, error);
            try {
                mvWindow.close();
            } catch {}
            throw error;
        }
    })();
});

ipcMain.handle('open-log-path', async (e) => {
    try {
        const result = await openLogPath();
        return result ? { error: result } : { success: true };
    }
    catch (err) { return { error: err }; }
});

ipcMain.handle('export-log', async (e) => {
    try { return await exportLog(); }
    catch (err) { return { error: err }; }
});

// 迷你播放器模式：窗口缩成一条小面板并置顶，退出时还原。
// 必须先放开 minWidth/minHeight，否则 setBounds 会被窗口最小尺寸钳住（890x750）。
let miniState = null;

function enterMiniMode() {
    if (!mainWindow || miniState) return false;
    const bounds = mainWindow.getBounds();
    miniState = {
        bounds,
        alwaysOnTop: mainWindow.isAlwaysOnTop(),
        resizable: mainWindow.isResizable(),
        maximized: mainWindow.isMaximized()
    };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setMinimumSize(180, 56);
    mainWindow.setAlwaysOnTop(true, 'floating');
    mainWindow.setResizable(false);
    if (process.platform === 'darwin') {
        // macOS 没有任务栏：隐藏 Dock 图标等价于 Windows 的 skipTaskbar；
        // 同时隐藏流量灯，否则会压在封面和按钮上
        app.dock?.hide();
        mainWindow.setWindowButtonVisibility(false);
    } else {
        // 迷你窗不占任务栏：只留顶边吸附条 + 托盘图标
        mainWindow.setSkipTaskbar(true);
    }
    startMiniDockWatcher();
    // 236 x 56：封面 56（无上下留白）+ 5 个 30px 按钮（间距 4.4 等距）+ 右边距 8
    const width = 236;
    const height = 56;
    const display = screen.getDisplayMatching(bounds);
    const wa = display.workArea;
    // 固定出现在屏幕顶边、横向靠左（x 偏移 64），进入后立刻吸附收起，只露 4px 细边
    const x = wa.x + 64;
    const y = wa.y;
    mainWindow.setBounds({ x, y, width, height });
    miniDockTo('top');
    return true;
}

/* ---- 迷你窗贴边吸附 ----
   贴近屏幕边缘（<=20px）且鼠标离开窗口 0.8 秒后，整条窗滑出屏幕只留 4px；
   鼠标移到那条暴露边（上下左右各留 8px 热区）立即弹回。
   为什么轮询 getCursorScreenPoint：Electron 没有全局 mouseenter，
   docked 的窗口大部分在屏外，DOM 事件根本到不了渲染进程。 */
let miniDockTimer = null;
let miniDock = null;        // { side } 处于吸附状态
let miniDockFloat = null;   // 吸附前的窗口位置，弹回时还原
let miniDockExpected = null; // 吸附后的预期 bounds，用于发现"窗口被人拖走"
let miniLastInsideTs = 0;
let miniGraceUntil = 0;     // 弹回后的宽限期，期间不再吸附
let miniAutoDockAt = 0;     // 越界回弹后延迟吸附的时间点
const MINI_DOCK_EDGE = 20;  // 离边多近算"贴边"
const MINI_DOCK_REVEAL = 4; // 吸附后露出的边条宽度
const MINI_DOCK_HOT = 10;   // 露出条的鼠标热区高度

function miniNearestEdge(b, wa) {
    // 用有符号距离：d > 0 表示已经越出工作区（拖出屏幕），d 越大约接近该边。
    // 用绝对值的话"窗口被拖出屏幕"会被算成距离很大，反而永远不吸附。
    const edges = [
        { side: 'top', d: wa.y - b.y },
        { side: 'bottom', d: (b.y + b.height) - (wa.y + wa.height) },
        { side: 'left', d: wa.x - b.x },
        { side: 'right', d: (b.x + b.width) - (wa.x + wa.width) }
    ];
    edges.sort((a, b2) => b2.d - a.d);
    return edges[0];
}

// 把跑到屏幕外的窗口拉回完整可见位置
function miniClampIntoWorkArea() {
    const b = mainWindow.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - b.width);
    const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - b.height);
    if (x !== b.x || y !== b.y) {
        mainWindow.setPosition(x, y);
        return true;
    }
    return false;
}

function miniDockTo(side) {
    const b = mainWindow.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    miniDockFloat = { x: b.x, y: b.y };
    if (side === 'top') mainWindow.setPosition(b.x, wa.y - b.height + MINI_DOCK_REVEAL);
    else if (side === 'bottom') mainWindow.setPosition(b.x, wa.y + wa.height - MINI_DOCK_REVEAL);
    else if (side === 'left') mainWindow.setPosition(wa.x - b.width + MINI_DOCK_REVEAL, b.y);
    else mainWindow.setPosition(wa.x + wa.width - MINI_DOCK_REVEAL, b.y);
    miniDock = { side };
    miniDockExpected = mainWindow.getBounds();
    log.info(`[dock] docked ${side} at`, JSON.stringify(miniDockExpected));
}

function miniUndock() {
    if (!mainWindow) return;
    const side = miniDock?.side;
    miniDock = null;
    miniDockExpected = null;
    if (!miniDockFloat) return;
    const b = mainWindow.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    let x = miniDockFloat.x;
    let y = miniDockFloat.y;
    // 弹回时贴住屏幕边缘（完全可见、0 缝隙）：这样鼠标移开窗口后还能再次自动吸附。
    // 之前往外推 24px 防抖，结果窗口离边缘太远、再也吸不回去，用户点完暂停就僵在那。
    // 防抖改由 grace 宽限期 + "光标在窗口内不吸" 两条规则承担。
    if (side === 'top') y = wa.y;
    else if (side === 'bottom') y = wa.y + wa.height - b.height;
    else if (side === 'left') x = wa.x;
    else if (side === 'right') x = wa.x + wa.width - b.width;
    mainWindow.setPosition(x, y);
    log.info(`[dock] undocked from ${side} to ${x},${y}`);
    // 宽限 1.5 秒：这段时间不吸附，让用户有机会把窗口拖离边缘
    miniGraceUntil = Date.now() + 1500;
}

function miniDockTick() {
    if (!mainWindow || mainWindow.isDestroyed() || !miniState) {
        stopMiniDockWatcher();
        return;
    }
    // 窗口被隐藏/最小化时不要动它，否则从托盘再显示出来时窗口已经缩到屏幕边缘了
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) return;
    const b = mainWindow.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const cur = screen.getCursorScreenPoint();

    if (miniDock) {
        // 窗口位置和吸附时的预期差得远 = 被人拖走了，别再死守吸附状态
        // 注意别把这里的窗口矩形命名成 cur —— 外层 cur 是光标坐标，遮蔽会让热区判定永远失效
        const winBounds = mainWindow.getBounds();
        if (miniDockExpected
            && (Math.abs(winBounds.x - miniDockExpected.x) > 8 || Math.abs(winBounds.y - miniDockExpected.y) > 8)) {
            miniDock = null;
            miniDockExpected = null;
            return;
        }
        let hot;
        if (miniDock.side === 'top') hot = { x: b.x, y: wa.y, w: b.width, h: MINI_DOCK_REVEAL + MINI_DOCK_HOT };
        else if (miniDock.side === 'bottom') hot = { x: b.x, y: wa.y + wa.height - MINI_DOCK_REVEAL - MINI_DOCK_HOT, w: b.width, h: MINI_DOCK_REVEAL + MINI_DOCK_HOT };
        else if (miniDock.side === 'left') hot = { x: wa.x, y: b.y, w: MINI_DOCK_REVEAL + MINI_DOCK_HOT, h: b.height };
        else hot = { x: wa.x + wa.width - MINI_DOCK_REVEAL - MINI_DOCK_HOT, y: b.y, w: MINI_DOCK_REVEAL + MINI_DOCK_HOT, h: b.height };
        if (cur.x >= hot.x && cur.x <= hot.x + hot.w && cur.y >= hot.y && cur.y <= hot.y + hot.h) {
            log.info(`[dock] hot hit side=${miniDock.side} cursor=${cur.x},${cur.y}`);
            miniLastInsideTs = Date.now();
            miniUndock();
        }
        return;
    }

    const inside = cur.x >= b.x - 2 && cur.x <= b.x + b.width + 2
        && cur.y >= b.y - 2 && cur.y <= b.y + b.height + 2;
    if (inside) {
        miniLastInsideTs = Date.now();
        return;
    }

    if (Date.now() < miniGraceUntil) return;

    // 窗口被拖出屏幕：先弹回完整可见，停 0.5 秒让用户看清，再执行吸附隐藏
    const beyond = b.x < wa.x - 2 || b.x + b.width > wa.x + wa.width + 2
        || b.y < wa.y - 2 || b.y + b.height > wa.y + wa.height + 2;
    if (beyond) {
        if (miniClampIntoWorkArea()) {
            miniAutoDockAt = Date.now() + 500;
            return;
        }
    }
    if (miniAutoDockAt) {
        if (Date.now() < miniAutoDockAt) return;
        miniAutoDockAt = 0;
    }

    const { side, d } = miniNearestEdge(b, wa);
    // d >= -20：贴边或已越界都算；d 越界时直接吸到该侧
    if (d < -MINI_DOCK_EDGE) return;
    // 鼠标刚离开窗口先给 0.8 秒缓冲，避免用户还在窗口边上操作就吸走
    if (Date.now() - miniLastInsideTs < 800) return;
    miniDockTo(side);
}

function startMiniDockWatcher() {
    if (miniDockTimer) return;
    miniLastInsideTs = Date.now();
    miniDockTimer = setInterval(miniDockTick, 120);
}

function stopMiniDockWatcher() {
    if (miniDockTimer) {
        clearInterval(miniDockTimer);
        miniDockTimer = null;
    }
    miniDock = null;
    miniDockFloat = null;
    miniDockExpected = null;
}

function exitMiniMode() {
    if (!mainWindow || !miniState) return false;
    const saved = miniState;
    miniState = null;
    stopMiniDockWatcher();
    // 顺序很关键：先 setMinimumSize(890,750) 会立刻把 258 宽的小窗撑大，
    // 随后 setBounds 再变一次，用户会看到两段跳变。先放大再调最小尺寸就只变一次。
    mainWindow.setResizable(true);
    mainWindow.setBounds(saved.bounds);
    mainWindow.setMinimumSize(890, 750);
    mainWindow.setAlwaysOnTop(!!saved.alwaysOnTop);
    if (process.platform === 'darwin') {
        app.dock?.show();
        mainWindow.setWindowButtonVisibility(true);
    } else {
        // 退出迷你模式恢复任务栏图标
        mainWindow.setSkipTaskbar(false);
    }
    if (saved.maximized) mainWindow.maximize();
    return true;
}

ipcMain.handle('toggle-mini-mode', (event, want) => {
    if (!mainWindow) return { error: '窗口未就绪' };
    const target = typeof want === 'boolean' ? want : !miniState;
    const ok = target ? enterMiniMode() : exitMiniMode();
    const mini = !!miniState;
    if (ok && event?.sender) event.sender.send('mini-mode-changed', mini);
    return { success: ok, mini };
});

ipcMain.handle('get-mini-mode', () => ({ mini: !!miniState }));
