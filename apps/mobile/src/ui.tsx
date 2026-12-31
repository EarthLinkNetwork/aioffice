// 画面に共通の部品（mock の .appbar・.sec・.btn・.pill・.sheet・.toast）
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type TextStyle, type ViewStyle } from 'react-native';
import { LinkNotice, useLinkedText } from './InlineLinks';
import { font, tone, useColors } from './theme';
import type { CardTag } from './card';

export const FontsReady = createContext(false);

export function T({ style, children, weight = 'ui', numberOfLines, selectable, onPress, plain }: { style?: TextStyle | TextStyle[]; children: ReactNode; weight?: keyof typeof font; numberOfLines?: number; selectable?: boolean; onPress?: () => void; plain?: boolean }) {
  const c = useColors();
  const {content,linked,copy} = useLinkedText(children,!onPress && !plain);
  const ready = useContext(FontsReady);
  return <Text onPress={onPress} accessibilityRole={onPress ? 'link' : undefined} selectable={selectable && !linked} numberOfLines={numberOfLines} style={[{ color: c.ink, fontFamily: ready ? font[weight] : undefined, fontWeight: !ready && (weight === 'bold' || weight === 'heavy') ? '700' : undefined, fontSize: 14, lineHeight: 21 }, style as TextStyle]}>{content}{selectable ? copy : null}</Text>;
}

// 上の帯（mock の .bar）: 戻る・題・右の小さい文字（「履歴 ›」「会社の名前 ▾」「⚙️」など）
export type BarAction = { label: string; onPress: () => void; a11y?: string };
export function AppBar({ title, onBack, backLabel, actions = [] }: { title: string; onBack?: () => void; backLabel?: string | null; actions?: BarAction[] }) {
  const c = useColors();
  return (
    <View style={s.appbar}>
      {onBack && backLabel ? <Pressable onPress={onBack} accessibilityRole="button" hitSlop={8}><T style={{ color: c.accent, fontSize: 15 }}>{backLabel}</T></Pressable> : null}
      <T weight="heavy" style={{ fontSize: 19, flexShrink: 1 }} numberOfLines={1}>{title}</T>
      <View style={{ flex: 1 }} />
      {actions.map(a => (
        <Pressable key={a.label} onPress={a.onPress} accessibilityRole="button" accessibilityLabel={a.a11y ?? a.label} hitSlop={8}>
          <T style={{ fontSize: a.label === '⚙️' ? 17 : 12.5, color: c.sub }}>{a.label}</T>
        </Pressable>
      ))}
    </View>
  );
}

// 丸い頭文字（mock の .av）
export function Avatar({ name, color }: { name: string; color: string }) {
  const c = useColors();
  return (
    <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
      <T weight="bold" style={{ fontSize: 13, color: c.accentInk }}>{Array.from(name)[0] ?? ''}</T>
    </View>
  );
}

// 小さい札（mock の .chip）
export function Chip({ label, color }: { label: string; color?: string }) {
  const c = useColors();
  return (
    <View style={{ borderWidth: 1, borderColor: c.line, borderRadius: 999, paddingHorizontal: 9, backgroundColor: c.card, alignSelf: 'flex-start' }}>
      <T style={{ fontSize: 11, lineHeight: 18, color: color ?? c.sub }}>{label}</T>
    </View>
  );
}

export function Sec({ title, children, variant }: { title?: string; children: ReactNode; variant?: 'rec' | 'warn' }) {
  const c = useColors();
  const border = variant === 'rec' ? c.accent + '73' : variant === 'warn' ? c.sns + '80' : c.line;
  return (
    <View style={{ backgroundColor: c.card, borderWidth: 1, borderColor: border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}>
      {title ? <T weight="bold" style={{ fontSize: 11.5, letterSpacing: 0.7, color: c.sub }}>{title}</T> : null}
      {children}
    </View>
  );
}

export function Pill({ tag }: { tag: CardTag }) {
  const c = useColors(); const { fg, bg } = tone(c, tag.tone);
  // 題の文の中に並べる（mock: 札の後ろに題が続いて折り返す）
  return <View style={{ backgroundColor: bg, borderRadius: 6, paddingHorizontal: 6, marginRight: 4, transform: [{ translateY: 3 }] }}><T weight="bold" style={{ fontSize: 10.5, lineHeight: 17, color: fg }}>{tag.label}</T></View>;
}

export function Btn({ label, onPress, variant, disabled, style, small }: { label: string; onPress: () => void; variant?: 'primary' | 'danger'; disabled?: boolean; style?: ViewStyle; small?: boolean }) {
  const c = useColors();
  const primary = variant === 'primary';
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [{ borderRadius: 12, paddingVertical: small ? 4 : 11, paddingHorizontal: small ? 10 : 0, alignItems: 'center', borderWidth: 1, borderColor: primary ? c.accent : c.line, backgroundColor: primary ? c.accent : c.card, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 }, style]}>
      <T plain weight="bold" style={{ fontSize: small ? 12 : 14, color: primary ? c.accentInk : variant === 'danger' ? c.urgent : c.ink }}>{label}</T>
    </Pressable>
  );
}

// タブ用の線画。端末の絵文字フォントや文字サイズで形が変わらないようにする。
function TabIcon({id,color,selected}:{id:string;color:string;selected:boolean}) {
  const line=selected?2:1.5;
  const stroke={borderColor:color,borderWidth:line};
  const rect=(left:number,top:number,width:number,height:number,radius=1)=>
    <View style={{position:'absolute',left,top,width,height,borderRadius:radius,...stroke}}/>;
  const bar=(left:number,top:number,width:number,angle=0)=>
    <View style={{position:'absolute',left,top,width,height:line,backgroundColor:color,borderRadius:1,transform:[{rotate:angle+'deg'}]}}/>;
  return <View accessible={false} style={{width:24,height:25}}>
    {id==='inbox'?<>
      {bar(5,4,14)}{bar(0,9,10,-75)}{bar(14,9,10,75)}
      {bar(3,13,6)}{bar(15,13,6)}{bar(8,14,4,45)}{bar(12,14,4,-45)}
      <View style={{position:'absolute',left:3,top:13,width:18,height:7,...stroke,borderTopWidth:0,borderBottomLeftRadius:2,borderBottomRightRadius:2}}/>
    </>:id==='secretary'?<>
      {rect(3,3,18,17,9)}{bar(2,18,6,-65)}{bar(3,19,6,-15)}
    </>:id==='tasks'?<>
      {rect(4,5,16,16,2)}{bar(4,9,16)}{bar(6,4,5,90)}{bar(13,4,5,90)}
      {bar(8,15,4,45)}{bar(10,14,7,-42)}
    </>:id==='daily'?<>
      {rect(5,4,16,17,2)}{bar(-3,13,12,90)}{bar(9,8,8)}{bar(9,12,8)}{bar(9,16,5)}
    </>:<>
      {rect(4,3,11,18)}{rect(14,8,7,13)}
      {bar(7,7,5)}{bar(7,11,5)}{bar(7,15,5)}{bar(16,11,3)}{bar(16,15,3)}
    </>}
  </View>;
}
export function TabBar({ tabs, current, onPress }: { tabs: { id: string; icon: string; label: string; badge?: number }[]; current: string; onPress: (id: string) => void }) {
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  return (
    <View key={fontScale} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.screen }} accessibilityRole="tablist">
      {tabs.map(t => {
        const on = t.id === current;
        return (
          <Pressable key={t.id} accessibilityLabel={t.badge ? t.label + " " + t.badge + "件" : t.label} onPress={() => onPress(t.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={{ flex: 1, alignItems: 'center', minHeight: 56, paddingTop: 10, paddingBottom: 4 }}>
            <TabIcon id={t.id} color={on?c.accent:c.sub} selected={on}/>
            <T weight={on ? 'bold' : 'ui'} style={{ fontSize: 11, color: on ? c.accent : c.sub }}>{t.label}</T>
            {t.badge ? <View style={{ position: 'absolute', top: 3, left: '50%', marginLeft: 8, backgroundColor: c.accent, borderRadius: 4, width:8, height:8 }} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

// 選択肢（mock の .opt: 左寄せ・名前と小さい説明・選ぶと枠が accent）
// emphasis: 推奨の選択肢（太い accent の枠・薄い accent の地・太字で目立たせる）
export function Opt({ label, note, selected, onPress, disabled, emphasis, multi }: { label: string; note?: string; selected: boolean; onPress: () => void; disabled?: boolean; multi?: boolean; emphasis?: boolean }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole={multi?"checkbox":"radio"} accessibilityState={{ checked: selected, disabled }}
      style={({ pressed }) => ({ borderWidth: selected || emphasis ? 2 : 1, borderColor: selected || emphasis ? c.accent : c.line, backgroundColor: emphasis ? c.accent + '1a' : c.card, borderRadius: 12, paddingHorizontal: 12, paddingVertical: emphasis ? 12 : 9, gap: 1, opacity: disabled ? 0.45 : pressed ? 0.6 : 1 })}>
      <T weight={emphasis ? 'bold' : undefined}>{label}</T>
      {note ? <T style={{ color: c.sub, fontSize: 11.5 }}>{note}</T> : null}
    </Pressable>
  );
}

export function Sheet({ visible, onClose, onDismiss, children }: { onDismiss?:()=>void; visible: boolean; onClose: () => void; children: ReactNode }) {
  const c = useColors();
  const [notice,setNotice] = useState<string|null>(null);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismiss}>
      <LinkNotice.Provider value={setNotice}>
      {/* 小窓の中の文字の欄（却下の理由など）がキーボードに隠れないよう、キーボードの分だけ小窓を押し上げる（2026-11-16 実機で理由が書けなかった） */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable accessible={false} style={{ flex: 1, backgroundColor: '#0007', justifyContent: 'flex-end' }} onPress={onClose}>
          <Pressable accessible={false} onPress={() => {}} style={{ backgroundColor: c.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingHorizontal: 14, paddingTop: 16, paddingBottom: 34, gap: 10 }}>
            {children}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
      <Toast message={notice} onDone={()=>setNotice(null)} />
      </LinkNotice.Provider>
    </Modal>
  );
}

export function Toast({ message, onDone }: { message: string | null; onDone: () => void }) {
  const c = useColors(); const op = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!message) return;
    op.setValue(1);
    const t = setTimeout(() => Animated.timing(op, { toValue: 0, duration: 200, useNativeDriver: true }).start(onDone), 2200);
    return () => clearTimeout(t);
  }, [message]);
  if (!message) return null;
  return (
    <Animated.View accessibilityLiveRegion="polite" style={{ position: 'absolute', left: 12, right: 12, bottom: 30, opacity: op, backgroundColor: c.ink, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 }}>
      <T style={{ color: c.screen, fontSize: 13 }}>{message}</T>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  appbar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 4, paddingBottom: 8 },
});
