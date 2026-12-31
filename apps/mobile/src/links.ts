// 表示用だけ。本文、返信値、コピー元、ブラウザに渡す絶対 URL を書き換えない。
export type Part = { t: 'text'; v: string; source?:string } | { t: 'link'; v: string; url: string; source: string };

export function webTarget(value: string, issueUrl?: string) {
  if (!value || /[\s\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)) return;
  try {
    if (/^https?:\/\/[^/?#]/i.test(value)) {
      const u = new URL(value);
      if (!u.hostname || u.username || u.password) return;
      return value;
    }
    // 会社の課題ページからだけ同じサイト・同じ会社の相対先を解決する。
    if (!issueUrl || !/^\/(?!\/)/.test(value) || /\/(?:\.|%2e){1,2}(?:\/|$|[?#])/i.test(value)) return;
    const base = new URL(issueUrl);
    const company = /^\/([\w-]+)\/issues\/[^/]+\/?$/.exec(base.pathname)?.[1];
    if (!company || base.protocol !== 'https:' || base.username || base.password) return;
    if (value.startsWith('/'+company+'/') || /^\/api\/attachments\/[\w-]+\/content(?:[?#]|$)/.test(value))
      return base.origin + value;
  } catch { return; }
}

// 閉じ括弧は URL 内の対応する開き括弧まで。Slack の | 以降はラベル。
const start = /\[([^\]\n]{1,256})\]\((?=https?:\/\/|\/)|<(?=https?:\/\/)|https?:\/\/|\/(?=(?:[\w-]+\/(?:issues|approvals)|api\/attachments)\/)/gi;
function endOf(s: string, at: number, marked: boolean) {
  let i = at, depth = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (/[\s<>"`|]/.test(c) || (!marked && /[、。，！？「」『』（）【】]/.test(c))) break;
    if (c === '(') depth++;
    if (c === ')' && depth-- === 0) break;
  }
  if (!marked) while (i > at && /[.,!;:'\]]/.test(s[i-1])) i--;
  return i;
}

export function parts(text: string, issueUrl?: string): Part[] {
  const re = new RegExp(start);
  const out: Part[] = [];
  let last = 0, m;
  while ((m = re.exec(text))) {
    const md = !!m[1], slack = m[0] === '<';
    const bold = !md && !slack && m.index >= 2 && text.slice(m.index-2,m.index)==='**';
    const at = md || slack ? re.lastIndex : m.index;
    if (!md && !slack && text[at] === '/' && at && !/[\s(（「:：]/.test(text[at-1])) continue;
    let end = endOf(text, at, md || slack);
    const wrapped = !md && !slack && text.slice(end-2,end)==='**' &&
      /\*\*[^*\n]*$/.test(text.slice(last,m.index));
    const begin = wrapped && bold ? m.index-2 : m.index;
    if (wrapped) end-=2;
    const value = text.slice(at, end);
    const url = webTarget(value, issueUrl);
    let stop = wrapped ? end + 2 : end, label = m[1];
    if (md && text[end] === ')') stop++;
    else if (slack) {
      const suffix = /^(?:\|([^<>\n]{0,256}))?>/.exec(text.slice(end, end + 258));
      if (!suffix) continue;
      stop += suffix[0].length;
      label = suffix[1];
    } else if (md) continue;
    re.lastIndex = Math.max(re.lastIndex, stop);
    if (!url || value.endsWith('…')) continue;
    if (begin > last) {
      const original = text.slice(last,begin);
      if (wrapped && !bold) out.push({t:'text',v:original.replace(/\*\*([^*\n]*)$/,'$1'),source:original});
      else out.push({t:'text',v:original});
    }
    out.push({t:'link', v:label || value, url, source:text.slice(begin,stop)});
    last = stop;
  }
  if (last < text.length) out.push({ t:'text', v:text.slice(last) });
  return out;
}

export function shortLink(url: string, label = '') {
  const u = new URL(url);
  const host = (u.protocol === 'http:' ? 'http://' : '') + u.host;
  const name = label.trim();
  if (name && !/https?:\/\/|^\/|[\u202a-\u202e\u2066-\u2069]/i.test(name))
    return (name.length > 24 ? Array.from(name).slice(0,22).join('')+'…' : name)+'（'+host+'）';
  if (/\.pdf$/i.test(u.pathname)) return 'PDFを開く（'+host+'）';
  if (/^\/archives\//.test(u.pathname) && u.hostname.endsWith('.slack.com')) return '元の投稿（'+host+'）';
  return host;
}

// 同じ表示名が続いても、違うリンクは番号で区別する。
export function linkNames(links: {label:string;url:string}[]) {
  const names = new Map<string,Map<string,number>>();
  for (const {label,url} of links) {
    if (!webTarget(url)) continue;
    const key = shortLink(url,label);
    const urls = names.get(key) ?? new Map<string,number>();
    if (!urls.has(url)) urls.set(url,urls.size+1);
    names.set(key,urls);
  }
  return (url:string,label:string) => {
    if (!webTarget(url)) return label;
    const key = shortLink(url,label);
    const urls = names.get(key);
    return key + (urls && urls.size>1 && urls.has(url) ? ' '+urls.get(url) : '')+' ↗';
  };
}

export function namesForText(text: string, issueUrl?:string, buttons:{label:string;url:string}[] = []) {
  return linkNames(parts(text,issueUrl).flatMap(x=>x.t==='link'?[{label:x.v,url:x.url}]:[]).concat(buttons));
}

export function displayParts(text: string, issueUrl?: string, exact = false, names?: ReturnType<typeof linkNames>) {
  const list = parts(text,issueUrl);
  const title = names ?? linkNames(list.flatMap(x=>x.t==='link'?[{label:x.v,url:x.url}]:[]));
  for (const item of list) {
    if (exact && item.source) item.v=item.source;
    if (item.t === 'link') item.v = exact ? item.source : title(item.url,item.v);
  }
  return list;
}
