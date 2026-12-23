// AI カンパニーの画面の会社ごとの設定（純関数）。会社に固有の物（費用などの枠・オフィスや日刊の置き場・部署の分け方）は
// 画面のコードに書かず、ここから差し込む。仕様 docs/design/2026-12-19-ai-company-console.md §決まった事 6
// 設定は plugin_config（会社ごと）。worker の data「settings」が publicSettings を通して画面に渡す。

const str = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : typeof v === 'number' ? String(v) : '');
export const TONES = ['ok', 'warn', 'bad', 'muted'];
const FRAMES_MAX = 20, ROWS_MAX = 10, CHARTS_MAX = 2, SERIES_MAX = 2, POINTS_MAX = 120;

// 同じ origin の path だけを受ける（// と \ は別の host に解けるので断る）。{companyId} は画面が今の会社の id に置き換える
export function samePath(v) {
  const s = str(v, 1000);
  return s.startsWith('/') && !/^\/[/\\]/.test(s) && !/[\u0000-\u0020\u007f\\]/.test(s) ? s : null;
}

const pillOf = p => { const text = str(p?.text, 60); return text ? { text, tone: TONES.includes(p?.tone) ? p.tone : 'muted' } : null; };

// 推移のグラフ。日の名前（labels）と同じ並びの値（points）。数でない値は「無い」（null）にして 0 にしない。値が 1 つも無い線・グラフは出さない
const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export function chartOf(raw) {
  const title = str(raw?.title, 80), labels = (Array.isArray(raw?.labels) ? raw.labels : []).slice(-POINTS_MAX).map(l => str(l, 20));
  const cut = Array.isArray(raw?.labels) ? raw.labels.length - labels.length : 0;
  const series = (Array.isArray(raw?.series) ? raw.series : []).slice(0, SERIES_MAX)
    .map(s => ({ name: str(s?.name, 40), points: labels.map((_, i) => finite(s?.points?.[i + cut])) })).filter(s => s.name && s.points.some(v => v !== null));
  if (!title || !labels.length || !series.length) return null;
  const base = finite(raw?.base?.value);
  return { title, labels, series, unit: str(raw?.unit, 10), good: ['up', 'down'].includes(raw?.good) ? raw.good : null, base: base === null ? null : { label: str(raw.base.label, 40) || '基準', value: base } };
}

// 枠の中身。設定に直に置いた物と、url の口が返した物の両方をこの形にそろえる
export function frameBody(raw) {
  const rows = (Array.isArray(raw?.rows) ? raw.rows : []).slice(0, ROWS_MAX).map(r => ({ text: str(r?.text), pill: pillOf(r?.pill) })).filter(r => r.text);
  const charts = (Array.isArray(raw?.charts) ? raw.charts : []).slice(0, CHARTS_MAX).map(chartOf).filter(Boolean);
  return { big: str(raw?.big, 40) || null, pill: pillOf(raw?.pill), charts, rows, note: str(raw?.note, 300) || null, at: str(raw?.at, 40) || null, href: samePath(raw?.href) };
}

// 差し込む枠の記述子。中身は、設定に直に置く（big・pill・rows）か、同じ origin の口（url・例 /api/plugins/<別の plugin>/api/v1/frame?companyId={companyId}）から読む
export function frameOf(raw) {
  const id = str(raw?.id, 60), title = str(raw?.title, 80);
  if (!id || !title) return null;
  const order = Number(raw?.order);
  return { id: `x:${id}`, title, src: str(raw?.src, 40) || 'plugin', size: raw?.size === 'wide' ? 'wide' : 'normal', order: Number.isFinite(order) ? order : 100, custom: true, url: samePath(raw?.url), body: frameBody(raw) };
}

export function publicSettings(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  return {
    officeUrl: samePath(c.officeUrl),
    dailyUrl: samePath(c.dailyUrl),
    dailyEmbed: c.dailyEmbed === true,
    departments: (Array.isArray(c.departments) ? c.departments : []).map(d => ({ name: str(d?.name, 60), agentIds: (Array.isArray(d?.agentIds) ? d.agentIds : []).filter(x => typeof x === 'string' && x) })).filter(d => d.name && d.agentIds.length),
    frames: (Array.isArray(c.frames) ? c.frames : []).slice(0, FRAMES_MAX).map(frameOf).filter(Boolean),
    hiddenFrames: (Array.isArray(c.hiddenFrames) ? c.hiddenFrames : []).filter(x => typeof x === 'string'),
  };
}

const PILL = { type: 'object', properties: { text: { type: 'string' }, tone: { type: 'string', enum: TONES } } };
export const SETTINGS_SCHEMA = {
  type: 'object',
  properties: {
    officeUrl: { type: 'string', title: 'Path on this origin of the office view shown in the AI office menu and, reduced, on the dashboard (empty: the office plugin and its floor plan)' },
    dailyUrl: { type: 'string', title: 'Path on this origin of the daily edition (empty: this company has no daily edition)' },
    dailyEmbed: { type: 'boolean', default: false, title: 'Show the daily edition inside the console (only when its server allows framing from this origin). Off: a button opens it in a new tab' },
    departments: { type: 'array', title: 'Departments of this company. Agents not listed go to "other"', items: { type: 'object', required: ['name', 'agentIds'], properties: { name: { type: 'string' }, agentIds: { type: 'array', items: { type: 'string' } } } } },
    hiddenFrames: { type: 'array', title: 'Built-in dashboard frames to leave out (decide, activity, office, secretary, attention, mytasks, deptwork)', items: { type: 'string' } },
    frames: {
      type: 'array', maxItems: FRAMES_MAX, title: 'Company-specific dashboard frames (costs and so on). The content is written here by a script, or read from url on this origin (another plugin route; {companyId} is replaced)',
      items: {
        type: 'object', required: ['id', 'title'],
        properties: {
          id: { type: 'string' }, title: { type: 'string' }, src: { type: 'string', title: 'Name of the source shown at the top right' }, size: { type: 'string', enum: ['normal', 'wide'] },
          order: { type: 'number', title: 'Position. Built-in frames: decide 10, activity 20, office 40, secretary 50, attention 60, mytasks 70, deptwork 90' },
          url: { type: 'string' }, big: { type: 'string' }, pill: PILL, note: { type: 'string' }, at: { type: 'string', title: 'When the content was measured' }, href: { type: 'string', title: 'Path on this origin to open for details' },
          charts: {
            type: 'array', maxItems: CHARTS_MAX, title: 'Trend lines (one y axis, up to 2 lines each). points follow labels; null is a day without a value',
            items: {
              type: 'object', required: ['title', 'labels', 'series'],
              properties: {
                title: { type: 'string' }, unit: { type: 'string' }, good: { type: 'string', enum: ['up', 'down'], title: 'Which direction is better' }, labels: { type: 'array', maxItems: POINTS_MAX, items: { type: 'string' } },
                series: { type: 'array', maxItems: SERIES_MAX, items: { type: 'object', required: ['name', 'points'], properties: { name: { type: 'string' }, points: { type: 'array', maxItems: POINTS_MAX, items: { type: ['number', 'null'] } } } } },
                base: { type: 'object', title: 'Horizontal reference line', properties: { label: { type: 'string' }, value: { type: 'number' } } },
              },
            },
          },
          rows: { type: 'array', maxItems: ROWS_MAX, items: { type: 'object', properties: { text: { type: 'string' }, pill: PILL } } },
        },
      },
    },
  },
};
