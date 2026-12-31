import { ref } from 'vue';
import { get } from '../../utils/request';
import { MoeAuthStore } from '../../stores/store';


export function useHelpers(t) {
  const isInputFocused = ref(false);
  
  // 环境检测
  const isElectron = () => {
    return typeof window !== 'undefined' && typeof window.electron !== 'undefined';
  };
  
  // 音量滚轮处理
  const handleVolumeScroll = (event, volume, changeVolume) => {
    event.preventDefault();
    const delta = Math.sign(event.deltaY) * -1;
    volume.value = Math.min(Math.max(volume.value + delta * 10, 0), 100);
    changeVolume();
  };
  
  // 检查输入框焦点
  const checkFocus = () => {
    isInputFocused.value = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
  };
  
  // 键盘快捷键处理
  const handleKeyDown = (event, handlers, isInputFocused) => {
    if(isInputFocused) return;
    
    switch (event.code) {
      case 'Space':
        event.preventDefault();
        handlers.togglePlayPause();
        break;
      case 'ArrowLeft':
        handlers.playSongFromQueue('previous');
        break;
      case 'ArrowRight':
        handlers.playSongFromQueue('next');
        break;
      case 'Escape':
        if(handlers.showLyrics){
          handlers.toggleLyrics();
        }
        break;
    }
  };
  
  // 桌面歌词控制
  const desktopLyrics = () => {
    if (!isElectron()) return;
    
    let savedConfig = JSON.parse(localStorage.getItem('settings')) || {};
    if(!savedConfig?.desktopLyrics) savedConfig.desktopLyrics = 'off';
    let action = savedConfig?.desktopLyrics === 'off' ? 'display-lyrics' : 'close-lyrics';
    window.electron.ipcRenderer.send('desktop-lyrics-action', action);
    savedConfig.desktopLyrics = action === 'display-lyrics' ? 'on' : 'off';
    localStorage.setItem('settings', JSON.stringify(savedConfig));
    window.electron.ipcRenderer.send('save-settings', JSON.parse(JSON.stringify(savedConfig)));
  };
  
  // 节流函数
  const throttle = (func, delay) => {
    let lastTime = 0;
    return function (...args) {
      const now = Date.now();
      if (now - lastTime >= delay) {
        lastTime = now;
        func.apply(this, args);
      }
    };
  };
  
  // 获取VIP
  const getVip = async (force = false) => {
    if (typeof MoeAuthStore !== 'function') return;

    const MoeAuth = MoeAuthStore();
    if (!MoeAuth.isAuthenticated) return;

    const todayKey = new Date().toLocaleDateString('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit'
    }).replace(/\//g, '-');
    const lastVipDate = localStorage.getItem('lastVipRequestDate');

    if (!force && lastVipDate === todayKey) {
      return;
    }

    // 失败退避：同一天内如果刚失败过，10 分钟内不再重试，避免刷接口
    const lastFailAt = Number(localStorage.getItem('lastVipFailAt') || 0);
    if (!force && lastFailAt && Date.now() - lastFailAt < 10 * 60 * 1000) {
      return false;
    }

    try {
      const res = await get('/youth/day/vip', {
        receive_day: todayKey
      });
      // 1 = 领取成功；131001 = 今天已经领过。这两种才算"今天办完了"。
      const code = Number(res?.status) === 1 ? 1 : Number(res?.error_code);
      if (code === 1 || code === 131001) {
        await new Promise(resolve => setTimeout(resolve, 500));
        await get('/youth/day/vip/upgrade').catch(() => { /* 升级失败不影响畅听权益 */ });
        // 关键：只有真正领到（或已领过）才写"今天已办"。
        // 原来这行在 try 外面，请求失败/被风控也会标记，导致当天再也不重试，
        // 表现就是"自动签到没生效 → 一整天取流都提示需要验证"。
        localStorage.setItem('lastVipRequestDate', todayKey);
        localStorage.removeItem('lastVipFailAt');
        return true;
      } else {
        console.warn('[VIP] 今日签到未成功，10 分钟后可重试:', code || res?.error);
        localStorage.setItem('lastVipFailAt', String(Date.now()));
      }
    } catch (error) {
      console.error('领取VIP失败:', error);
      localStorage.setItem('lastVipFailAt', String(Date.now()));
      return false;
    }
  };
  
  return {
    isInputFocused,
    isElectron,
    handleVolumeScroll,
    checkFocus,
    handleKeyDown,
    desktopLyrics,
    throttle,
    getVip
  };
}
