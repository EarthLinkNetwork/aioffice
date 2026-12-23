// クライアント側の会話処理。生の会話はここから外に出さない。
const skip =
  /(?:保存|記録|学習|メモ)しない|覚えない|忘れて|今回だけ|一時的|仮に|秘密|暗証|パスワード|認証コード|https?:|@|[0-9]{7,}|[a-z0-9_-]{32,}|password|secret|token|bearer|api[_ -]?key|do not (?:save|remember)/i;
const limits = { topic: 200, summary: 500, facts: 4, queryWords: 6 };
const kinds = new Map([
  ['好み', 'preference'],
  ['教訓', 'lesson'],
  ['決定', 'decision'],
]);
export function observations(message) {
  if (message.length > 4000 || skip.test(message)) return [];
  const out = [];
  for (const sentence of message.split(/[。\n]/)) {
    const s = sentence.trim();
    if (
      !s ||
      /[?？「」『』"<>]|かもしれ|たぶん|一旦|検討|ですか$|ますか$|でしょうか$|だろうか$|しないで|例えば|例として|たとえば|ならば|場合は/.test(
        s,
      )
    )
      continue;
    const style = s.match(
      /^(今後|これから|訂正)[、,:： ]*は?(.{1,80}?)(?:書いて|答えて|回答して)(?:ください)?$/u,
    );
    if (style) {
      out.push({
        title: '回答の書き方',
        text: style[2],
        kind: 'preference',
        intent: style[1] === '訂正' ? 'correction' : 'record',
      });
      if (out.length === limits.facts) break;
      continue;
    }
    const m = s.match(
      /^(?:(今後の?|これからの?|決定|好み|教訓|訂正)[、,:： ]*)?(.+?)は(.+?)(?:に(決定|変更|訂正)(?:しました|します|した)?|で(お願いします|統一)|が(好きです|好き|いいです|いい)|と(覚えておいて|記録して|する|します|決めた)|に(して|してください))?$/u,
    );
    if (!m) continue;
    const [, label, topic, value, verb, request, preference, remember, change] = m;
    if (
      !kinds.has(label) &&
      label !== '訂正' &&
      !verb &&
      !request &&
      !preference &&
      !remember &&
      !(change && label)
    )
      continue;
    const title = topic.trim(),
      text = value.trim();
    if (!title || !text || title.length > limits.topic || text.length > limits.summary) continue;
    const correction = label === '訂正' || verb === '変更' || verb === '訂正';
    out.push({
      title,
      text,
      kind: kinds.get(label) || (preference || request ? 'preference' : 'decision'),
      intent: correction ? 'correction' : 'record',
    });
    if (out.length === limits.facts) break;
  }
  return out;
}

export function mcpCall(client) {
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent) throw Error('library_operation_failed');
    return result.structuredContent;
  };
}

// answer receives evidence only. Never extract facts from the model's answer or retrieved documents.
export async function libraryTurn({
  message,
  source,
  call,
  answer,
  learning = true,
  query,
  extract = observations,
}) {
  const bypass = message.length > 4000 || skip.test(message);
  const terms = message.match(/[\p{Script=Han}]{2,}|[\p{Script=Katakana}ー]{2,}|[A-Za-z][\w-]+/gu) || [];
  const topic = (query ?? terms.slice(0, limits.queryWords).join(' ')).trim().slice(0, 300);
  let rows = [],
    status = 'skipped';
  if (!bypass && topic && !skip.test(topic)) {
    try {
      const found = await call('search', { query: topic });
      if (!Array.isArray(found.results)) throw Error('bad_result');
      rows = found.results;
      status = 'searched';
    } catch {
      status = 'unavailable';
    }
  }
  const response = await answer(structuredClone(rows), { status });
  const changes = [];
  if (!learning || bypass || status === 'unavailable') return { answer: response, changes, status };
  try {
    const facts = await extract(message);
    for (const fact of facts.slice(0, limits.facts)) {
      try {
        const { title, text, kind, intent } = fact;
        if ([title, text, source].some((x) => typeof x !== 'string' || !x.trim() || skip.test(x))) continue;
        const candidates = rows.filter((r) => r.kind === 'note' && r.title === title);
        if (candidates.length > 1) {
          changes.push({ state: 'ambiguous' });
          continue;
        }
        const before = candidates[0];
        if (before) {
          const current = await call('fetch', { id: before.id });
          if (current.revision !== before.revision) {
            changes.push({ state: 'conflict' });
            continue;
          }
        }
        const target = before ? { id: before.id, revision: before.revision } : {};
        const saved = await call('learn', {
          title,
          text,
          kind,
          source,
          ...target,
          intent: !before && intent === 'correction' ? 'review' : intent,
        });
        changes.push(saved.state ? saved : { state: 'failed' });
      } catch {
        changes.push({ state: 'failed' });
      }
    }
  } catch {
    changes.push({ state: 'failed' });
  }
  return { answer: response, changes, status };
}
