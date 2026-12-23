// 「予定とタスク」の画面の小さな部品（状態・優先度・期日・ラベル・完了率の棒・公開の印）と見た目（TASKS_CSS）。
// 文言は office の辞書（tasks_*）から引く。色・状態の出し方は承認済みの mock（PC）のとおり。JSX を使わず createElement で書く
import { createElement as h, useState, useEffect, useRef } from 'react';
import { Button } from '../../../office/src/controls.mjs';
import { STATUSES, PRIORITIES, KANBAN_COLUMNS, rateParts, dueState, shortDate, eventTimes, eventDate, fill, shareMark } from './view-lib.mjs';
import { can as canByRole } from '../lib/guard.mjs';
import { workMark } from './day-model.mjs';

export const TASKS_CSS = `
.aiot { --ev: #6b3fb0; --ev-bg: #efe6fb; --ok-bg: #e2f3e9; --warn-bg: #fbf0d9; --bad-bg: #fbe5e1; --chip: rgba(127,127,127,.12); --acc-bg: #e7efff;
  color: var(--aio-fg); padding: 16px; max-width: 1400px; margin: 0 auto; font-size: 14px; line-height: 1.6; }
.dark .aiot, [data-theme="dark"] .aiot { --ev: #b99af2; --ev-bg: #2c2242; --ok-bg: #173326; --warn-bg: #3a2e14; --bad-bg: #3d1d18; --acc-bg: #1b2a4a; }
.aiot h1 { font-size: 19px; margin: 0; }
.aiot-ttl { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.aiot-lr > div { min-width: 0; }
.aiot-lr select.aiot-in { width: 100%; text-overflow: ellipsis; }
.aiot-body { display: grid; grid-template-columns: 230px minmax(0, 1fr); gap: 16px; align-items: start; }
.aiot-rail { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; padding: 8px; }
.aiot-grp { font-size: 11.5px; color: var(--aio-muted); padding: 10px 8px 4px; font-weight: 600; }
.aiot-pj { display: block; width: 100%; text-align: left; border: 1px solid transparent; background: transparent; border-radius: 10px; padding: 7px 8px; color: inherit; font: inherit; cursor: pointer; }
.aiot-pj:hover { border-color: var(--aio-line); }
.aiot-pj[aria-current="true"] { background: var(--acc-bg); border-color: var(--aio-accent); }
.aiot-pj-n { display: flex; justify-content: space-between; gap: 6px; font-size: 13.5px; align-items: center; }
.aiot-pj-n b { font-weight: 600; display: flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.aiot-pj-n span { font-size: 11.5px; color: var(--aio-muted); white-space: nowrap; }
.aiot-dot { display: inline-block; width: 9px; height: 9px; border-radius: 3px; flex: 0 0 9px; background: var(--aio-muted); }
.aiot-pg { display: inline-block; height: 5px; border-radius: 99px; background: var(--chip); overflow: hidden; vertical-align: middle; width: 56px; }
.aiot-pg i { display: block; height: 100%; background: var(--aio-ok); border-radius: 99px; }
.aiot-pj .aiot-pg { display: block; width: 100%; height: 3px; margin: 5px 0 3px; }
.aiot-share { font-size: 11px; padding: 1px 6px; border-radius: 5px; background: var(--warn-bg); color: var(--aio-warn); white-space: nowrap; display: inline-block; margin: 1px 2px 0 0; }
.aiot-share[data-kind="own"], .aiot-share[data-kind="inbox"] { background: var(--chip); color: var(--aio-muted); }
.aiot-share[data-kind="shared"] { background: var(--acc-bg); color: var(--aio-accent); }
.aiot-tool { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; padding: 10px 12px; margin-bottom: 12px; }
.aiot-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.aiot-bar + .aiot-bar, .aiot-fold-body { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--aio-line); }
.aiot-seg { display: inline-flex; gap: 4px; }
.aiot-q, .aiot-sel, .aiot-in { border: 1px solid var(--aio-line); background: var(--aio-card); color: var(--aio-fg); border-radius: 8px; padding: 4px 8px; font: inherit; font-size: 12.5px; }
.aiot-q { width: 180px; }
.aiot-muted { color: var(--aio-muted); font-size: 12.5px; }
.aiot-err { color: var(--aio-err); font-size: 13px; margin: 6px 0; }
.aiot-ph { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; padding: 12px 14px; margin-bottom: 12px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.aiot-ph h2 { font-size: 16.5px; margin: 0; display: flex; align-items: center; gap: 8px; }
.aiot-ph-r { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.aiot-ro { background: var(--warn-bg); color: var(--aio-warn); border-radius: 10px; padding: 8px 14px; margin-bottom: 12px; font-size: 13.5px; }
.aiot-st { font-size: 12px; padding: 2px 9px; border-radius: 99px; background: var(--chip); white-space: nowrap; border: 0; color: inherit; font-family: inherit; }
.aiot-st[data-st="doing"] { background: var(--acc-bg); color: var(--aio-accent); }
.aiot-st[data-st="waiting"] { background: var(--warn-bg); color: var(--aio-warn); }
.aiot-st[data-st="done"] { background: var(--ok-bg); color: var(--aio-ok); }
.aiot-st[data-st="cancelled"] { color: var(--aio-muted); text-decoration: line-through; }
select.aiot-st { padding: 2px 4px; cursor: pointer; }
.aiot-tag { font-size: 11.5px; padding: 1px 7px; border-radius: 5px; background: var(--chip); white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; }
.aiot-tag .aiot-dot { width: 7px; height: 7px; flex-basis: 7px; border-radius: 99px; }
.aiot-tag-x { border: 0; background: none; padding: 0 0 0 2px; color: var(--aio-muted); font-size: 11px; line-height: 1; cursor: pointer; }
.aiot-evk { background: var(--ev-bg); color: var(--ev); }
.aiot-due { font-size: 12.5px; white-space: nowrap; }
.aiot-due[data-due="late"] { color: var(--aio-err); font-weight: 600; }
.aiot-due[data-due="today"] { color: var(--aio-warn); font-weight: 600; }
.aiot-late { font-size: 11px; background: var(--bad-bg); color: var(--aio-err); border-radius: 5px; padding: 0 5px; margin-left: 4px; }
.aiot-pr { font-size: 12px; border: 1px solid var(--aio-line); border-radius: 5px; padding: 0 6px; white-space: nowrap; background: transparent; color: inherit; font-family: inherit; }
.aiot-pr[data-pr="high"] { border-color: var(--aio-err); color: var(--aio-err); }
.aiot-pr[data-pr="low"] { color: var(--aio-muted); }
.aiot-dele { font-size: 11.5px; background: var(--acc-bg); color: var(--aio-accent); border-radius: 5px; padding: 1px 7px; white-space: nowrap; }
.aiot-aihint { font-size: 11.5px; background: var(--ok-bg); color: var(--aio-ok); border-radius: 5px; padding: 1px 7px; white-space: nowrap; }
.aiot-list { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; overflow: hidden; }
.aiot-lr { display: grid; grid-template-columns: minmax(240px, 1fr) 156px 104px 112px 128px 48px; gap: 10px; align-items: center; padding: 7px 12px; border-bottom: 1px solid var(--aio-line); font-size: 13.5px; }
.aiot-lr[data-head] { font-size: 12px; color: var(--aio-muted); background: rgba(127,127,127,.05); }
.aiot-lr[data-dim="true"] { opacity: .6; }
.aiot-c1 { display: flex; align-items: center; gap: 7px; min-width: 0; }
.aiot-tw { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 2px 7px; align-items: center; }
.aiot-tg { border: 0; background: none; width: 20px; height: 20px; padding: 0; color: var(--aio-muted); flex: 0 0 20px; font-size: 12px; cursor: pointer; }
.aiot-tt { border: 0; background: none; padding: 0; text-align: left; min-width: 0; color: inherit; font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.aiot-tt:hover { color: var(--aio-accent); text-decoration: underline; }
.aiot-tt[data-st="done"] { color: var(--aio-muted); }
.aiot-tt[data-st="cancelled"] { color: var(--aio-muted); text-decoration: line-through; }
.aiot-rate { font-size: 12.5px; white-space: nowrap; }
.aiot-rate small { color: var(--aio-muted); font-size: 11px; display: block; }
.aiot-lbs { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
.aiot-hint { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 6px 12px; border-bottom: 1px solid var(--aio-line); background: var(--ok-bg); font-size: 13px; }
.aiot-hint[data-kind="warn"] { background: var(--warn-bg); }
.aiot-hint[data-kind="ai"] { background: var(--acc-bg); }
.aiot-pjrow { padding: 6px 12px; border-bottom: 1px solid var(--aio-line); background: rgba(127,127,127,.05); font-size: 12.5px; display: flex; gap: 10px; align-items: center; font-weight: 600; flex-wrap: wrap; }
.aiot-fold { padding: 5px 12px; border-bottom: 1px solid var(--aio-line); font-size: 12.5px; color: var(--aio-muted); display: flex; gap: 8px; align-items: center; }
.aiot-add { display: flex; gap: 8px; padding: 8px 12px; align-items: center; flex-wrap: wrap; }
.aiot-add input { flex: 1; min-width: 200px; padding: 6px 10px; border: 1px dashed var(--aio-line); border-radius: 8px; background: transparent; color: var(--aio-fg); font: inherit; }
.aiot-add input:focus { border-style: solid; border-color: var(--aio-accent); }
.aiot-empty { padding: 22px; text-align: center; color: var(--aio-muted); font-size: 13.5px; }
.aiot-in { padding: 1px 4px; font-size: 12.5px; max-width: 100%; }
.aiot-cellb { border: 0; background: none; padding: 0; text-align: left; border-bottom: 1px dashed transparent; color: inherit; font: inherit; cursor: pointer; }
.aiot-cellb:hover { border-bottom-color: var(--aio-muted); }
.aiot-lbadd { border: 1px dashed var(--aio-line); background: transparent; border-radius: 5px; font-size: 11.5px; padding: 0 2px; width: 2.8em; color: var(--aio-muted); cursor: pointer; }
.aiot-bulk, .aiot-undo { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 8px 12px; border-radius: 10px; margin-bottom: 10px; font-size: 13px; }
.aiot-bulk { background: var(--acc-bg); border: 1px solid var(--aio-accent); }
.aiot-undo { background: var(--aio-card); border: 1px solid var(--aio-line); }
.aiot-cols { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; align-items: start; }
.aiot-col { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; padding: 10px; min-height: 120px; }
.aiot-col[data-over="true"] { outline: 2px dashed var(--aio-accent); }
.aiot-ch { font-size: 12.5px; color: var(--aio-muted); display: flex; justify-content: space-between; margin-bottom: 8px; font-weight: 600; }
.aiot-kc { border: 1px solid var(--aio-line); border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; background: var(--background, var(--aio-card)); cursor: grab; }
.aiot-kc[data-fix="true"] { cursor: default; }
.aiot-kc:hover { border-color: var(--aio-accent); }
.aiot-kc-pa { font-size: 11.5px; color: var(--aio-muted); }
.aiot-kc-m { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 5px; align-items: center; }
.aiot-mv { border: 1px solid var(--aio-line); background: var(--aio-card); color: var(--aio-fg); border-radius: 8px; font-size: 12px; padding: 1px 4px; margin-left: auto; }
.aiot-calw { display: grid; grid-template-columns: minmax(0, 1fr) 210px; gap: 12px; align-items: start; }
.aiot-cal { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; overflow: hidden; }
.aiot-calh { display: flex; gap: 10px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--aio-line); flex-wrap: wrap; }
.aiot-calh b { font-size: 15px; }
.aiot-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.aiot-wd { font-size: 12px; color: var(--aio-muted); padding: 4px 8px; border-bottom: 1px solid var(--aio-line); }
.aiot-day { min-height: 96px; border-right: 1px solid var(--aio-line); border-bottom: 1px solid var(--aio-line); padding: 4px 5px; min-width: 0; }
.aiot-grid[data-mode="week"] .aiot-day { min-height: 300px; }
.aiot-day:nth-child(7n) { border-right: 0; }
.aiot-day[data-out="true"] { background: rgba(127,127,127,.06); }
.aiot-day[data-out="true"] .aiot-dn { opacity: .5; }
.aiot-day[data-over="true"] { outline: 2px dashed var(--aio-accent); outline-offset: -2px; }
.aiot-dn { font-size: 12px; color: var(--aio-muted); }
.aiot-day[data-now="true"] .aiot-dn { background: var(--aio-accent); color: var(--aio-accent-fg); border-radius: 99px; padding: 0 7px; font-weight: 600; }
.aiot-ev { display: block; width: 100%; text-align: left; border: 0; border-left: 3px solid var(--aio-muted); background: var(--chip); color: inherit; border-radius: 5px; padding: 1px 5px; margin-top: 3px; font: inherit; font-size: 11.5px; line-height: 1.5; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; cursor: grab; }
.aiot-ev[data-tone="doing"] { border-left-color: var(--aio-accent); }
.aiot-ev[data-tone="waiting"] { border-left-color: var(--aio-warn); }
.aiot-ev[data-tone="done"] { border-left-color: var(--aio-ok); color: var(--aio-muted); }
.aiot-ev[data-tone="late"] { background: var(--bad-bg); color: var(--aio-err); }
.aiot-ev[data-tone="event"] { border-left-color: var(--ev); background: var(--ev-bg); }
.aiot-nodue { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 12px; padding: 10px; }
.aiot-nodue .aiot-ev { white-space: normal; padding: 4px 7px; margin-top: 6px; }
.aiot-sec-h { font-size: 13px; color: var(--aio-muted); font-weight: 600; margin: 16px 0 8px; }
.aiot-sec-h:first-child { margin-top: 0; }
.aiot-lr[data-flat] { grid-template-columns: minmax(220px, 1fr) 172px 112px 120px; }
.aiot-shade { position: fixed; inset: 0; background: rgba(0, 0, 0, .35); z-index: 40; }
.aiot-drawer { position: fixed; top: 0; right: 0; bottom: 0; width: 500px; max-width: 96vw; background: var(--aio-card); color: var(--aio-fg); border-left: 1px solid var(--aio-line); z-index: 41; overflow: auto; padding: 16px 18px 30px; box-shadow: -6px 0 22px rgba(0, 0, 0, .12); box-sizing: border-box; }
.aiot-modal { position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); width: 560px; max-width: 94vw; max-height: 84vh; overflow: auto; background: var(--aio-card); color: var(--aio-fg); border: 1px solid var(--aio-line); border-radius: 14px; z-index: 41; padding: 18px 20px; box-shadow: 0 10px 30px rgba(0, 0, 0, .2); box-sizing: border-box; }
.aiot-modal[data-wide="true"] { width: 900px; }
.aiot-dh { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; margin-bottom: 8px; }
.aiot-dh h2 { font-size: 17px; margin: 0; line-height: 1.4; overflow-wrap: anywhere; }
.aiot-f { display: grid; grid-template-columns: 6.4em minmax(0, 1fr); gap: 10px; padding: 8px 0; border-top: 1px solid var(--aio-line); font-size: 13.5px; align-items: center; }
.aiot-f > :first-child { color: var(--aio-muted); font-size: 12.5px; }
.aiot-f input, .aiot-f select, .aiot-f textarea { border: 1px solid var(--aio-line); border-radius: 8px; padding: 4px 8px; background: var(--aio-card); color: var(--aio-fg); font: inherit; font-size: 13.5px; max-width: 100%; box-sizing: border-box; }
.aiot-f textarea { width: 100%; min-height: 58px; }
.aiot-dsec { font-size: 12.5px; color: var(--aio-muted); font-weight: 600; margin: 18px 0 6px; }
.aiot-kid { display: flex; gap: 8px; align-items: center; padding: 5px 0; border-top: 1px solid var(--aio-line); font-size: 13.5px; flex-wrap: wrap; }
.aiot-kid .aiot-tt { flex: 1; }
.aiot-hist { font-size: 12.5px; padding: 4px 0; border-top: 1px solid var(--aio-line); display: grid; grid-template-columns: 8.5em minmax(0, 1fr); gap: 8px; }
.aiot-hist span { color: var(--aio-muted); }
.aiot-bub { background: rgba(127,127,127,.06); border: 1px solid var(--aio-line); border-radius: 12px; padding: 7px 12px; margin: 6px 0; font-size: 13.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
.aiot-bub small { display: block; color: var(--aio-muted); font-size: 11.5px; white-space: normal; }
.aiot-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.aiot-row input[type="text"], .aiot-row textarea { flex: 1; min-width: 160px; border: 1px solid var(--aio-line); border-radius: 8px; padding: 6px 10px; background: var(--aio-card); color: var(--aio-fg); font: inherit; }
.aiot-who { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--aio-line); }
.aiot-who label { font-size: 13.5px; display: inline-flex; gap: 4px; align-items: center; }
.aiot-ask { background: var(--warn-bg); border-radius: 10px; padding: 10px 12px; margin: 8px 0; font-size: 13.5px; }
.aiot-ask[data-kind="bad"] { background: var(--bad-bg); }
.aiot-ask[data-kind="ev"] { background: var(--ev-bg); }
.aiot-pre { white-space: pre-wrap; background: rgba(127,127,127,.06); border: 1px solid var(--aio-line); border-radius: 8px; padding: 8px 10px; font-size: 13px; overflow-wrap: anywhere; }
.aiot-perm { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
.aiot-perm th, .aiot-perm td { border-top: 1px solid var(--aio-line); padding: 3px 6px; text-align: left; vertical-align: top; }
.aiot-perm th { color: var(--aio-muted); font-weight: 600; }
.aiot-perm td[data-yes="true"] { color: var(--aio-ok); }
.aiot-perm td[data-yes="false"] { color: var(--aio-muted); }
.aiot-csv { width: 100%; height: 220px; font: 12px/1.5 ui-monospace, Menlo, monospace; border: 1px solid var(--aio-line); border-radius: 8px; background: transparent; color: inherit; padding: 8px; box-sizing: border-box; }
.aiot-acts { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
.aiot-toast { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); background: var(--aio-fg); color: var(--aio-card); padding: 8px 14px; border-radius: 8px; font-size: 13px; z-index: 60; max-width: 90vw; display: flex; gap: 10px; align-items: center; }
.aiot-toast a { color: inherit; }
.aiot-note { border: 1px solid var(--aio-line); border-radius: 10px; padding: 8px 10px; margin: 6px 0; font-size: 13.5px; }
.aiot-note[data-state="accepted"] { opacity: .7; }
.aiot-note[data-state="dismissed"] { opacity: .5; text-decoration: line-through; }
.aiot details > summary { cursor: pointer; }
.aiot-wk { font-size: 11.5px; border-radius: 5px; padding: 1px 7px; white-space: nowrap; background: var(--acc-bg); color: var(--aio-accent); }
.aiot-wk[data-tone="warn"] { background: var(--warn-bg); color: var(--aio-warn); }
.aiot-wk[data-tone="bad"] { background: var(--bad-bg); color: var(--aio-err); }
.aiot-wk[data-tone="wait"] { background: var(--chip); color: var(--aio-muted); }
.aiot-tt:disabled { color: var(--aio-muted); cursor: default; text-decoration: none; }
.aiot-info { background: var(--chip); border-radius: 10px; padding: 8px 14px; margin-bottom: 12px; font-size: 13px; }
.aiot-lr[data-next="true"] { background: var(--ev-bg); box-shadow: inset 4px 0 0 var(--ev); }
.aiot-lr[data-sub="true"] .aiot-c1 { padding-left: 18px; }
.aiot-grp-h { background: rgba(127,127,127,.05); }
.aiot-grp-h .aiot-tt { font-weight: 600; }
.aiot-case { padding: 10px 14px; border-bottom: 1px solid var(--aio-line); }
.aiot-case[data-inline="true"] { padding: 6px 12px 8px; }
.aiot-case-h { display: flex; gap: 10px; align-items: baseline; justify-content: space-between; }
.aiot-case-h .aiot-tt { font-weight: 600; font-size: 14.5px; }
.aiot-steps { display: flex; align-items: center; max-width: 620px; margin: 8px 0 4px; }
.aiot-steps i { flex: 1; height: 2px; background: var(--aio-line); }
.aiot-steps i[data-done="true"] { background: var(--aio-ok); }
.aiot-step { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 99px; font-size: 12px; font-weight: 700; background: var(--chip); color: var(--aio-muted); }
.aiot-step[data-st="done"] { background: var(--ok-bg); color: var(--aio-ok); }
.aiot-step[data-st="now"] { background: var(--aio-accent); color: var(--aio-accent-fg); }
.aiot-step[data-dot="true"] { width: 10px; height: 10px; }
.aiot-step[data-dot="true"][data-st="done"] { background: var(--aio-ok); }
.aiot-step[data-box="true"] { border-radius: 7px; }
.aiot-case-now { font-size: 13px; color: var(--aio-ok); }
.aiot-case-kid { display: flex; gap: 10px; align-items: center; justify-content: space-between; border-left: 2px solid var(--aio-line); margin: 6px 0 0 6px; padding: 3px 0 3px 12px; font-size: 13.5px; }
.aiot-flow { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; margin: 10px 0 16px; }
.aiot-flow > div { display: grid; gap: 14px; align-content: start; min-width: 0; }
.aiot-box { border: 1px solid var(--aio-line); border-radius: 12px; padding: 12px 14px; font-size: 13.5px; min-width: 0; overflow-wrap: anywhere; }
.aiot-box h3 { margin: 0 0 6px; font-size: 12.5px; color: var(--aio-muted); font-weight: 600; }
.aiot-box[data-now="true"] { background: var(--acc-bg); border-color: var(--aio-accent); }
.aiot-box b { display: block; font-size: 15px; }
.aiot-all { display: flex; gap: 10px; align-items: flex-start; padding: 7px 0; border-top: 1px solid var(--aio-line); }
.aiot-all:first-of-type { border-top: 0; }
.aiot-all[data-st="done"], .aiot-all[data-st="next"] { color: var(--aio-muted); }
.aiot-check { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; cursor: pointer; }
.aiot-paper { background: var(--background, var(--aio-card)); border: 1px solid var(--aio-line); border-radius: 8px; padding: 14px 16px; margin: 6px 0; font-size: 13.5px; overflow-wrap: anywhere; }
.aiot-paper > div { margin: 3px 0; white-space: pre-wrap; }
.aiot-paper > [data-line="heading"] { font-weight: 700; font-size: 15px; margin-top: 10px; }
.aiot-drawer[data-wide="true"] { width: 860px; }
@media (max-width: 760px) { .aiot-flow { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 1100px) { .aiot-body { grid-template-columns: minmax(0, 1fr); } .aiot-calw { grid-template-columns: minmax(0, 1fr); } .aiot-lr { grid-template-columns: minmax(200px, 1fr) 150px 110px 100px; } .aiot-lr > :nth-child(n+5) { display: none; } .aiot-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media print { body * { visibility: hidden; } .aiot-print, .aiot-print * { visibility: visible; } .aiot-print { position: absolute; left: 0; top: 0; width: 100%; } .aiot-print .aiot-acts, .aiot-print .aiot-dh button { display: none; } }
`;

// 1 つの物の上で、その操作ができるか。口が返す my.can が先。無い時は役（my.role か、プロジェクトの役）から同じ表で数える（守りは口の側）
export function canOn(item, action, projectRole) {
  const c = item?.my?.can;
  if (c && Object.hasOwn(c, action)) return !!c[action];
  const role = item?.my?.role || projectRole;
  return canByRole(action, { role, assignee: !!item?.my?.assignee }).ok;
}

export const Dot = ({ color }) => h('span', { className: 'aiot-dot', style: color ? { background: color } : undefined, 'aria-hidden': 'true' });
export function Bar({ pct }) { return h('span', { className: 'aiot-pg', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.max(0, Math.min(100, pct || 0))}%` } })); }

// 完了率（すぐ下の子）と「孫まで数えると」。棒を出さない時（子が 0）は null
export function Rate({ t, progress, leaf = true, small = false }) {
  const r = rateParts(progress);
  if (!r) return null;
  return h('span', { className: 'aiot-rate', 'data-rate': `${r.m}/${r.n}` }, h(Bar, { pct: r.pct }), ' ', fill(t('tasks_rate'), { m: r.m, n: r.n, pct: r.pct }),
    leaf && !small ? h('small', { 'data-leaf': `${r.lm}/${r.ln}` }, fill(t('tasks_rate_leaf'), { m: r.lm, n: r.ln, pct: r.lpct })) : null);
}

// AI の状態の印（順番待ち・作業中・確認待ち・停止）と、前の工程が済むまで開けない印
export function WorkMark({ x, item }) {
  if (x.shut(item)) return h('span', { className: 'aiot-wk', 'data-tone': 'wait', 'data-shut': item.id }, x.t(x.shut(item)));
  const m = workMark(item);
  return m ? h('span', { className: 'aiot-wk', 'data-tone': m.tone, 'data-work': item.id }, fill(x.t(m.key), { name: m.name || 'AI' })) : null;
}
// 受信箱・元の会話・元の仕事へのリンク。AI カンパニーの中では画面を移らずに開き（x.host）、単独の画面では URL で移る
export function Go({ x, inbox, talk, issue, className = 'aio-link', children }) {
  const act = inbox ? x.host?.openInbox : talk ? x.host?.openThread : null;
  return h('a', { className, href: inbox ? x.inboxHref(inbox) : x.issueHref(talk || issue), 'data-go': inbox ? 'inbox' : talk ? 'talk' : 'issue',
    onClick: e => { if (!act || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); act(inbox || talk); } }, children);
}

// 状態。変えられる時は選ぶ部品（予定は「予定」の印）
export function StatusPick({ t, item, editable, onChange, columns = STATUSES }) {
  if (item.kind === 'event') return h('span', { className: 'aiot-tag aiot-evk' }, t('tasks_event'));
  if (!editable) return h('span', { className: 'aiot-st', 'data-st': item.status }, t(`tasks_st_${item.status}`));
  return h('select', { className: 'aiot-st', 'data-st': item.status, value: item.status, 'aria-label': t('tasks_change_status'), 'data-status-pick': item.id, onClick: e => e.stopPropagation(), onChange: e => onChange(e.target.value) },
    ...columns.map(s => h('option', { key: s, value: s }, t(`tasks_st_${s}`))));
}
export const KANBAN_STATUSES = KANBAN_COLUMNS;

export function PriorityPick({ t, item, editable, onChange }) {
  if (item.kind === 'event') return h('span', { className: 'aiot-muted' }, '—');
  if (!editable) return h('span', { className: 'aiot-pr', 'data-pr': item.priority }, t(`tasks_pr_${item.priority}`));
  return h('select', { className: 'aiot-pr', 'data-pr': item.priority, value: item.priority, 'aria-label': t('tasks_change_priority'), onChange: e => onChange(e.target.value) },
    ...PRIORITIES.map(p => h('option', { key: p, value: p }, t(`tasks_pr_${p}`))));
}

export const weekdaysOf = t => String(t('tasks_weekdays')).split(',');
export function Due({ t, item, today }) {
  if (item.kind === 'event') {
    const times = eventTimes(item);
    return h('span', null, h('span', { className: 'aiot-due', 'data-due': eventDate(item) === today ? 'today' : 'plain' }, shortDate(eventDate(item), weekdaysOf(t)), eventDate(item) === today ? ` ${t('tasks_today_word')}` : ''),
      h('small', { className: 'aiot-muted', style: { display: 'block' } }, times || t('tasks_all_day')));
  }
  const s = dueState(item, today);
  if (s === 'none') return h('span', { className: 'aiot-muted' }, t('tasks_no_due'));
  return h('span', { className: 'aiot-due', 'data-due': s }, shortDate(item.dueDate, weekdaysOf(t)), item.dueTime ? ` ${item.dueTime}` : '',
    s === 'late' ? h('span', { className: 'aiot-late' }, t('tasks_late')) : null, s === 'today' ? ` ${t('tasks_today_word')}` : '');
}
// 日付・時刻の欄（確定してから書く）: 打っている間・矢印で動かしている間は手元の値だけを変え、
// Enter か欄を離れた時に、元と違う時だけ 1 回書く。Escape は元に戻す。行・中身の板・まとめて変える帯の日付と時刻は全部これを使う
export function CommitDate({ type = 'date', value, onCommit, onDone, ...rest }) {
  const start = value || '';
  const [v, setV] = useState(start);
  const cur = useRef(start); cur.current = v;
  useEffect(() => { setV(value || ''); }, [value]);
  const commit = () => { const next = cur.current; if (next !== start) onCommit(next || null); onDone?.(); };
  return h('input', {
    type, value: v, 'data-commit-date': type, ...rest,
    onChange: e => setV(e.target.value),
    onBlur: commit,
    onKeyDown: e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.stopPropagation(); setV(start); cur.current = start; onDone?.(); }
    },
  });
}
// 期日を行で直に変える（押すと日付の欄）
export function DueCell({ t, item, today, editable, onChange }) {
  const [edit, setEdit] = useState(false);
  if (!editable || item.kind === 'event') return h(Due, { t, item, today });
  if (edit) return h(CommitDate, { className: 'aiot-in', autoFocus: true, value: item.dueDate || '', 'aria-label': t('tasks_change_due'), onCommit: v => onChange(v), onDone: () => setEdit(false) });
  return h('button', { type: 'button', className: 'aiot-cellb', 'aria-label': t('tasks_change_due'), 'data-due-cell': item.id, onClick: () => setEdit(true) }, h(Due, { t, item, today }));
}

export function Tag({ label, onRemove, t }) {
  return h('span', { className: 'aiot-tag', 'data-label': label.id }, h(Dot, { color: label.color }), label.name, label.dup && label.ownerName ? ` (${label.ownerName})` : '',
    onRemove ? h('button', { type: 'button', className: 'aiot-tag-x', 'aria-label': t('tasks_label_remove'), onClick: onRemove }, '×') : null);
}

export function SharePill({ t, project, userId }) {
  const m = shareMark(project, userId);
  if (m.kind === 'inbox') return h('span', { className: 'aiot-share', 'data-kind': 'inbox' }, t('tasks_share_inbox'));
  if (m.kind === 'own') return h('span', { className: 'aiot-share', 'data-kind': 'own' }, t('tasks_share_own'));
  if (m.kind === 'sharing') return h('span', null, ...m.people.map(p => h('span', { key: p.name, className: 'aiot-share', 'data-kind': 'sharing' }, fill(t('tasks_share_on'), { name: p.name, role: t(`tasks_role_${p.role}`) }))));
  return h('span', { className: 'aiot-share', 'data-kind': 'shared' }, fill(t('tasks_share_in'), { name: m.owner, role: t(`tasks_role_${m.role}`) }));
}

// 板の焦点: 開いた時に板の見出し（無ければ最初の欄）へ移す・Escape で閉じる・Tab は板の中で回す・閉じた時は開いた元へ返す
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
let dialogSeq = 0;
function useDialog(onClose) {
  const ref = useRef(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const opener = typeof document !== 'undefined' ? document.activeElement : null;
    const head = el.querySelector('h2');
    if (head) { if (!head.id) head.id = `aiot-dlg-${++dialogSeq}`; el.setAttribute('aria-labelledby', head.id); head.setAttribute('tabindex', '-1'); head.focus(); }
    else el.querySelector(FOCUSABLE)?.focus();
    const onKey = e => {
      // 日付・時刻の欄の Escape は、欄の値を戻すだけ（板は閉じない）
      if (e.key === 'Escape') { if (e.target?.closest?.('[data-commit-date]')) return; e.preventDefault(); close.current?.(); return; }
      if (e.key !== 'Tab') return;
      const list = [...el.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null || x === document.activeElement);
      if (!list.length) return;
      const first = list[0]; const last = list[list.length - 1];
      if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    };
    el.addEventListener('keydown', onKey);
    return () => { el.removeEventListener('keydown', onKey); if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus(); };
  }, []);
  return ref;
}
// 横から出る板と、真ん中の板（閉じる・影を押す・Escape で閉じる）
export function Drawer({ t, onClose, children, ...rest }) {
  const ref = useDialog(onClose);
  return h('div', null, h('div', { className: 'aiot-shade', onClick: onClose }), h('aside', { ref, className: 'aiot-drawer', role: 'dialog', 'aria-modal': 'true', ...rest }, children));
}
export function Modal({ t, onClose, wide = false, children, ...rest }) {
  const ref = useDialog(onClose);
  return h('div', null, h('div', { className: 'aiot-shade', onClick: onClose }), h('div', { ref, className: 'aiot-modal', 'data-wide': wide ? 'true' : 'false', role: 'dialog', 'aria-modal': 'true', ...rest }, children));
}
export function Head({ t, sub, title, onClose }) {
  return h('div', { className: 'aiot-dh' }, h('div', null, sub ? h('div', { className: 'aiot-muted' }, sub) : null, h('h2', null, title)),
    h(Button, { kind: 'linkish', onClick: onClose, 'data-close': '1' }, t('tasks_close')));
}
