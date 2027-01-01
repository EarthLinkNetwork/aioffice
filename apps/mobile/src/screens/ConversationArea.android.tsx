import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {Keyboard,View} from 'react-native';
import {coveredHeight} from './coveredHeight';

// 全画面表示で adjustResize が効かない場合も、重なった分だけ内側を縮める。
export function ConversationArea({children}:{children:ReactNode}){
  const frame=useRef<View>(null);
  const [bottom,setBottom]=useState(0);
  const measure=useCallback(()=>{
    frame.current?.measureInWindow((_,y,_width,height)=>{
      setBottom(coveredHeight(y,height,Keyboard.metrics()?.screenY));
    });
  },[]);
  useEffect(()=>{
    const show=Keyboard.addListener('keyboardDidShow',measure);
    const hide=Keyboard.addListener('keyboardDidHide',()=>setBottom(0));
    return ()=>{show.remove();hide.remove()};
  },[measure]);
  return <View ref={frame} collapsable={false} style={{flex:1}} onLayout={measure}>
    <View style={{flex:1,marginBottom:bottom}}>{children}</View>
  </View>;
}
