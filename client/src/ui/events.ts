/**
 * OWNER: events worker (events6). World-event HUD: the events panel (top right: what is live, where, how far, how
 * long), the radio subtitle (left, under the zone name: a typed-out call sign line), and the heavy-cargo warning.
 * Styling follows GDD §2 / docs/STYLE.md: stencilled condensed type, off-white on translucent dark, small accents.
 */
import { EVENT_COLOR, FLARE, type WorldEventView, type RadioCall } from '@shared/events';

const CSS = `
.ev-panel { position: absolute; top: 46px; right: 22px; width: 268px; display: flex; flex-direction: column; gap: 4px; pointer-events: none; transition: top .35s; }
.ev-row { display: grid; grid-template-columns: 14px 1fr auto; align-items: center; column-gap: 9px; padding: 6px 10px 6px 9px; background: var(--panel); border-left: 2px solid var(--c, var(--rust));
  text-transform: uppercase; letter-spacing: .08em; animation: evIn .45s ease-out; }
.ev-row.dim { opacity: .62; }
.ev-row i { width: 10px; height: 10px; transform: rotate(45deg); background: var(--c); justify-self: center; box-shadow: 0 0 0 2px rgba(10,14,16,.55); }
.ev-row.flare i, .ev-row.squall i { border-radius: 50%; transform: none; }
.ev-row b { display: block; font-size: 16px; font-weight: 700; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ev-row small { display: block; font-size: 12px; font-weight: 600; letter-spacing: .14em; color: var(--ink-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ev-row .t { text-align: right; font-variant-numeric: tabular-nums; }
.ev-row .t b { font-size: 18px; } .ev-row .t small { letter-spacing: .1em; }
.ev-row.urgent .t b { color: #e8a05a; }
.ev-heavy { padding: 7px 10px; background: rgba(54,16,10,.72); border-left: 2px solid #e0503c; font-size: 13px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #f0c0b0; }
.ev-heavy em { font-style: normal; color: var(--ink); }
.ev-radio { position: absolute; top: 74px; left: 22px; max-width: min(440px, 34vw); padding: 8px 12px 9px 12px; background: var(--panel-strong); border-left: 2px solid var(--c, var(--teal));
  opacity: 0; transform: translateY(-6px); transition: opacity .3s, transform .3s; pointer-events: none; }
.ev-radio.show { opacity: 1; transform: none; }
.ev-radio .k { font-size: 12px; font-weight: 700; letter-spacing: .28em; text-transform: uppercase; color: var(--c, var(--teal)); display: flex; gap: 8px; align-items: center; }
.ev-radio .k::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; animation: evBlink 1s steps(2) infinite; }
.ev-radio p { margin: 3px 0 0; font-size: 17px; line-height: 1.3; letter-spacing: .03em; color: var(--ink); }
.hud.modal .ev-panel, .hud.modal .ev-radio { visibility: hidden; }
@keyframes evIn { from { opacity: 0; transform: translateX(12px); } to { opacity: 1; transform: none; } }
@keyframes evBlink { 50% { opacity: .25; } }
`;
let styled = false;
function style(): void { if (styled) return; styled = true; const s = document.createElement('style'); s.textContent = CSS; document.head.appendChild(s); }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};
export function mmss(s: number): string { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
export function dist(m: number): string { return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`; }

/** Timer label + seconds for an event at world time `t` ([label, seconds left] or null). */
export function eventTimer(e: WorldEventView, t: number): [string, number] | null {
  switch (e.kind) {
    case 'barge': return e.state === 'sinking' ? ['Sinking', e.t1 - t] : ['Sinks in', e.t1 - t];
    case 'drop': return e.state === 'incoming' ? ['Lands in', e.t0 - t] : e.state === 'claimed' ? (e.who === 'wash' ? ['Washed up', e.t1 - t] : ['Opened', e.t1 - t]) : ['Unclaimed', e.t1 - t];
    case 'buoy': return e.state === 'incoming' ? ['Opens in', e.t0 - t] : ['Open', e.t1 - t];
    case 'squall': return e.state === 'incoming' ? ['Building', e.t0 - t] : ['Passing', e.t1 - t];
    case 'flare': return ['Spotted', t - e.t0];
  }
}

export class EventsPanel {
  readonly root: HTMLDivElement;
  private radioEl: HTMLDivElement; private radioK: HTMLDivElement; private radioP: HTMLParagraphElement;
  private heavyEl: HTMLDivElement;
  private queue: RadioCall[] = [];
  private cur: { text: string; shown: number; t: number } | null = null;
  private lastHtml = '';

  constructor(hudRoot: HTMLElement) {
    style();
    this.root = el('div', 'ev-panel', hudRoot);
    this.heavyEl = el('div', 'ev-heavy'); this.heavyEl.style.display = 'none';
    this.radioEl = el('div', 'ev-radio', hudRoot);
    this.radioK = el('div', 'k', this.radioEl); this.radioP = el('p', '', this.radioEl);
  }

  /** Queue a radio call (shown one at a time, typed out). */
  radio(r: RadioCall): void { this.queue.push(r); if (this.queue.length > 4) this.queue.shift(); }
  get radioActive(): boolean { return !!this.cur; }

  update(dt: number, list: readonly WorldEventView[], t: number, px: number, pz: number, myId: number, cargo: number): void {
    // Radio subtitle.
    if (!this.cur && this.queue.length) {
      const r = this.queue.shift()!;
      this.cur = { text: r.text, shown: 0, t: 0 };
      const kind = r.kind === 'info' ? null : r.kind;
      this.radioEl.style.setProperty('--c', kind ? EVENT_COLOR[kind] : 'var(--teal)');
      this.radioK.textContent = r.me ? 'Your boat' : kind === 'flare' ? 'Radio · lookout' : 'Radio · harbour net';
      this.radioEl.classList.add('show');
    }
    if (this.cur) {
      const c = this.cur; c.t += dt;
      const n = Math.min(c.text.length, Math.floor(c.t * 55));
      if (n !== c.shown) { c.shown = n; this.radioP.textContent = c.text.slice(0, n); }
      if (c.t > 2 + c.text.length / 55 + Math.min(6, c.text.length / 22)) { this.cur = null; this.radioEl.classList.remove('show'); }
    }
    // Panel rows: nearest-relevant first (sinking / opening soon first), flares last, at most 4.
    const rows = [...list].filter((e) => !(e.kind === 'flare' && e.pid === myId))
      .sort((a, b) => (a.kind === 'flare' ? 1 : 0) - (b.kind === 'flare' ? 1 : 0) || a.t1 - b.t1).slice(0, 4);
    let html = '';
    for (const e of rows) {
      const tm = eventTimer(e, t); const d = Math.hypot(e.x - px, e.z - pz);
      const urgent = (e.kind === 'barge' && e.state === 'sinking') || (e.kind === 'buoy' && e.state === 'active' && e.t1 - t < 30);
      const sub = e.kind === 'flare' ? `${e.who ?? 'Someone'} · ${e.where}` : e.kind === 'drop' && e.state === 'claimed' && e.who !== 'wash' ? `Taken by ${e.who} · ${e.where}` : e.where;
      const time = !tm ? '' : e.kind === 'flare' ? `${Math.floor(tm[1])} s ago` : mmss(tm[1]);
      html += `<div class="ev-row ${e.kind}${urgent ? ' urgent' : ''}${e.state === 'claimed' && e.who !== 'wash' ? ' dim' : ''}" style="--c:${EVENT_COLOR[e.kind]}"><i></i><div><b>${e.name}</b><small>${sub}</small></div>`
        + `<div class="t"><b>${time}</b><small>${tm ? tm[0] : ''} · ${dist(d)}</small></div></div>`;
    }
    if (cargo >= FLARE.value) html = `<div class="ev-heavy">Heavy cargo <em>${cargo}</em> · your smoke marks you</div>` + html;
    if (html !== this.lastHtml) { this.lastHtml = html; this.root.innerHTML = html; }
    // Step below the first-run tutorial card when it is up (same corner).
    const tut = document.querySelector('.tut.show') as HTMLElement | null;
    this.root.style.top = tut ? `${tut.offsetTop + tut.offsetHeight + 10}px` : '46px';
  }

  dispose(): void { this.root.remove(); this.radioEl.remove(); }
}
