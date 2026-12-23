import type { Office } from './client';
import { sessionStore } from './session-store.ts';

type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};
type Endpoints = { notifyBaseUrl: string; previousNotifyBaseUrl?: string; testFlightInternalOnly?: boolean };
const stores = new WeakMap<Storage, Map<string, ReturnType<typeof sessionStore>>>();
const currentKey = 'aioffice.appToken.production';
const previousKey = 'aioffice.appToken';
const switched = 'aioffice.productionSelected';

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw Error('接続先を確認してください');
  return value;
}

// 1.1.10 以前のサインインを継続する場合に限り、以前の接続を使う。
// 通信結果による切り替えはしない。保存先はクライアントを作った時点で固定する。
export async function resolveConnection(config: Endpoints, storage: Storage) {
  const current = endpoint(config.notifyBaseUrl);
  const selected = await storage.getItemAsync(switched);
  // 内部配布では稼働中の会社に再接続できる。一般版を選んだ端末は巻き戻さない。
  const internal = config.testFlightInternalOnly && !selected && !(await storage.getItemAsync(currentKey));
  const previous = !internal && !selected && !(await storage.getItemAsync(currentKey)) &&
    !!(await storage.getItemAsync(previousKey));
  const baseUrl = previous || internal ? endpoint(config.previousNotifyBaseUrl ?? '') : current;
  if ((previous || internal) && baseUrl === current) throw Error('以前の接続先を確認してください');
  if (!internal && !previous && !selected) await storage.setItemAsync(switched, '1');
  const key = previous || internal ? previousKey : currentKey;
  const byKey = stores.get(storage) ?? new Map<string, ReturnType<typeof sessionStore>>();
  stores.set(storage, byKey);
  const slot = internal ? 'internal' : key;
  const store = byKey.get(slot) ?? sessionStore({
    get: () => storage.getItemAsync(key),
    set: async value => {
      if (previous) throw Error('新しいサインインには本番の接続が必要です');
      await storage.setItemAsync(key, value);
    },
    clear: () => storage.deleteItemAsync(key),
  });
  byKey.set(slot, store);
  return { previous, baseUrl, store };
}

export const canOpenNotification = (offices: Office[], id: string) =>
  offices.some(o => o.id === id);

// 起動時の URL を読む権利は最初の画面だけに渡す。再ログインに持ち越さない。
export function oncePerLaunch<T>(read: () => Promise<T | null>) {
  let consumed = false;
  return async () => {
    if (consumed) return null;
    consumed = true;
    return read();
  };
}
