import { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import type { HttpClient } from '../notify/http';
import type { Me } from '../notify/client';
import type { PendingPair } from '../notify/device-pair';
import { parseBindLink, parseDeviceLink } from '../notify/bind-link';
import { Btn, T } from '../ui';
import { useColors } from '../theme';

const refreshMs = 2500;
const unreadable = 'このQRコードでは接続できません。パソコンで「スマホとつなぐ」を開いてください。';

export function DevicePair({
  client,
  initial,
  close,
  connected,
}: {
  client: HttpClient;
  initial: string | null;
  close(): void;
  connected(me: Me): void;
}) {
  const c = useColors();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState(initial);
  const [pending, setPending] = useState<PendingPair | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const scanned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancel() {
    controller.current?.abort();
    clearTimeout(timer.current);
  }
  useEffect(() => cancel, []);
  function scan(data: string) {
    if (scanned.current) return;
    scanned.current = true;
    const value = parseDeviceLink(data);
    if (value) setCode(value);
    else
      setError(
        parseBindLink(data)
          ? 'このQRコードはサインイン用です。パソコン側を更新するか、戻ってサインインしてください。'
          : unreadable,
      );
  }
  async function start() {
    if (!code || controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    const failed = () => {
      if (active.signal.aborted) return;
      setError(
        '接続を確認できませんでした。接続済みの端末はそのままにしてください。通信を確認し、パソコンに今回の承認待ちが残っていれば「断る」を押して、新しいQRコードを表示してください。',
      );
      setBusy(false);
    };
    try {
      const pair = await client.pairDevice(code, active.signal);
      if (active.signal.aborted) return;
      setPending(pair);
      const poll = async () => {
        if (active.signal.aborted) return;
        try {
          const me = await pair.check();
          if (active.signal.aborted) return;
          if (me) connected(me);
          else timer.current = setTimeout(poll, refreshMs);
        } catch {
          failed();
        }
      };
      timer.current = setTimeout(poll, refreshMs);
    } catch {
      failed();
    }
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 24, gap: 18, justifyContent: 'center', flexGrow: 1 }}>
      <T weight="heavy" style={{ fontSize: 23, lineHeight: 36 }}>
        {pending && !error ? 'パソコンで確認' : 'QRコードで接続'}
      </T>
      {error ? (
        <T style={{ color: c.urgent }}>{error}</T>
      ) : pending ? (
        <>
          <T>{pending.company} の「スマホとつなぐ」に表示される番号と照合してください。</T>
          <View style={{ paddingVertical: 20 }}>
            {/* 本文用の固定行高を継承せず、数字の高さは端末のフォントに任せる。 */}
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={{
                color: c.ink,
                textAlign: 'center',
                fontSize: 36,
                fontWeight: '700',
                fontVariant: ['tabular-nums'],
                letterSpacing: 4,
              }}
            >
              {pending.comparison}
            </Text>
          </View>
          <T>
            番号と会社が一致したら、パソコンで「つなぐ」を押してください。接続後は自動で受信箱が開きます。
          </T>
        </>
      ) : code ? (
        <>
          <T>自分のパソコンに表示したQRコードですか？ 次に、両方の画面で番号を確認します。</T>
          <Btn
            variant="primary"
            label={busy ? '確認中…' : '番号を表示する'}
            disabled={busy}
            onPress={start}
          />
        </>
      ) : (
        <>
          <T>パソコンで「AI Office」→「スマホとつなぐ」を開き、表示されたQRコードを読み取ります。</T>
          {permission?.granted ? (
            <CameraView
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              style={{ width: '100%', aspectRatio: 1, borderRadius: 22, overflow: 'hidden' }}
              onBarcodeScanned={(event) => scan(event.data)}
              onMountError={() =>
                setError('カメラを開けませんでした。標準カメラでもQRコードを読み取れます。')
              }
            />
          ) : permission?.canAskAgain === false ? (
            <Btn
              label="設定でカメラを許可"
              onPress={() => {
                Linking.openSettings().catch(() => setError('端末の設定でカメラを許可してください。'));
              }}
            />
          ) : (
            <Btn
              variant="primary"
              label="カメラを開く"
              onPress={() => {
                requestPermission().catch(() => setError('カメラを使用できません。'));
              }}
            />
          )}
        </>
      )}
      <Btn
        label={busy ? '接続をやめる' : '戻る'}
        onPress={() => {
          cancel();
          close();
        }}
      />
    </ScrollView>
  );
}
