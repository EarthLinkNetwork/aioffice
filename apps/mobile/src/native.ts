// 端末の部品（保存・ブラウザ・乱数・push）。ここだけが expo の native module を import する。
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { resolveConnection, oncePerLaunch } from './notify/connection';
import { createHttpClient, type HttpClient } from './notify/http';
import { makePkce } from './notify/pkce';
import { ownsPush, foregroundBehavior, openThreads, pushEnv, tapTargetOf, type PushDeps, type PushTarget } from './notify/push-logic';

export const receivesPush=ownsPush(Platform.OS, Application.applicationId, Constants.expoConfig?.extra?.beta===true);

export async function openConnection() {
  const extra = Constants.expoConfig?.extra;
  if (!extra?.notifyBaseUrl) throw Error('通知の接続先がありません');
  const connection = await resolveConnection({
    notifyBaseUrl: extra.notifyBaseUrl,
    testFlightInternalOnly: Platform.OS === 'ios' && extra.testFlightInternalOnly === true,
    previousNotifyBaseUrl: extra.previousNotifyBaseUrl,
  }, SecureStore);
  const speechScope=async()=>{
    const session=await connection.store.get();
    if(!session)return null;
    return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify([connection.baseUrl,session]));
  };
  return { previous: connection.previous, client: Object.assign(createRealClient(connection),{speechScope}) };
}

const createRealClient = ({ baseUrl, store }: Awaited<ReturnType<typeof resolveConnection>>): HttpClient => createHttpClient({
  baseUrl, store,
  devicePlatform: Platform.OS === 'android' ? 'android' : 'ios',
  deviceToken: !receivesPush ? undefined : async () => String((await Notifications.getDevicePushTokenAsync()).data),
  pkce: () => makePkce({
    randomBytes: n => Crypto.getRandomBytesAsync(n),
    sha256: async d => new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, d as BufferSource)),
  }),
  openAuth: async (url, redirect) => {
    const r = await WebBrowser.openAuthSessionAsync(url, redirect);
    return r.type === 'success' ? r.url : null;
  },
});

export const pushDeps = (client: HttpClient): PushDeps => ({
  async requestPermission() {
    // Android 13 以降は、通知のチャンネルが無いと許可の問いが出ない。届いた通知もこのチャンネル（id default）に入る
    if (Platform.OS === 'android') await ensureAndroidChannel();
    let s = await Notifications.getPermissionsAsync();
    if (s.status !== 'granted' && s.canAskAgain) s = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
    return s.status === 'granted';
  },
  // Expo の push サービスの token ではなく、生の device token（iPhone は APNs・Android は FCM の登録 token）
  async getToken() { return String((await Notifications.getDevicePushTokenAsync()).data); },
  // APNs の宛先（sandbox / production）。Android（FCM）には宛先の区別が無いので production を送る（notify は android では使わない）
  async env() { return Platform.OS === 'android' ? 'production' : pushEnv(await Application.getIosPushNotificationServiceEnvironmentAsync().catch(() => null), __DEV__); },
  register: (t, e, b) => client.registerDevice(t, e, b),
});

// Android の通知のチャンネル（notify は channel_id default で送る）。何度呼んでも同じ
export const ensureAndroidChannel = (): Promise<unknown> =>
  Notifications.setNotificationChannelAsync('default', {
    name: '判断と返事',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
  }).catch(() => undefined);

// token が変わった時に呼ばれる（APNs が token を替えた時）
export const onPushTokenChange = (cb: (token: string) => void) => {
  const s = Notifications.addPushTokenListener(t => cb(String(t.data)));
  return () => s.remove();
};

// 通知を押した時。閉じていたアプリを押して開いた時は、起動の最初に 1 回だけ返す
const initialNotification = oncePerLaunch(() => Notifications.getLastNotificationResponseAsync());
export function onNotificationOpen(cb: (t: PushTarget) => void): () => void {
  const handled = new Set<string>();
  const handle = (r: Notifications.NotificationResponse | null) => {
    if (!r || handled.has(r.notification.request.identifier)) return;
    handled.add(r.notification.request.identifier);
    const t = tapTargetOf(r.notification.request.content, r.notification.request.trigger);
    if (t) cb(t);
  };
  initialNotification().then(handle).catch(() => undefined);
  const s = Notifications.addNotificationResponseReceivedListener(handle);
  return () => s.remove();
}

// アプリを開いている間に届いた通知を出すかどうか。expo-notifications は handler が無いと、開いている間の通知を出さない
// （banner も音も無い）。受信箱など別の画面にいる間に担当の返事が来ても気づけなかった（2026-12-05・06）。
// 開いている話と同じ話の返事だけ出さず、ほかは banner・音つきで出す（foregroundBehavior）。何度呼んでも登録は 1 回
let handlerInstalled = false;
export function installForegroundHandler(): void {
  if (handlerInstalled) return;
  handlerInstalled = true;
  Notifications.setNotificationHandler({
    handleNotification: async n => foregroundBehavior(tapTargetOf(n.request.content, n.request.trigger), openThreads.list()),
  });
}

// アプリを開いている間に届いた通知（話の返事なら、開いている話を読み直す）
export function onNotificationReceived(cb: (t: PushTarget) => void): () => void {
  const s = Notifications.addNotificationReceivedListener(n => {
    const t = tapTargetOf(n.request.content, n.request.trigger);
    if (t) cb(t);
  });
  return () => s.remove();
}

// ホーム画面のバッジを件数に合わせる（0 で消す）。失敗しても画面は止めない
export const setBadge = (n: number): Promise<unknown> => !receivesPush ? Promise.resolve() : Notifications.setBadgeCountAsync(n).catch(() => undefined);
