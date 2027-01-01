import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ScrollView,View,type GestureResponderEvent} from 'react-native';
import {useColors} from '../theme';
import {T} from '../ui';
import {kanbanColumns,KANBAN_COLUMNS,type TItem} from '../tasks/logic';
import {boardMove,dropColumn,edgeSpeed,laneGap,movable} from '../tasks/board';
import type {SendInput} from '../tasks/useTasks';

type Card=TItem & {sent?:boolean};
type Drag={card:Card; originX:number; originY:number; x:number; y:number; left:number; top:number; height:number; width:number; ready:boolean};
type Props={items:Card[];tree:TItem[];renderCard:(card:Card)=>ReactNode;quick:(card:Card)=>void;
 onSend:(request:SendInput)=>void;onDrag:(dragging:boolean)=>void};

export function TaskBoard({items,tree,renderCard,quick,onSend,onDrag}:Props){
 const c=useColors();
 const scroll=useRef<ScrollView>(null);
 const frame=useRef<View>(null);
 const offset=useRef(0);
 const drag=useRef<Drag|null>(null);
 const [width,setWidth]=useState(0);
 const [over,setOver]=useState<number|null>(null);
 const [ghost,setGhost]=useState<{id:string;title:string;x:number;y:number}|null>(null);
 const [error,setError]=useState('');
 const hold=useRef<ReturnType<typeof setTimeout>|null>(null);
 const timer=useRef<ReturnType<typeof setInterval>|null>(null);
 const stride=Math.round(width*.79)+laneGap;
 const max=Math.max(0,stride*KANBAN_COLUMNS.length-laneGap-width);
 const latest=useRef({items,tree});
 latest.current={items,tree};
 function cancel(){
   if(hold.current)clearTimeout(hold.current);
   if(timer.current)clearInterval(timer.current);
   timer.current=null;drag.current=null;setGhost(null);setOver(null);onDrag(false);
 }
 useEffect(()=>()=>{if(hold.current)clearTimeout(hold.current);
   if(timer.current)clearInterval(timer.current);drag.current=null;onDrag(false)},[width,onDrag]);
 function column(d:Drag){
   if(!d.ready||d.y<d.top||d.y>d.top+d.height||d.width!==width)return null;
   return dropColumn(d.x-d.left,offset.current,stride,width);
 }
 function track(d:Drag){
   setOver(column(d));
   setGhost({id:d.card.id,title:d.card.title,x:d.x-d.left,y:d.y-d.top});
 }
 function begin(card:Card,e:GestureResponderEvent){
   const {pageX:x,pageY:y}=e.nativeEvent;
   const d:Drag={card,x,y,originX:x,originY:y,left:0,top:0,width,height:0,ready:false};
   drag.current=d;setError('');
   hold.current=setTimeout(()=>{
   if(drag.current!==d)return;
   onDrag(true);
   frame.current?.measureInWindow((left,top,w,height)=>{
     if(drag.current!==d)return;
     if(!height||Math.abs(width-w)>1){cancel();return}
     Object.assign(d,{left,top,height,ready:true}); track(d);
     timer.current=setInterval(()=>{
       if(drag.current!==d)return;
       const speed=edgeSpeed(d.x-d.left,width);
       if(Math.abs(d.x-d.originX)<6||!speed||d.y<top||d.y>top+height)return;
       const next=Math.max(0,Math.min(max,offset.current+speed));
       if(next!==offset.current){
         offset.current=next;scroll.current?.scrollTo({x:next,animated:false});setOver(column(d));
       }
     },24);
   });
   },300);
 }
 function end(e:GestureResponderEvent){
   const d=drag.current;
   if(!d)return;
   d.x=e.nativeEvent.pageX;d.y=e.nativeEvent.pageY;
   const at=column(d);
   cancel();
   if(Math.hypot(d.x-d.originX,d.y-d.originY)<6 && (!d.ready||KANBAN_COLUMNS[at??-1]===d.card.status)){
     const now=latest.current.items.find(x=>x.id===d.card.id);
     if(now && movable(now,latest.current.tree))quick(now);
     return;
   }
   if(at==null||KANBAN_COLUMNS[at]===d.card.status)return;
   const now=latest.current.items.find(x=>x.id===d.card.id);
   const request=boardMove(d.card,now,KANBAN_COLUMNS[at],latest.current.tree);
   if(request)onSend(request);
   else setError('移動中に内容が変わりました。更新してからもう一度お試しください。');
 }
 return <>
  <T style={{fontSize:12,color:c.sub}}>横にスワイプで列を切替　·　⠿ を長押しして移動</T>
  {error?<View accessibilityRole="alert"><T style={{color:c.urgent}}>{error}</T></View>:null}
  <View ref={frame} collapsable={false} onLayout={e=>{const w=e.nativeEvent.layout.width;if(width!==w){cancel();setWidth(w)}}}>
   <ScrollView horizontal ref={scroll} scrollEnabled={!ghost} snapToInterval={stride} decelerationRate="fast"
    scrollEventThrottle={16} onScroll={e=>{offset.current=e.nativeEvent.contentOffset.x}}
    contentContainerStyle={{gap:laneGap,paddingBottom:12}}>
    {kanbanColumns(items,tree).map((col,index)=>
     <View key={col.status} testID={'lane-'+col.status} style={{width:stride-laneGap,minHeight:300,padding:10,gap:12,borderRadius:18,
      borderWidth:1,borderColor:over===index?c.accent:c.line,backgroundColor:c.screen}}>
      <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}>
       <T weight="bold" style={{fontSize:16,color:over===index?c.accent:c.green}}>{col.label}</T><T style={{color:c.sub}}>{col.items.length}</T>
      </View>
      {!col.items.length?<View style={{padding:16,borderStyle:'dashed',borderWidth:1,borderColor:c.line,borderRadius:14,minHeight:130,justifyContent:'center'}}>
       <T style={{textAlign:'center',fontSize:13,color:c.sub}}>{ghost?'ここに移動':'この列にはまだありません'}</T></View>:null}
      {col.items.map(card=><View key={card.id} style={{opacity:ghost?.id===card.id ? 0.4 : 1,borderWidth:1,borderColor:c.line,borderRadius:14,backgroundColor:c.card,overflow:'hidden'}}>
       {renderCard(card)}
       {movable(card,tree)?<View style={{borderTopWidth:1,borderColor:c.line,flexDirection:'row',justifyContent:'flex-end'}}>
        <View accessible accessibilityRole="button" accessibilityLabel={card.title+'の移動先を選ぶ'} onAccessibilityTap={()=>quick(card)}
         style={{minHeight:44,minWidth:90,alignItems:'center',justifyContent:'center'}}
         onStartShouldSetResponder={()=>true} onResponderGrant={e=>begin(card,e)}
         onResponderMove={e=>{const d=drag.current;if(!d)return;d.x=e.nativeEvent.pageX;d.y=e.nativeEvent.pageY;if(d.ready)track(d);else if(Math.hypot(d.x-d.originX,d.y-d.originY)>9)cancel()}}
         onResponderTerminationRequest={()=>!drag.current?.ready} onResponderTerminate={cancel} onResponderRelease={end}>
          <T style={{fontSize:14,color:c.green}}>⠿　移動</T>
        </View></View>:null}
      </View>)}
     </View>)}
   </ScrollView>
   {ghost?<View pointerEvents="none" style={{position:'absolute',left:Math.min(Math.max(0,ghost.x-92),Math.max(0,width-184)),top:Math.max(0,ghost.y-64),width:184,padding:12,borderRadius:14,backgroundColor:c.action}}>
    <T weight="bold" style={{color:c.screen}} numberOfLines={2}>{ghost.title}</T>
   </View>:null}
  </View>
 </>;
}
