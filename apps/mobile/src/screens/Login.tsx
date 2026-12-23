import appConfig from '../../app.json';
// ⑧ サインイン（mock の renderLogin・初めて開いた時・タブは出さない）。方法の名前はサーバーが返す。
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useColors } from '../theme';
import { Btn, T } from '../ui';

import { Brand } from './Desk';
export function Login({
  provider,
  onSignIn,
  onDemo,
  onScan,
  failed,
  onRetry,
}: {
  failed: boolean;
  onRetry: () => void;
  onDemo: () => void;
  onScan?: () => void;
  provider: string;
  onSignIn: () => Promise<void>;
}) {
  const c = useColors();
  const [busy, setBusy] = useState(false);
  const [signInError, setSignInError] = useState(false);
  const signIn = async () => {
    setBusy(true);
    setSignInError(false);
    try {
      await onSignIn();
    } catch {
      setSignInError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ flex: 1, justifyContent: 'center', gap: 14, paddingHorizontal: 20 }}>
      <View
        style={{
          width: 72,
          height: 72,
          borderRadius: 18,
          backgroundColor: '#192723',
          alignItems: 'center',
          justifyContent: 'center',
          alignSelf: 'center',
        }}
        importantForAccessibility="no-hide-descendants"
      >
        <Brand size={62} />
      </View>
      <T weight="heavy" style={{ fontSize: 20, textAlign: 'center' }}>
        {appConfig.expo.name}
      </T>
      {onScan && <>
        <T style={{ fontSize: 14, color: c.sub, textAlign: 'center' }}>
          パソコンの「スマホとつなぐ」に表示したQRコードで接続できます。
        </T>
        <Btn variant="primary" label="QRコードで接続" disabled={busy} onPress={onScan} />
      </>}
      {failed ? (
        <>
          <T style={{ textAlign: 'center' }}>接続できませんでした。通信環境を確認してください。</T>
          <Btn variant="primary" label="もう一度試す" onPress={onRetry} />
        </>
      ) : !provider ? (
        <>
          <ActivityIndicator color={c.accent} />
          <T style={{ textAlign: 'center' }}>サインイン状態を確認しています…</T>
        </>
      ) : (
        <>
          <Btn label={`${provider} でサインイン`} disabled={busy} onPress={signIn} />
          {signInError && (
            <T style={{ color: c.urgent }}>サインインできませんでした。もう一度お試しください。</T>
          )}
          <T style={{ fontSize: 13, color: c.sub, textAlign: 'center' }}>
            すでにアカウントで接続した方は、同じアカウントでサインインしてください。
          </T>
        </>
      )}
      <Btn label="デモを試す" disabled={busy} onPress={onDemo} />
    </View>
  );
}
