import {Pressable,View} from 'react-native';
import {T} from '../ui';
import {useColors} from '../theme';

export function Seg({ items, value, onPick }: { items: [string, string][]; value: string; onPick: (v: string) => void }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: c.chip, borderRadius: 12, padding: 3, gap: 3 }} accessibilityRole="tablist">
      {items.map(([k, label]) => (
        <Pressable key={k} onPress={() => onPick(k)} accessibilityRole="tab" accessibilityState={{ selected: value === k }}
          style={{ flex: label.length > 4 ? 1.35 : label.length < 3 ? 0.8 : 1, minHeight:44, alignItems: 'center', justifyContent:'center', paddingVertical: 6, borderRadius: 9, backgroundColor: value === k ? c.action : 'transparent' }}>
          <T weight={value === k ? 'bold' : 'ui'} style={{ textAlign:"center", fontSize: 14, color: value === k ? c.screen : c.sub }}>{label}</T>
        </Pressable>
      ))}
    </View>
  );
}
