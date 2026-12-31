<template>
  <div class="titlebar" v-if="isElectron && !isMac && $route.name !== 'VideoPlayer'">
    <div class="window-controls">
      <button class="control-btn" @click="minimizeWindow" title="最小化">
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5 H10" stroke="currentColor" stroke-width="1" /></svg>
      </button>
      <button class="control-btn" @click="maximizeWindow" title="最大化">
        <svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1" /></svg>
      </button>
      <button class="control-btn close" @click="closeWindow" title="关闭">
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 0 L10 10 M10 0 L0 10" stroke="currentColor" stroke-width="1" /></svg>
      </button>
    </div>
  </div>
</template>

<script setup>
const isElectron = typeof window !== 'undefined' && typeof window.electron !== 'undefined';
const isMac = isElectron && window.electron.platform == 'darwin';
const closeWindow = () => window.electron.ipcRenderer.send('window-control', 'close');
const minimizeWindow = () => window.electron.ipcRenderer.send('window-control', 'minimize');
const maximizeWindow = () => window.electron.ipcRenderer.send('window-control', 'maximize');
</script>

<style lang="scss" scoped>
/* Windows 常规标题栏按钮：无边框矩形 + 线性图标，宽度吃满右侧 138px，
   图标颜色跟主题文字色走（currentColor），关闭键悬停用系统惯例红。 */
.titlebar {
  -webkit-app-region: no-drag;
  height: 32px;
  display: flex;
  justify-content: flex-end;
  align-items: stretch;
  z-index: 100;
  position: fixed;
  top: 0;
  right: 0;
}

.window-controls {
  -webkit-app-region: no-drag;
  display: flex;
  height: 32px;
}

.control-btn {
  -webkit-app-region: no-drag;
  width: 46px;
  height: 100%;
  border: none;
  padding: 0;
  margin: 0;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--text-color);
  transition: background-color 0.15s ease;

  &:hover {
    background-color: rgba(128, 128, 128, 0.25);
  }

  &:focus {
    outline: none;
  }

  &:active {
    background-color: rgba(128, 128, 128, 0.4);
  }

  &.close:hover {
    background-color: #e81123;
    color: #fff;
  }
}
</style>
