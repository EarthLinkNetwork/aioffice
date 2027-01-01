import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {TextInput,View} from 'react-native';
import {Btn,Sec,T} from '../ui';
import {useColors} from '../theme';
import {configure,status,transcribe,type Scope} from './cloud';
import {Cloud} from './speechContext';

type Control={retry:()=>void;known:boolean;enabled:boolean;save:(key:string|null)=>Promise<void>};
const Settings=createContext<Control|null>(null);
export function Speech({scope,children}:{scope?:Scope;children:ReactNode}){
 const [state,set]=useState<Awaited<ReturnType<typeof status>>>();
 const writing=useRef(false);
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  let live=true;
  if(scope)status(scope).then(s=>{if(live)set(s)}).catch(()=>{});
  return ()=>{live=false};
 },[scope,attempt]);
 const generation=state?.generation;
 const save=async(key:string|null)=>{
  if(!scope||!state?.id||writing.current)throw Error();
  writing.current=true;
  try{
   set(await configure(scope,state.id,key));
  }catch{set(undefined);throw Error();
  }finally{writing.current=false}
 };
 return <Settings.Provider value={scope?{retry:()=>retry(n=>n+1),known:!!state?.id,enabled:!!generation,save}:null}>
  <Cloud.Provider value={scope&&generation?(raw,signal)=>transcribe(scope,raw,signal,generation):undefined}>{children}</Cloud.Provider>
 </Settings.Provider>
}

export function SpeechSettings(){
 const control=useContext(Settings);
 const [key,edit]=useState('');
 const [error,report]=useState('');
 const [saving,lock]=useState(false);
 const c=useColors();
 const apply=async(value:string|null)=>{
  if(!control||saving)return;
  lock(true);edit('');report('');
  try{await control.save(value)}catch{report('変更を確認できませんでした。再読み込みしてください')}
  finally{lock(false)}
 };
 return <Sec title="日本語の音声入力">
  <View style={{gap:10}}>
   <T weight="bold">{control&&!control.known?'設定を確認できないため端末内で処理します':control?.enabled?'端末内 ＋ クラウド高精度認識':'端末内のみ（初期設定）'}</T>
   <T>録音中は端末で文字を表示します。クラウドを有効にすると、停止後（30秒の自動停止を含む）に毎回、録音全体を端末から OpenAI（api.openai.com）の gpt-transcribe に送ります。チャットには自動送信しません。</T>
   <T>本人の OpenAI API に従量課金されます（目安 1分 0.0045 米ドル）。送信後の取消では課金を取り消せません。通信に失敗した場合は端末の結果を使います。</T>
   <T>キーはこの端末の保護領域に保存し、現在のログインでのみ使います。無効にするとキーを削除します。</T>
   {!control?<T>この接続ではクラウド設定を利用できません。</T>:!control.known?<Btn label="設定を再読み込み" onPress={control.retry}/>:control.enabled?
    <Btn disabled={saving} label="無効にしてキーを削除" onPress={()=>apply(null)}/>:
    <>
     <TextInput secureTextEntry autoCorrect={false} autoCapitalize="none" autoComplete="off" importantForAutofill="no"
       accessibilityLabel="本人の OpenAI API キー" placeholder="本人の OpenAI API キー" placeholderTextColor={c.sub}
       editable={!saving} value={key} onChangeText={edit} style={{color:c.ink,minHeight:48,paddingHorizontal:10,backgroundColor:c.chip}}/>
     <Btn disabled={saving||!key.trim()} label="録音の送信に同意して有効にする" onPress={()=>apply(key.trim())}/>
    </>}
   {error?<T>{error}</T>:null}
  </View>
 </Sec>
}
