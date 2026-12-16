const H = 3600000; const M = 60000;
const pad = n => String(n).padStart(2, '0');
const jstMDHM = t => { const d = new Date(t + 9 * H); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
export const jstHour = t => new Date(t + 9 * H).getUTCHours();
const sinceText = (from, now) => { const h = Math.floor((now - from) / H); return h >= 48 ? `${Math.floor(h / 24)} 日` : h >= 1 ? `${h} 時間` : `${Math.max(1, Math.floor((now - from) / M))} 分`; };
export const freshness = (at, maxMin, now) => {
  if (!Number.isFinite(at)) return { ok: false, detail: '記録なし' };
  const age = now - at;
  return age <= maxMin * M ? { ok: true, detail: '' } : { ok: false, detail: `最後の記録 ${jstMDHM(at)}（${sinceText(at, now)}前）` };
};
export const DEADLINE_WATCH = Object.freeze({ freshMin: 45 });
export const deadlineWatchChecks = (st, now, lim = DEADLINE_WATCH) => {
  if (!st || typeof st !== 'object' || st.paused === true) return [];
  const f = freshness(typeof st.okAt === 'string' ? Date.parse(st.okAt) : st.okAt, lim.freshMin, now);
  const err = st.lastError && st.lastError.code ? `（最後の失敗: ${String(st.lastError.code).slice(0, 40)}）` : '';
  const out = [{ name: 'deadline-watch', label: '期限のある課題の見張り（15 分ごと）', owner: 'office', severity: '中', ...f, detail: f.ok ? '' : `${f.detail}${err}`,
    fix: '管理者が見張りの状態と直近の失敗を確認してください。' }];
  const pend = Array.isArray(st.aiPending) ? st.aiPending.filter(x => typeof x === 'string') : [];
  if (f.ok && pend.length) out.push({ name: 'deadline-ai-pending', label: 'AI に回した期限の課題が 24 時間たっても片付かない', owner: 'office', severity: '中', ok: false,
    detail: `${pend.length} 件: ${pend.slice(0, 5).join(' / ')}`.slice(0, 300),
    fix: '管理者が見張りの状態と直近の失敗を確認してください。' });
  return out;
};
export const SEND_PROOF_WATCH = Object.freeze({ freshMin: 45 });
export const sendProofWatchChecks = (st, now, lim = SEND_PROOF_WATCH) => {
  if (!st || typeof st !== 'object' || st.paused === true) return [];
  const f = freshness(typeof st.okAt === 'string' ? Date.parse(st.okAt) : st.okAt, lim.freshMin, now);
  const err = st.lastError && st.lastError.code ? `（最後の失敗: ${String(st.lastError.code).slice(0, 40)}）` : '';
  return [{ name: 'send-proof-watch', label: '送った証拠の見張り（15 分ごと）', owner: 'office', severity: '中', ...f, detail: f.ok ? '' : `${f.detail}${err}`,
    fix: '管理者が見張りの状態と直近の失敗を確認してください。' }];
};
export const EXTERNAL_DONE_WATCH = Object.freeze({ freshMin: 75, failStreak: 2 });
const EXTERNAL_DONE_NOW = /^(resume-failed|(gh|desk):(401|403|no-token))$/;
export const externalDoneWatchChecks = (st, now, lim = EXTERNAL_DONE_WATCH) => {
  if (!st || typeof st !== 'object' || st.paused === true) return [];
  const f = freshness(typeof st.okAt === 'string' ? Date.parse(st.okAt) : st.okAt, lim.freshMin, now);
  const code = st.lastError && st.lastError.code ? String(st.lastError.code) : '';
  const err = code ? `（最後の失敗: ${code.slice(0, 60)}）` : '';
  if (f.ok && code) {
    const codes = code.split(/\s+/).filter(Boolean);
    const now1 = codes.filter(x => EXTERNAL_DONE_NOW.test(x));
    const streak = Number(st.failStreak) || 0;
    if (now1.length || streak >= lim.failStreak) {
      const owed = Number(st.resumeOwed) || 0;
      const detail = now1.length ? `最後の回が一部失敗（${codes.join('・').slice(0, 60)}）${owed ? `・止めたまま戻せていない担当 ${owed}` : ''}` : `一部の失敗が ${streak} 回続けて出ている（${codes.join('・').slice(0, 60)}）`;
      return [{ name: 'external-done-watch', label: '整合の見張り（30 分ごと）', owner: 'office', severity: '中', ok: false, detail,
        fix: '管理者が見張りの状態と直近の失敗を確認してください。' }];
    }
  }
  return [{ name: 'external-done-watch', label: '整合の見張り（30 分ごと）', owner: 'office', severity: '中', ...f, detail: f.ok ? '' : `${f.detail}${err}`,
    fix: '管理者が見張りの状態と直近の失敗を確認してください。' }];
};

export function mergeRows(company, sources) {
  if (!sources.length) throw Error('missing watch data');
  const present = sources.filter(s => s.companies[company]?.length);
  const times = (present.length ? present : sources).map(s => s.at).sort();
  return { v: 1, at: present.length ? times[0] : times.at(-1), rows: present.flatMap(s => s.companies[company]) };
}
