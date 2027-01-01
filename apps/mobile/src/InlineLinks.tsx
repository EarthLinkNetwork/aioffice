import { createContext, useContext, type ReactNode } from 'react';
import { Linking, Platform, Text, type GestureResponderEvent } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { displayParts, type linkNames, webTarget } from './links';

export const LinkNotice = createContext<(message: string) => void>(() => {});
export const IssuePage = createContext<string | undefined>(undefined);
export const LinkTitles = createContext<ReturnType<typeof linkNames>|undefined>(undefined);
export const ExactText = createContext(false);

export function useOpenLink() {
  const notify = useContext(LinkNotice);
  const issue = useContext(IssuePage);
  return async (value: string) => {
    const url = webTarget(value, issue);
    if (!url) return notify('開けるリンクではありません');
    try { await Linking.openURL(url); }
    catch { notify('リンクを開けませんでした'); }
  };
}

export function InlineLink({url, children}: {url: string; children: ReactNode}) {
  const open = useOpenLink();
  const notify = useContext(LinkNotice);
  const copy = async (e: GestureResponderEvent) => {
    e.stopPropagation();
    try { if (await Clipboard.setStringAsync(url)) return notify('リンクをコピーしました'); }
    catch { /* 下で通知 */ }
    notify('コピーできませんでした');
  };
  const props = Platform.OS === 'web'
    ? {href:url, hrefAttrs:{target:'_blank',rel:'noopener noreferrer'}, onPress:(e: GestureResponderEvent)=>e.stopPropagation()}
    : {onPress:(e: GestureResponderEvent)=>{e.stopPropagation(); void open(url);}, onLongPress:copy};
  return <Text {...props} accessibilityRole="link" accessibilityHint="タップで開く、長押しでリンクをコピー"
    style={{textDecorationLine:'underline'}}>{children}</Text>;
}

// 一覧のカード・回答ボタンと本文中のリンクは別の操作。入力欄には使わない。
export function useLinkedText(children: ReactNode, enabled: boolean) {
  const issue = useContext(IssuePage);
  const titles = useContext(LinkTitles);
  const exact = useContext(ExactText);
  const notify = useContext(LinkNotice);
  const format = (child: ReactNode): {content: ReactNode; linked: boolean} => {
    if (Array.isArray(child)) {
      const items = child.map(format);
      return {content:items.map(x=>x.content),linked:items.some(x=>x.linked)};
    }
    if (typeof child === 'string' && /https?:\/\/|\/(?:issues|approvals|attachments)\//i.test(child)) {
      const list = displayParts(child, issue, exact, titles);
      if (list.some(x=>x.t==='link')) {
        return {linked:true, content:list.map((part,i) => part.t === 'text' ? part.v
          : <InlineLink key={i} url={part.url}>{part.v}</InlineLink>)};
      }
    }
    return {content:child,linked:false};
  };
  const result = enabled ? format(children) : {content:children,linked:false};
  const copyText = async (e: GestureResponderEvent) => {
    e.stopPropagation();
    try {
      if (typeof children==='string' && await Clipboard.setStringAsync(children)) return notify('原文をコピーしました');
    } catch { /* 下で通知 */ }
    notify('コピーできませんでした');
  };
  const copy = result.linked && typeof children==='string' ?
    <Text accessibilityRole="button" onPress={copyText} style={{fontSize:13,textDecorationLine:'underline'}}>　原文をコピー</Text> : null;
  return {...result,copy};
}
