import { READ_TIMEOUT_MS } from './http.ts';

type Result<T> = { ok: true; value: T } | { ok: false };

// 保存情報の読み出しのように AbortSignal を受け取らない処理にも期限を設ける。
// 再試行・デモへの切り替えで破棄された画面に応答を返さない。
export function runStartup<T>(
  request: (signal: AbortSignal) => Promise<T>,
  receive: (result: Result<T>) => void,
  timeout = READ_TIMEOUT_MS,
): () => void {
  const controller = new AbortController();
  let active = true;
  function finish(result: Result<T>) {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    if (!result.ok) controller.abort();
    receive(result);
  }
  const timer = setTimeout(() => finish({ ok: false }), timeout);
  void (async () => {
    try {
      const value = await request(controller.signal);
      finish({ ok: true, value });
    } catch {
      finish({ ok: false });
    }
  })();
  return () => {
    active = false;
    clearTimeout(timer);
    controller.abort();
  };
}
