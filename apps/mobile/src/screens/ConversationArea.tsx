import {useRef,useState,type ReactNode} from 'react';
import {KeyboardAvoidingView,Platform,View} from 'react-native';

// ヘッダー・安全域・文字サイズによって上端が変わる。画面座標を親の座標へ合わせる。
// Android は OS の resize を使い、キーボードの高さを二度引かない。
export function ConversationArea({children}:{children:ReactNode}){
  const frame=useRef<View>(null);
  const [top,setTop]=useState(0);
  return <View ref={frame} collapsable={false} style={{flex:1}}
    onLayout={()=>frame.current?.measureInWindow((_,y)=>setTop(y))}>
    <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined}
      keyboardVerticalOffset={top} style={{flex:1}}>
      {children}
    </KeyboardAvoidingView>
  </View>;
}
