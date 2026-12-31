import {Pressable,View} from 'react-native';
import {useColors} from '../theme';
import {T} from '../ui';

export function Recommendation() {
  const c=useColors();
  return <View style={{alignSelf:'flex-start',borderRadius:7,backgroundColor:c.green,paddingHorizontal:9,paddingVertical:3}}>
    <T weight="bold" style={{color:c.screen,fontSize:14}}>★ 推奨</T>
  </View>;
}
export function AnswerOption({ label, reason, note, selected, onPress, disabled, emphasis, multi }: { label: string; note?: string; reason?: string; selected: boolean; onPress: () => void; disabled?: boolean; multi?: boolean; emphasis?: boolean }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole={multi?"checkbox":"radio"} accessibilityState={{ checked: selected, disabled }}
      style={({ pressed }) => ({ borderWidth: selected || emphasis ? 2 : 1, borderColor: selected ? c.accent : emphasis ? c.green : c.line, backgroundColor: emphasis ? c.tint : c.card, borderRadius: 14, padding: 13, gap: 6, opacity: disabled ? 0.45 : pressed ? 0.6 : 1 })}>
      {emphasis?<Recommendation/>:null}
      <View style={{flexDirection:'row',gap:10}}>
        <T weight="bold" style={{color:selected?c.accent:c.sub,fontSize:18,lineHeight:25}}>{multi?(selected?'☑':'□'):(selected?'◉':'○')}</T>
        <T weight="bold" style={{flex:1,fontSize:16,lineHeight:25}}>{label}</T>
      </View>
      {reason?<T style={{color:c.green}}>理由　{reason}</T>:null}
      {note && note!==reason ? <T style={{ color: c.sub, fontSize: 14 }}>{note}</T> : null}
    </Pressable>
  );
}
