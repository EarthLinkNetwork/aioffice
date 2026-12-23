// 色は mock（docs/mocks/mobile-app-mock.html の :root）と同じ値。明るい・暗いの両方。
import { useColorScheme, Platform } from 'react-native';
import { createContext, useContext, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

export const themes = {system:'端末に合わせる',light:'ライト',dark:'ダーク'};
export type Mode = keyof typeof themes;
export const Theme = createContext<{mode:Mode; change:(mode:Mode)=>Promise<void>}>({mode:'system',change:async()=>{}});
const key = 'aioffice.appearance';
export function useAppearance() {
  const [mode,set] = useState<Mode>('system');
  useEffect(()=>{
    let active = true;
    async function read(){
      const v = Platform.OS==='web' ? localStorage.getItem(key) : await SecureStore.getItemAsync(key);
      if(active && (v==='light'||v==='dark')) set(v);
    }
    read().catch(()=>{});
    return ()=>{active=false;};
  },[]);
  return {mode, change:async(value:Mode)=>{
    if (Platform.OS==='web') localStorage.setItem(key,value);
    else await SecureStore.setItemAsync(key,value);
    set(value);
  }};
}

const light = {
  isDark:false, green:'#21634d', tint:'#e6f0e9', action:'#214c3e', screen: '#f9f8f3', card: '#ffffff', ink: '#192e27', sub: '#5e6c65', line: '#dedfd8',
  accent: '#a44319', accentInk: '#ffffff', urgent: '#b44029', warn: '#b7791f', ok: '#2f8a57', sns: '#7a4fd0',
  chip: '#edece5', // 切り替えの地（docs/mocks/mobile-board-history-rules.html の --chip）
};
const dark: typeof light = {
  isDark:true, green:'#ace1c8', tint:'#2c493f', action:'#bfe8d4', screen: '#1a2724', card: '#243530', ink: '#faf9f3', sub: '#b7c5bf', line: '#394944',
  accent: '#ffad79', accentInk: '#0b1020', urgent: '#ff9d89', warn: '#e0a64a', ok: '#4fbf80', sns: '#a985f0',
  chip: '#30413b',
};
export type Colors = typeof light;
export function useColors(): Colors {
  const {mode} = useContext(Theme);
  const system = useColorScheme();
  return (mode==='system' ? system : mode)==='dark' ? dark : light;
}

// 札の色: mock の .pill（文字は元の色・地は 15〜18% の薄さ）
export const tone = (c: Colors, t: 'urgent' | 'money' | 'sns' | 'ok') => {
  const fg = t === 'urgent' ? c.urgent : t === 'money' ? c.warn : t === 'sns' ? c.sns : c.ok;
  return { fg, bg: fg + (t === 'money' ? '2e' : '26') };
};

export const font = { ui: 'MPLUS1p_400Regular', bold: 'MPLUS1p_700Bold', heavy: 'MPLUS1p_800ExtraBold', dot: 'DotGothic16_400Regular' };
