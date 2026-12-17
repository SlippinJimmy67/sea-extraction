/**
 * OWNER: events worker (events6). World-event HUD: the events panel (top right: what is live, where, how far, how
 * long), the radio subtitle (left, under the zone name: a typed-out call sign line), and the heavy-cargo warning.
 * Styling follows GDD §2 / docs/STYLE.md: stencilled condensed type, off-white on translucent dark, small accents.
 */
import { EVENT_COLOR, FLARE, type WorldEventView, type RadioCall } from '@shared/events';

/** vis7: "south-west of The Hollow" -> "SW of The Hollow" (event cards are 292 px wide). */
const POINTS: Record<string, string> = { 'north': 'N', 'north-east': 'NE', 'east': 'E', 'south-east': 'SE', 'south': 'S', 'south-west': 'SW', 'west': 'W', 'north-west': 'NW' };
export function shortWhere(w: string): string {
  return w.replace(/^(north-east|north-west|south-east|south-west|north|south|east|west) of /i, (_m, p: string) => `${POINTS[p.toLowerCase()]} of `);
}

const CSS = `
.ev-panel { position: absolute; top: 46px; right: 22px; width: 292px; display: flex; flex-direction: column; gap: 4px; pointer-events: none; transition: top .35s; }
.ev-row { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto; box-sizing: border-box; width: 100%; align-items: center; column-gap: 9px; padding: 6px 10px 6px 9px; background: var(--panel); border-left: 2px solid var(--c, var(--rust));
  text-transform: uppercase; letter-spacing: .08em; animation: evIn .45s ease-out; }
.ev-row.dim { opacity: .62; }
.ev-row i { width: 10px; height: 10px; transform: rotate(45deg); background: var(--c); justify-self: center; box-shadow: 0 0 0 2px rgba(10,14,16,.55); }
.ev-row.flare i, .ev-row.squall i { border-radius: 50%; transform: none; }
.ev-row b { display: block; font-size: 16px; font-weight: 700; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ev-row small { display: block; font-size: 12px; font-weight: 600; letter-spacing: .14em; color: var(--ink-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ev-row > div:nth-child(2) small { white-space: normal; line-height: 1.25; } /* vis7: a long place wraps to a second line, never ellipsized */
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
function set(e: HTMLElement, v: string, html = false): void { if (html) { if (e.innerHTML !== v) e.innerHTML = v; } else if (e.textContent !== v) e.textContent = v; }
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
  private rows = new Map<number, { row: HTMLDivElement; name: HTMLElement; sub: HTMLElement; time: HTMLElement; lab: HTMLElement }>();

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
    // Rows are keyed by event id and patched in place (a fresh row slides in once; timers tick without re-animating).
    const keep = new Set<number>();
    for (const e of rows) {
      keep.add(e.id);
      let r = this.rows.get(e.id);
      if (!r) {
        const row = el('div', `ev-row ${e.kind}`); row.style.setProperty('--c', EVENT_COLOR[e.kind]);
        el('i', '', row); const mid = el('div', '', row); const name = el('b', '', mid); const sub = el('small', '', mid);
        const tt = el('div', 't', row); const time = el('b', '', tt); const lab = el('small', '', tt);
        r = { row, name, sub, time, lab }; this.rows.set(e.id, r);
      }
      const tm = eventTimer(e, t); const d = Math.hypot(e.x - px, e.z - pz);
      const urgent = (e.kind === 'barge' && e.state === 'sinking') || (e.kind === 'buoy' && e.state === 'active' && e.t1 - t < 30);
      const where = shortWhere(e.where); // vis7: compass-point short form on the card ("SW of The Hollow"); radio keeps the long form
      const sub = e.kind === 'flare' ? `${e.who ?? 'Someone'} · ${where}` : e.kind === 'drop' && e.state === 'claimed' && e.who !== 'wash' ? `Taken by ${e.who} · ${where}` : where;
      const time = !tm ? '' : e.kind === 'flare' ? `${Math.floor(tm[1])} s ago` : mmss(tm[1]);
      set(r.name, e.name); set(r.sub, sub); set(r.time, time); set(r.lab, `${tm ? tm[0] : ''} · ${dist(d)}`);
      r.row.classList.toggle('urgent', urgent); r.row.classList.toggle('dim', e.state === 'claimed' && e.who !== 'wash');
    }
    for (const [id, r] of this.rows) if (!keep.has(id)) { r.row.remove(); this.rows.delete(id); }
    // Order: heavy-cargo line, then rows as sorted.
    const want: HTMLElement[] = [];
    if (cargo >= FLARE.value) { set(this.heavyEl, `Heavy cargo <em>${cargo}</em> · your smoke marks you`, true); want.push(this.heavyEl); }
    for (const e of rows) want.push(this.rows.get(e.id)!.row);
    want.forEach((n, i) => { if (this.root.children[i] !== n) this.root.insertBefore(n, this.root.children[i] ?? null); });
    while (this.root.children.length > want.length) this.root.lastElementChild!.remove();
    this.heavyEl.style.display = cargo >= FLARE.value ? '' : 'none';
    // Step below the first-run tutorial card when it is up (same corner).
    const tut = document.querySelector('.tut.show') as HTMLElement | null;
    const tb = tut ? tut.getBoundingClientRect() : null;
    this.root.style.top = tb && tb.height > 0 && tb.bottom < innerHeight ? `${Math.round(tb.bottom + 10)}px` : '46px';
  }

  dispose(): void { this.root.remove(); this.radioEl.remove(); }
}
