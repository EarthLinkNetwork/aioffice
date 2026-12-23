// 1 つの発言。標準 3-2（6 行を超える発言は畳む）と 3-3（Markdown を整える・横スクロールにしない）
import {useState} from 'react';
import {Linking,Platform,Pressable,ScrollView,View} from 'react-native';
import {T} from '../ui';
import {useColors} from '../theme';
import type {ChatMessage} from '../notify/client';
import {CUT_H,LINE_H,isLong,mdBlocks,mdInline} from './md';

const mono=Platform.OS==='ios'?'Menlo':'monospace';
function Line({text,color,bold}:{text:string;color:string;bold?:boolean}){
 return <T selectable weight={bold?'bold':'ui'} style={{fontSize:15,lineHeight:LINE_H,color}}>{mdInline(text).map((s,i)=>
   s.t==='b'?<T key={i} weight="bold" style={{fontSize:15,lineHeight:LINE_H,color}}>{s.v}</T>
   :s.t==='code'?<T key={i} style={{fontSize:14,lineHeight:LINE_H,color,fontFamily:mono}}>{s.v}</T>
   :s.t==='link'?<Link key={i} url={s.url} text={s.v} color={color}/>
   :s.v)}</T>;
}
function Link({url,text,color}:{url:string;text:string;color:string}){
 return <T href={url} onPress={()=>{Linking.openURL(url).catch(()=>{})}} style={{fontSize:15,lineHeight:LINE_H,color,textDecorationLine:'underline'}}>{text}</T>;
}
export function Md({text,color,line}:{text:string;color:string;line:string}){
 return <View style={{gap:6}}>{mdBlocks(text).map((b,i)=>{
   if(b.type==='ul'||b.type==='ol')return <View key={i} style={{gap:2}}>{b.items.map((x,j)=><View key={j} style={{flexDirection:'row',gap:6}}>
     <T style={{fontSize:15,lineHeight:LINE_H,color}}>{b.type==='ol'?`${b.start+j}.`:'・'}</T><View style={{flex:1}}><Line text={x} color={color}/></View></View>)}</View>;
   if(b.type==='table')return <View key={i} style={{borderTopWidth:1,borderColor:line}}>{b.rows.map((r,j)=><View key={j} style={{flexDirection:'row',borderBottomWidth:1,borderColor:line}}>
     {Array.from({length:Math.max(...b.rows.map(x=>x.length))},(_,k)=><View key={k} style={{flex:1,paddingVertical:4,paddingRight:6}}><Line text={r[k]??''} color={color} bold={j===0}/></View>)}</View>)}</View>;
   if(b.type==='code')return <View key={i} style={{borderWidth:1,borderColor:line,borderRadius:8,padding:8}}><T selectable style={{fontSize:13,lineHeight:20,color,fontFamily:mono}}>{b.text}</T></View>;
   if(b.type==='quote')return <View key={i} style={{borderLeftWidth:3,borderColor:line,paddingLeft:8}}><Line text={b.text} color={color}/></View>;
   return <Line key={i} text={b.text} color={color} bold={b.type==='h'}/>;
 })}</View>;
}
// hold: 広げる・たたむ時に、一番下へ動かさない（読んでいる所を保つ）
export function Bubble({m,hold}:{m:ChatMessage;hold?:()=>void}){
 const c=useColors();
 const [open,setOpen]=useState(false);
 const [long,setLong]=useState(false);
 if(m.role==='system')return <T style={{alignSelf:'center',fontSize:11,color:c.sub}}>{m.text}</T>;
 const me=m.role==='me',bg=me?c.accent:c.card,cut=long&&!open;
 return <View style={{alignSelf:me?'flex-end':'flex-start',maxWidth:'82%',gap:2}}>
   <View style={{backgroundColor:bg,borderWidth:me?0:1,borderColor:c.line,borderRadius:16,...(me?{borderBottomRightRadius:4}:{borderBottomLeftRadius:4}),paddingHorizontal:11,paddingVertical:8}}>
     <View>
       {/* 中の高さは ScrollView で測る。View の maxHeight の中だと、iOS では 1 段落の高さが上限に丸められて「長い」と分からない */}
       <ScrollView scrollEnabled={false} style={{flexGrow:0,maxHeight:open?undefined:long?CUT_H:CUT_H+LINE_H/2}} onContentSizeChange={(_,h)=>setLong(isLong(h))}>
         <Md text={m.text} color={me?c.accentInk:c.ink} line={me?c.accentInk+'66':c.line}/></ScrollView>
       {cut?<View pointerEvents="none" style={{position:'absolute',left:0,right:0,bottom:0,height:LINE_H,backgroundColor:bg,opacity:0.65}}/>:null}
     </View>
   </View>
   {long?<Pressable accessibilityRole="button" onPress={()=>{hold?.();setOpen(v=>!v)}} style={{minHeight:44,minWidth:88,justifyContent:'center',alignSelf:me?'flex-end':'flex-start'}}>
     <T weight="bold" style={{fontSize:13,color:c.green}}>{open?'たたむ':'続きを見る'}</T></Pressable>:null}
 </View>;
}
