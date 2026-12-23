import type { TokenStore } from './http';

// 複数のクライアントで同じ保存先を使う。比較と削除の間に新しいサインインを挟まない。
export function sessionStore(store: TokenStore) {
  let writes = Promise.resolve();
  function enqueue<T>(work: () => Promise<T>) {
    const result = writes.then(work);
    writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  return {
    get: () => writes.then(() => store.get()),
    setIfEmpty: (value: string, signal: AbortSignal) => enqueue(async () => {
      if (await store.get() || signal.aborted) return false;
      await store.set(value);
      if (!signal.aborted) return true;
      await store.clear();
      return false;
    }),
    set: (value: string) => enqueue(() => store.set(value)),
    clear: () => enqueue(() => store.clear()),
    clearIfCurrent: (expected: string, signal?: AbortSignal) =>
      enqueue(async () => {
        if ((await store.get()) !== expected || signal?.aborted) return false;
        await store.clear();
        return true;
      }),
  };
}
