import type { DailyTimes, Overview } from '../notify/client';
import { READ_TIMEOUT_MS } from '../notify/http.ts';

export type DailyState = {
  phase: 'loading' | 'ready' | 'empty' | 'failed';
  edition: DailyTimes | null;
};

export function webEdition(url: string): string | null {
  try {
    const link = new URL(url);
    return link.protocol === 'https:' && link.hostname && !link.username && !link.password ? link.href : null;
  } catch { return null; }
}

function parseEdition(overview: Overview | null): DailyTimes | null {
  if (overview === null || overview.dailyTimes === null) return null;
  const d = overview.dailyTimes;
  if (!d || typeof d.edition !== 'string' || !d.edition.trim() ||
      ![d.today, d.events, d.news].every(xs => Array.isArray(xs) && xs.every(x => typeof x === 'string'))) {
    throw new Error('invalid edition');
  }
  return d;
}

// 1 回のログインと 1 つの会社に閉じる。タブを離れても最後に読めた号だけをメモリに残す。
export function createDailyReader(read: (deny: () => void) => Promise<Overview | null>, timeoutMs = READ_TIMEOUT_MS) {
  let state: DailyState = { phase: 'loading', edition: null };
  const listeners = new Set<() => void>();
  function update(phase: DailyState['phase'], edition = state.edition) {
    state = { phase, edition };
    listeners.forEach(f => f());
  }
  let generation = 0, lastSuccess = 0;
  let stop: (() => void) | undefined;
  function cancel() {
    stop?.();
    stop = undefined;
  }
  async function reload() {
    cancel();
    // 認証情報を読む段や、abort 後も返らない通信を含め、画面が待つ時間に上限を置く。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      stop = () => reject(new Error('stopped'));
      timer = setTimeout(stop, timeoutMs);
    });
    const current = stop;
    const request = ++generation;
    // タブを離れた後の拒否でも、より新しい取得が成功していなければ前の号を消す。
    function deny() {
      if (request < lastSuccess) return;
      if (stop === current) cancel();
      update(stop ? 'loading' : 'failed', null);
    }
    update('loading');
    try {
      const d = parseEdition(await Promise.race([read(deny), deadline]));
      if (stop !== current) return;
      lastSuccess = request;
      update(d ? 'ready' : 'empty', d);
    } catch {
      if (stop === current) update('failed');
    } finally {
      clearTimeout(timer);
      if (stop === current) stop = undefined;
    }
  }
  return {
    reload, cancel, snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
