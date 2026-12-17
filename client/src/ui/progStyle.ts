/**
 * OWNER: progression worker (round 3). Styles for the workbench, dockyard, radio board, raid HUD, toasts, blueprint
 * card and item icons. Same language as the inventory (client/src/ui/style.css): Barlow Condensed, off-white on
 * translucent dark, rust / teal / red-oxide accents. Injected once at runtime so style.css stays untouched.
 */
import { ICON_CSS } from './icons';

const CSS = `
${ICON_CSS}
.pg { position: absolute; inset: 0; pointer-events: auto; z-index: 11; display: flex; align-items: center; justify-content: center;
  background: radial-gradient(ellipse at 50% 50%, rgba(8,13,16,.5), rgba(8,13,16,.8)); }
.pg.hidden { display: none; }
.pg-box { width: min(1120px, 94vw); height: min(640px, 88vh); display: flex; flex-direction: column; }
.pg-top { display: flex; align-items: baseline; gap: 18px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.pg-top h1 { margin: 0; font-size: 34px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
.pg-top .sub { font-size: 15px; letter-spacing: .2em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; }
.pg-top .right { margin-left: auto; font-size: 14px; letter-spacing: .16em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; }
.pg-pips { display: inline-flex; gap: 4px; margin-left: 8px; vertical-align: middle; }
.pg-pips i { width: 16px; height: 6px; background: var(--ink-faint); } .pg-pips i.on { background: var(--rust); }
.pg-tabs { display: flex; gap: 2px; margin: 10px 0 8px; }
.pg-tabs button { background: var(--panel); border: none; border-top: 2px solid transparent; color: var(--ink-dim); font-family: var(--font); font-size: 15px; font-weight: 600;
  letter-spacing: .16em; text-transform: uppercase; padding: 6px 14px; cursor: pointer; }
.pg-tabs button.on { color: var(--ink); border-top-color: var(--rust); background: var(--panel-strong); }
.pg-main { flex: 1; display: flex; gap: 22px; min-height: 0; }
.pg-list { width: 400px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; padding-right: 4px; }
.pg-row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; background: rgba(14,20,24,.72); border: 1px solid var(--line); border-left: 4px solid var(--rar, #a9a395); cursor: pointer; }
.pg-row:hover { border-color: rgba(236,230,214,.5); }
.pg-row.sel { background: rgba(32,40,44,.95); border-color: rgba(236,230,214,.6); }
.pg-row.locked { opacity: .55; }
.pg-row .nm { font-size: 17px; font-weight: 600; letter-spacing: .03em; line-height: 1.1; }
.pg-row .why { font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #e08a6a; }
.pg-row .why.ok { color: var(--teal); }
.pg-row .t { margin-left: auto; font-size: 12px; letter-spacing: .18em; color: var(--ink-dim); font-weight: 600; }
.pg-detail { flex: 1; background: var(--panel); padding: 16px 20px; display: flex; flex-direction: column; min-width: 0; overflow-y: auto; }
.pg-detail .hero { display: flex; align-items: center; gap: 18px; }
.pg-detail .hero svg.ic { width: 64px; height: 64px; } .pg-detail .hero svg.ic.wide { width: 128px; height: 64px; }
.pg-detail h2 { margin: 0; font-size: 30px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.pg-detail .desc { color: var(--ink-dim); font-size: 16px; margin-top: 2px; }
.pg-detail .stat { color: var(--ink-dim); font-size: 14px; letter-spacing: .08em; margin-top: 2px; }
.pg-h { margin: 16px 0 6px; font-size: 13px; letter-spacing: .22em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
.pg-cost { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 16px; }
.pg-cost div { display: flex; align-items: center; gap: 8px; font-size: 16px; }
.pg-cost svg.ic { width: 22px; height: 22px; } .pg-cost svg.ic.wide { width: 40px; height: 20px; }
.pg-cost b { margin-left: auto; font-variant-numeric: tabular-nums; } .pg-cost .short b { color: #e08a6a; } .pg-cost .ok b { color: var(--teal); }
.pg-miss { margin-top: 10px; padding: 8px 10px; background: rgba(184,69,47,.14); border-left: 2px solid var(--red); font-size: 14px; letter-spacing: .06em; }
.pg-btn { background: var(--rust); color: #1a1310; border: none; font-family: var(--font); font-weight: 700; font-size: 17px; letter-spacing: .16em; text-transform: uppercase; padding: 9px 18px; cursor: pointer; }
.pg-btn:hover { filter: brightness(1.1); } .pg-btn:disabled { background: rgba(236,230,214,.14); color: var(--ink-faint); cursor: default; filter: none; }
.pg-btn.alt { background: transparent; color: var(--ink); border: 1.5px solid var(--ink-dim); }
.pg-act { margin-top: auto; padding-top: 14px; display: flex; align-items: center; gap: 14px; }
.pg-prog { flex: 1; } .pg-prog .bar { height: 6px; background: rgba(10,14,16,.6); border: 1px solid var(--line); } .pg-prog .bar b { display: block; height: 100%; background: var(--rust); }
.pg-prog span { font-size: 13px; letter-spacing: .2em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; }
.pg-help { margin-top: 10px; display: flex; gap: 20px; font-size: 13px; letter-spacing: .14em; text-transform: uppercase; color: var(--ink-dim); }
.pg-help b { color: var(--ink); font-weight: 600; margin-right: 4px; }
.pg-note { font-size: 14px; color: var(--ink-dim); letter-spacing: .04em; margin-top: 8px; }
.pg-tag { display: inline-block; font-size: 11px; letter-spacing: .2em; text-transform: uppercase; padding: 2px 6px; font-weight: 700; margin-left: 8px; vertical-align: middle; }
.pg-tag.act { background: var(--teal); color: #10181a; } .pg-tag.own { border: 1px solid var(--teal); color: var(--teal); } .pg-tag.lock { border: 1px solid var(--ink-faint); color: var(--ink-faint); } .pg-tag.buy { background: var(--rust); color: #1a1310; }
.pg-stats { display: grid; grid-template-columns: 90px 1fr 70px; gap: 6px 10px; align-items: center; font-size: 14px; letter-spacing: .16em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; }
.pg-stats .bar { height: 7px; background: rgba(10,14,16,.6); border: 1px solid var(--line); position: relative; }
.pg-stats .bar b { position: absolute; left: 0; top: 0; bottom: 0; background: var(--ink); } .pg-stats .bar u { position: absolute; top: 0; bottom: 0; background: var(--teal); }
.pg-stats em { font-style: normal; color: var(--ink); text-align: right; font-variant-numeric: tabular-nums; }
.pg-slots { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pg-slot { background: rgba(14,20,24,.72); border: 1px solid var(--line); padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
.pg-slot .hd { display: flex; align-items: center; font-size: 15px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
.pg-slot .hd .pg-pips { margin-left: auto; }
.pg-slot .eff { font-size: 13px; color: var(--ink-dim); letter-spacing: .06em; }
.pg-slot .c { font-size: 13px; color: var(--ink-dim); display: flex; flex-wrap: wrap; gap: 2px 10px; }
.pg-slot .c span.short { color: #e08a6a; }
.pg-slot .pg-btn { font-size: 13px; padding: 5px 10px; align-self: flex-start; }
.pg-path { display: flex; flex-direction: column; gap: 6px; }
.pg-path .arrow { text-align: center; color: var(--ink-faint); font-size: 14px; line-height: .8; }
.pg-ctr { padding: 10px 12px; background: rgba(14,20,24,.72); border: 1px solid var(--line); border-left: 4px solid var(--rust); }
.pg-ctr.daily { border-left-color: var(--teal); } .pg-ctr.done { opacity: .55; }
.pg-ctr .tt { display: flex; align-items: baseline; font-size: 18px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
.pg-ctr .tt small { margin-left: auto; font-size: 12px; letter-spacing: .2em; color: var(--ink-dim); }
.pg-ctr .ds { font-size: 15px; color: var(--ink-dim); margin: 2px 0 6px; }
.pg-ctr .bar { height: 5px; background: rgba(10,14,16,.6); } .pg-ctr .bar b { display: block; height: 100%; background: var(--rust); } .pg-ctr.daily .bar b { background: var(--teal); }
.pg-ctr .rw { display: flex; align-items: center; gap: 10px; margin-top: 6px; font-size: 14px; color: var(--ink-dim); flex-wrap: wrap; }
.pg-ctr.claim { opacity: 1; border-left-color: #d39a45; background: rgba(40,30,14,.78); }
.pg-ctr.claim .tt small { color: #d39a45; } .pg-ctr.claim .bar b { background: #d39a45; }
.pg-ctr.claim .pg-btn { margin-top: 8px; width: 100%; }
.pg-ctr .rw span { display: inline-flex; align-items: center; gap: 4px; } .pg-ctr .rw svg.ic { width: 18px; height: 18px; } .pg-ctr .rw svg.ic.wide { width: 34px; height: 17px; }
.pg-log { font-size: 14px; display: flex; flex-direction: column; gap: 3px; }
.pg-log div { display: grid; grid-template-columns: 74px 1fr auto; gap: 8px; padding: 4px 8px; background: rgba(14,20,24,.6); border-left: 3px solid var(--ink-faint); }
.pg-log div.win { border-left-color: var(--teal); } .pg-log div.loss { border-left-color: var(--red); }
.pg-log span { color: var(--ink-dim); font-size: 12px; letter-spacing: .12em; text-transform: uppercase; }
.pg-log b { font-variant-numeric: tabular-nums; }
.inv-foot .pg-log { margin-top: 8px; max-height: 140px; overflow-y: auto; }
.inv-foot .pg-loghd { margin-top: 10px; font-size: 12px; letter-spacing: .22em; text-transform: uppercase; color: var(--ink-dim); font-weight: 600; }
/* inventory tiles with icons */
.inv-slot.full.pg-ico { padding-left: 12px; }
.inv-slot .pg-i { position: absolute; right: 7px; top: 50%; transform: translateY(-58%); opacity: .82; pointer-events: none; }
.inv-slot .name { position: relative; z-index: 1; padding-right: 26px; text-shadow: 0 1px 2px rgba(0,0,0,.7); }
.inv-slot .pg-i svg.ic { width: 28px; height: 28px; } .inv-slot .pg-i svg.ic.wide { width: 52px; height: 26px; }
.inv-slot .pg-mod { position: absolute; left: 12px; bottom: 5px; font-size: 10px; letter-spacing: .16em; text-transform: uppercase; color: var(--teal); font-weight: 700; }
.inv-tip .pg-used { color: var(--ink-dim); margin-top: 4px; font-size: 13px; } .inv-tip .pg-used em { font-style: normal; color: var(--ink); }
.inv-tip .pg-mods { color: var(--teal); margin-top: 4px; font-size: 13px; }
/* HUD overlays */
.pg-toasts { position: absolute; top: 118px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 6px; pointer-events: none; z-index: 9; }
.pg-toast { padding: 8px 18px; background: var(--panel-strong); border-left: 3px solid var(--ink-dim); font-size: 17px; font-weight: 600; letter-spacing: .06em; display: flex; align-items: center; gap: 10px;
  animation: pgIn .25s ease-out; transition: opacity .4s; max-width: 70vw; }
.pg-toast.err { border-left-color: var(--red); color: #f0b9a6; } .pg-toast.ok { border-left-color: var(--teal); } .pg-toast.rust { border-left-color: var(--rust); }
.pg-toast small { color: var(--ink-dim); letter-spacing: .14em; text-transform: uppercase; font-size: 13px; }
.pg-toast svg.ic { width: 22px; height: 22px; } .pg-toast svg.ic.wide { width: 40px; height: 20px; }
.pg-toast.fade { opacity: 0; }
@keyframes pgIn { from { opacity: 0; transform: translateY(-8px); } }
.pg-alarm { position: absolute; top: 22%; left: 50%; transform: translateX(-50%); min-width: 520px; padding: 14px 26px 16px; background: rgba(40,12,8,.82); border: 2px solid var(--red);
  text-align: center; display: none; pointer-events: none; z-index: 9; }
.pg-alarm.show { display: block; animation: pgAlarm 1s steps(2) infinite; }
@keyframes pgAlarm { 50% { border-color: rgba(184,69,47,.35); } }
.pg-alarm .k { font-size: 15px; letter-spacing: .32em; text-transform: uppercase; color: #e08a6a; font-weight: 700; }
.pg-alarm h2 { margin: 4px 0 4px; font-size: 36px; letter-spacing: .1em; text-transform: uppercase; font-weight: 700; }
.pg-alarm p { margin: 0; font-size: 17px; letter-spacing: .1em; color: var(--ink-dim); text-transform: uppercase; }
.pg-alarm .bar { margin-top: 10px; height: 6px; background: rgba(10,14,16,.6); } .pg-alarm .bar b { display: block; height: 100%; background: var(--red); transition: width .2s; }
.pg-vault { position: absolute; left: 50%; bottom: 150px; transform: translateX(-50%); width: 460px; padding: 10px 16px 12px; background: var(--panel-strong); border-top: 2px solid var(--rust); display: none; pointer-events: none; z-index: 9; }
.pg-vault.show { display: block; }
.pg-vault .hd { display: flex; justify-content: space-between; font-size: 15px; letter-spacing: .22em; text-transform: uppercase; font-weight: 700; }
.pg-vault .hd em { font-style: normal; color: var(--ink-dim); }
.pg-vault .bar { margin-top: 8px; height: 10px; background: rgba(10,14,16,.6); border: 1px solid var(--line); } .pg-vault .bar b { display: block; height: 100%; background: var(--rust); transition: width .15s; }
.pg-vault p { margin: 6px 0 0; font-size: 13px; letter-spacing: .14em; text-transform: uppercase; color: var(--ink-dim); }
.pg-card { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; pointer-events: auto; z-index: 14;
  background: radial-gradient(ellipse at 50% 45%, rgba(60,44,20,.55), rgba(6,9,11,.9)); }
.pg-card.show { display: flex; animation: pgIn .4s ease-out; }
.pg-card .in { text-align: center; padding: 30px 60px 34px; border-top: 2px solid var(--rar, #d39a45); border-bottom: 2px solid var(--rar, #d39a45); background: rgba(12,17,20,.7); min-width: 520px; }
.pg-card .k { font-size: 16px; letter-spacing: .4em; text-transform: uppercase; color: var(--rar, #d39a45); font-weight: 700; }
.pg-card h1 { margin: 10px 0 6px; font-size: 54px; letter-spacing: .08em; text-transform: uppercase; font-weight: 700; line-height: 1; }
.pg-card .big svg.ic { width: 120px; height: 120px; color: var(--rar, #d39a45); } .pg-card .big svg.ic.wide { width: 240px; height: 120px; }
.pg-card p { margin: 6px 0 0; font-size: 18px; letter-spacing: .08em; color: var(--ink-dim); }
.pg-card .big > svg:not(.ic) { width: 240px; height: 128px; margin: 12px 0 2px; }
.pg-card .pg-salv { margin-top: 12px; display: flex; gap: 18px; justify-content: center; font-size: 16px; letter-spacing: .06em; color: var(--ink); }
.pg-card .pg-salv svg.ic { width: 26px; height: 26px; vertical-align: middle; margin-right: 6px; }
.pg-card .go { margin-top: 18px; font-size: 13px; letter-spacing: .24em; text-transform: uppercase; color: var(--ink-faint); }
.pg-fuel { position: absolute; right: 28px; bottom: 150px; width: 250px; padding: 7px 14px 9px; background: var(--panel); display: none; pointer-events: none; }
.pg-fuel.show { display: block; }
.pg-fuel .hud-bar > b { background: #c9a24a; } .pg-fuel.low .hud-bar > b { background: var(--red); }
.hud-trip .pg-next { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--line); font-size: 14px; letter-spacing: .1em; text-transform: uppercase; color: var(--ink-dim); }
.hud-trip .pg-next b { color: var(--ink); } .hud-trip .pg-next .bar { margin-top: 5px; height: 4px; background: rgba(10,14,16,.6); } .hud-trip .pg-next .bar b { display: block; height: 100%; background: var(--rust); }
.pg-craftbar { position: absolute; left: 50%; bottom: 150px; transform: translateX(-50%); width: 360px; padding: 8px 14px 10px; background: var(--panel); border-top: 2px solid var(--rust); display: none; pointer-events: none; }
.pg-craftbar.show { display: block; }
.pg-craftbar .hd { font-size: 14px; letter-spacing: .2em; text-transform: uppercase; font-weight: 600; display: flex; justify-content: space-between; }
.pg-craftbar .bar { margin-top: 6px; height: 5px; background: rgba(10,14,16,.6); } .pg-craftbar .bar b { display: block; height: 100%; background: var(--rust); }
`;

let injected = false;
export function injectProgStyle(): void {
  if (injected || typeof document === 'undefined') return;
  injected = true;
  const s = document.createElement('style'); s.id = 'prog3-style'; s.textContent = CSS; document.head.appendChild(s);
}
