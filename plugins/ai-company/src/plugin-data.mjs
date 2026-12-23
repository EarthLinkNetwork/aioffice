// 別の plugin の worker の data を、画面から読む hook（本体の公開の口 POST /api/plugins/:plugin の id/data/:key）。
// 本体がログインした人の会社の権限を確かめてから worker に渡す（SDK の usePluginData と同じ確かめ方・同じ答えの形）。
// ある plugin の画面の部品（board の BoardPage など）を、別の plugin（ai-company）の画面の中で使う時に usePluginData の代わりに渡す。
import { useCallback, useEffect, useRef, useState } from 'react';
import { readPluginData } from './api.mjs';

export const pluginDataHook = pluginKey => function useOtherPluginData(key, params) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const sig = JSON.stringify(params ?? null), seq = useRef(0);
  const load = useCallback(() => {
    const my = ++seq.current;
    readPluginData(pluginKey, key, JSON.parse(sig)).then(
      data => { if (my === seq.current) setState({ data, loading: false, error: null }); },
      error => { if (my === seq.current) setState(s => ({ data: s.data, loading: false, error })); });
  }, [key, sig]);
  useEffect(() => { setState({ data: null, loading: true, error: null }); load(); return () => { seq.current++; }; }, [load]);
  return { ...state, refresh: load };
};
