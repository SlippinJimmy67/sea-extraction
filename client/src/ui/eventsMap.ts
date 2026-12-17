/**
 * OWNER: events worker (events6). The chart (M): a clean nautical chart of the archipelago drawn from the shared
 * terrain (depth tints, a 5 m contour, sand / scrub / rock), island names, chart grid, compass rose and scale bar,
 * plus your position and heading, your homestead, and every live world event with its timer.
 * The base chart is baked once in small slices (no frame hitch), then overlays are redrawn while it is open.
 */
import { ISLANDS, sampleHeight, WORLD_SIZE } from '@shared/world';
import { EVENT_COLOR, squallCentre, type WorldEventView } from '@shared/events';
import { eventTimer, mmss, dist } from './events';

const CSS = `
.ev-map { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(6,10,12,.62); pointer-events: none; z-index: 20; }
.ev-map.show { display: flex; }
.ev-map .ev-sheet { position: relative; background: rgba(12,17,20,.94); border-top: 2px solid var(--rust); padding: 14px 18px 16px; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
.ev-map .hd { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; text-transform: uppercase; }
.ev-map .hd h2 { margin: 0; font-size: 24px; letter-spacing: .14em; font-weight: 700; }
.ev-map .hd span { font-size: 13px; letter-spacing: .22em; color: var(--ink-faint); font-weight: 600; }
.ev-map canvas { display: block; }
`;
let styled = false;
function style(): void { if (styled) return; styled = true; const s = document.createElement('style'); s.textContent = CSS; document.head.appendChild(s); }

const HALF = WORLD_SIZE / 2;
const RES = 400; // chart texels per side (6 m each)

function depthColor(h: number): [number, number, number] {
  if (h < 0) {
    const d = Math.min(1, -h / 34);
    const sh = [58, 118, 116], mid = [24, 62, 78], deep = [12, 30, 42];
    const k = Math.min(1, d * 3.2); const a = k < 1 ? sh.map((v, i) => v + (mid[i] - v) * k) : mid;
    const k2 = Math.max(0, (d - 0.3) / 0.7);
    return a.map((v, i) => v + (deep[i] - v) * k2) as [number, number, number];
  }
  if (h < 1.6) return [182, 160, 116];   // sand
  if (h < 9) return [108, 112, 74];      // scrub
  return h < 30 ? [118, 116, 98] : [140, 136, 122]; // rock
}

export class EventsMap {
  readonly root: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private base: HTMLCanvasElement;
  private img: ImageData;
  private row = 0;
  private heights = new Float32Array(RES * RES);
  open = false;
  private size = 760;

  constructor(parent: HTMLElement) {
    style();
    this.root = document.createElement('div'); this.root.className = 'ev-map'; parent.appendChild(this.root);
    const sheet = document.createElement('div'); sheet.className = 'ev-sheet'; this.root.appendChild(sheet);
    sheet.innerHTML = '<div class="hd"><h2>Chart · The Saltwake Archipelago</h2><span>M · close</span></div>';
    this.canvas = document.createElement('canvas'); sheet.appendChild(this.canvas);
    this.base = document.createElement('canvas'); this.base.width = this.base.height = RES;
    this.img = this.base.getContext('2d')!.createImageData(RES, RES);
  }

  get ready(): boolean { return this.row >= RES + 1; }

  /** Bake a slice of the base chart (call every frame; ~4 ms budget until done). */
  bake(budgetMs = 4): void {
    if (this.ready) return;
    const t0 = performance.now(); const d = this.img.data; const H = this.heights;
    while (this.row < RES && performance.now() - t0 < budgetMs) {
      const j = this.row++; const z = -HALF + (j + 0.5) * (WORLD_SIZE / RES);
      for (let i = 0; i < RES; i++) {
        const x = -HALF + (i + 0.5) * (WORLD_SIZE / RES); const h = sampleHeight(x, z); H[j * RES + i] = h;
        const c = depthColor(h); const k = (j * RES + i) * 4;
        // a soft relief: lighter toward the sun side (north-west)
        d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = 255;
      }
    }
    if (this.row >= RES && !this.ready) {
      // Contours (waterline + 5 m depth) and hill shading, then the base is final.
      for (let j = 1; j < RES - 1; j++) for (let i = 1; i < RES - 1; i++) {
        const h = H[j * RES + i], k = (j * RES + i) * 4;
        const hx = H[j * RES + i + 1], hz = H[(j + 1) * RES + i];
        const cross = (lv: number) => (h < lv) !== (hx < lv) || (h < lv) !== (hz < lv);
        if (h > 0) { const sh = Math.max(-0.25, Math.min(0.25, (H[j * RES + i - 1] - hx + H[(j - 1) * RES + i] - hz) * 0.05)); for (let q = 0; q < 3; q++) d[k + q] = Math.max(0, Math.min(255, d[k + q] * (1 + sh))); }
        if (cross(0.05)) { d[k] = 60; d[k + 1] = 52; d[k + 2] = 40; }
        else if (cross(-5)) { d[k] = 96; d[k + 1] = 150; d[k + 2] = 146; }
        else if (cross(-15)) { d[k] = 44; d[k + 1] = 88; d[k + 2] = 102; }
      }
      this.base.getContext('2d')!.putImageData(this.img, 0, 0);
      this.row = RES + 1;
    }
  }

  toggle(on = !this.open): void { this.open = on; this.root.classList.toggle('show', on); }

  draw(list: readonly WorldEventView[], t: number, me: { x: number; z: number; yaw: number } | null, home: string, myId: number, waveT: number): void {
    if (!this.open) return;
    this.bake(12);
    const S = Math.round(Math.min(innerHeight - 150, innerWidth - 120, 860)); const dpr = Math.min(2, devicePixelRatio || 1);
    if (S !== this.size || this.canvas.width !== Math.round(S * dpr)) { this.size = S; this.canvas.width = this.canvas.height = Math.round(S * dpr); this.canvas.style.width = this.canvas.style.height = `${S}px`; }
    const g = this.canvas.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const P = (x: number, z: number): [number, number] => [((x + HALF) / WORLD_SIZE) * S, ((z + HALF) / WORLD_SIZE) * S];
    const M = S / WORLD_SIZE; // px per metre
    // Base.
    g.fillStyle = '#0c1e2a'; g.fillRect(0, 0, S, S);
    g.imageSmoothingEnabled = true; g.drawImage(this.base, 0, 0, S, S);
    if (!this.ready) { g.fillStyle = 'rgba(236,230,214,.7)'; g.font = "600 16px 'Barlow Condensed', sans-serif"; g.textAlign = 'center'; g.fillText(`CHARTING… ${Math.round(this.row / RES * 100)}%`, S / 2, S / 2); }
    // Grid: 200 m squares, lettered columns / numbered rows.
    g.strokeStyle = 'rgba(236,230,214,.08)'; g.lineWidth = 1; g.font = "600 11px 'Barlow Condensed', sans-serif"; g.fillStyle = 'rgba(236,230,214,.38)';
    for (let k = 0; k <= 12; k++) {
      const p = (k / 12) * S;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, S); g.moveTo(0, p); g.lineTo(S, p); g.stroke();
      if (k < 12) { g.textAlign = 'center'; g.fillText('ABCDEFGHIJKL'[k], p + S / 24, 12); g.textAlign = 'left'; g.fillText(String(k + 1), 4, p + S / 24 + 4); }
    }
    // Island names. play7: every label / marker drawn is an obstacle for the event labels placed below.
    const taken: number[][] = [];
    const block = (cx: number, by: number, text: string) => { const w = g.measureText(text).width; taken.push([cx - w / 2 - 2, by - 12, cx + w / 2 + 2, by + 4]); };
    g.textAlign = 'center';
    for (const i of ISLANDS) {
      const [x, y] = P(i.x, i.z); const homeIsl = i.kind === 'homestead';
      if (homeIsl && i.id !== home) { g.font = "600 11px 'Barlow Condensed', sans-serif"; this.label(g, i.name.toUpperCase(), x, y + i.radius * M + 12, 'rgba(236,230,214,.42)'); block(x, y + i.radius * M + 12, i.name.toUpperCase()); continue; }
      if (i.id === home) { g.fillStyle = '#6fa59d'; g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fill(); g.font = "700 14px 'Barlow Condensed', sans-serif"; this.label(g, 'HOME', x, y + i.radius * M + 15, '#8fc5bc'); block(x, y + i.radius * M + 15, 'HOME'); taken.push([x - 7, y - 7, x + 7, y + 7]); continue; }
      g.font = `700 ${i.tier >= 3 ? 17 : 15}px 'Barlow Condensed', sans-serif`;
      const nm = i.name.toUpperCase().split('').join(String.fromCharCode(8202));
      this.label(g, nm, x, y + Math.max(14, i.radius * M * 0.9) + 14, '#ece6d6'); block(x, y + Math.max(14, i.radius * M * 0.9) + 14, nm);
    }
    // Events.
    const tags: { x: number; y: number; name: string; sub: string; c: string }[] = [];
    for (const e of list) {
      const c = EVENT_COLOR[e.kind]; const tm = eventTimer(e, t);
      if (e.kind === 'squall' && e.sq) {
        const [cx, cz] = squallCentre(e.sq, waveT); const [x, y] = P(cx, cz);
        g.fillStyle = 'rgba(70,86,104,.35)'; g.strokeStyle = 'rgba(160,180,200,.7)'; g.setLineDash([6, 5]); g.lineWidth = 1.5;
        g.beginPath(); g.arc(x, y, e.sq.r * M, 0, Math.PI * 2); g.fill(); g.stroke(); g.setLineDash([]);
        // Track ahead.
        const [ex, ez] = squallCentre(e.sq, e.sq.t1); const [x2, y2] = P(ex, ez);
        g.strokeStyle = 'rgba(160,180,200,.45)'; g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
        const a = Math.atan2(y2 - y, x2 - x); g.fillStyle = 'rgba(160,180,200,.8)';
        g.beginPath(); g.moveTo(x + Math.cos(a) * (e.sq.r * M + 12), y + Math.sin(a) * (e.sq.r * M + 12)); g.lineTo(x + Math.cos(a + 2.6) * 9 + Math.cos(a) * (e.sq.r * M + 4), y + Math.sin(a + 2.6) * 9 + Math.sin(a) * (e.sq.r * M + 4)); g.lineTo(x + Math.cos(a - 2.6) * 9 + Math.cos(a) * (e.sq.r * M + 4), y + Math.sin(a - 2.6) * 9 + Math.sin(a) * (e.sq.r * M + 4)); g.fill();
        g.font = "700 13px 'Barlow Condensed', sans-serif"; const sl = `SQUALL · ${tm ? `${tm[0].toUpperCase()} ${mmss(tm[1])}` : ''}`; this.label(g, sl, x, y + 4, '#c4d2de'); block(x, y + 4, sl);
        continue;
      }
      if (e.kind === 'flare' && e.pid === myId) continue;
      const [x, y] = P(e.x, e.z);
      if (e.kind === 'buoy') { g.strokeStyle = c; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, Math.max(6, e.r * M), 0, Math.PI * 2); g.stroke(); }
      const pulse = 0.5 + 0.5 * Math.sin(t * 4);
      g.fillStyle = c; g.strokeStyle = 'rgba(10,14,16,.9)'; g.lineWidth = 2;
      g.save(); g.translate(x, y);
      if (e.kind === 'flare') { g.globalAlpha = 0.35 + 0.4 * pulse; g.beginPath(); g.arc(0, 0, 10, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; g.beginPath(); g.arc(0, 0, 4.5, 0, Math.PI * 2); g.fill(); g.stroke(); }
      else { g.rotate(Math.PI / 4); g.strokeRect(-6, -6, 12, 12); g.fillRect(-6, -6, 12, 12); }
      g.restore();
      taken.push([x - 9, y - 9, x + 9, y + 9]); // the marker itself
      const name = e.kind === 'flare' ? `RED SMOKE · ${(e.who ?? '').toUpperCase()}` : e.name.toUpperCase();
      const sub = tm ? (e.kind === 'flare' ? `${Math.floor(tm[1])} S AGO` : `${tm[0].toUpperCase()} ${mmss(tm[1])}${me ? ` · ${dist(Math.hypot(e.x - me.x, e.z - me.z)).toUpperCase()}` : ''}`) : '';
      tags.push({ x, y, name, sub, c });
    }
    // Event labels. play7: collision-avoiding placement against island names, HOME, the squall label, every marker
    // and the labels already placed: the four slots around the marker first, then rings further out (8 bearings each)
    // with a leader line back to the marker, so a cluster of events fans out instead of piling up.
    if (me) { const [mx, my] = P(me.x, me.z); taken.push([mx - 9, my - 9, mx + 9, my + 9]); }
    const hit = (r: number[]) => taken.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]);
    const inside = (r: number[]) => r[0] > 2 && r[2] < S - 2 && r[1] > 14 && r[3] < S - 2;
    tags.sort((a, b) => a.y - b.y || a.x - b.x);
    for (const l of tags) {
      g.font = "700 13px 'Barlow Condensed', sans-serif"; const wn = g.measureText(l.name).width;
      g.font = "600 12px 'Barlow Condensed', sans-serif"; const ws = l.sub ? g.measureText(l.sub).width : 0;
      const w = Math.max(wn, ws) + 6, h = l.sub ? 30 : 16;
      const cands: [number, number, boolean][] = [[l.x - w / 2, l.y - 12 - h, false], [l.x - w / 2, l.y + 11, false], [l.x + 12, l.y - h / 2, false], [l.x - 12 - w, l.y - h / 2, false]];
      for (const R of [34, 52, 72, 96, 124, 156]) for (let k = 0; k < 8; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 4 + (R % 2 ? 0.2 : 0); const cx = l.x + Math.cos(a) * R, cy = l.y + Math.sin(a) * R * 0.8;
        cands.push([cx - w / 2, cy - h / 2, true]);
      }
      let at = cands[0];
      for (const c of cands) { const r = [c[0], c[1], c[0] + w, c[1] + h]; if (!hit(r) && inside(r)) { at = c; break; } }
      taken.push([at[0], at[1], at[0] + w, at[1] + h]);
      if (at[2]) { // leader line from the marker to the nearest point of the label block
        const nx = Math.max(at[0], Math.min(l.x, at[0] + w)), ny = Math.max(at[1], Math.min(l.y, at[1] + h));
        const d = Math.hypot(nx - l.x, ny - l.y) || 1;
        g.strokeStyle = 'rgba(8,14,18,.8)'; g.lineWidth = 3; g.beginPath(); g.moveTo(l.x + ((nx - l.x) / d) * 9, l.y + ((ny - l.y) / d) * 9); g.lineTo(nx, ny); g.stroke();
        g.strokeStyle = l.c; g.lineWidth = 1.2; g.beginPath(); g.moveTo(l.x + ((nx - l.x) / d) * 9, l.y + ((ny - l.y) / d) * 9); g.lineTo(nx, ny); g.stroke();
        g.fillStyle = 'rgba(10,15,18,.72)'; g.fillRect(at[0], at[1], w, h);
      }
      const cx = at[0] + w / 2; g.textAlign = 'center';
      g.font = "700 13px 'Barlow Condensed', sans-serif"; this.label(g, l.name, cx, at[1] + 12, l.c);
      if (l.sub) { g.font = "600 12px 'Barlow Condensed', sans-serif"; this.label(g, l.sub, cx, at[1] + 27, 'rgba(236,230,214,.8)'); }
    }
    // You.
    if (me) {
      const [x, y] = P(me.x, me.z);
      g.save(); g.translate(x, y); g.rotate(Math.PI - me.yaw); // forward (sin yaw, cos yaw) in world = +z down the chart
      g.fillStyle = '#ece6d6'; g.strokeStyle = 'rgba(10,14,16,.95)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, -11); g.lineTo(7, 8); g.lineTo(0, 4); g.lineTo(-7, 8); g.closePath(); g.stroke(); g.fill();
      g.restore();
    }
    // Compass rose + scale bar.
    this.rose(g, 56, S - 60, 34);
    const bar = 400 * M; g.fillStyle = 'rgba(236,230,214,.85)'; g.fillRect(S - 30 - bar, S - 28, bar, 3); g.fillRect(S - 30 - bar, S - 33, 2, 13); g.fillRect(S - 31, S - 33, 2, 13); g.fillRect(S - 30 - bar / 2, S - 31, 1.5, 9);
    g.font = "600 12px 'Barlow Condensed', sans-serif"; g.textAlign = 'center'; this.label(g, '400 M', S - 30 - bar / 2, S - 38, 'rgba(236,230,214,.85)');
    g.strokeStyle = 'rgba(236,230,214,.35)'; g.lineWidth = 1; g.strokeRect(0.5, 0.5, S - 1, S - 1);
  }

  private label(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string): void {
    g.lineWidth = 3.5; g.strokeStyle = 'rgba(8,14,18,.85)'; g.lineJoin = 'round'; g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y);
  }
  private rose(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    g.save(); g.translate(x, y);
    g.strokeStyle = 'rgba(236,230,214,.5)'; g.lineWidth = 1; g.beginPath(); g.arc(0, 0, r * 0.72, 0, Math.PI * 2); g.stroke();
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4; const L = k % 2 ? r * 0.55 : r;
      g.fillStyle = k === 0 ? '#c8693c' : k % 2 ? 'rgba(236,230,214,.45)' : 'rgba(236,230,214,.8)';
      g.beginPath(); g.moveTo(Math.sin(a) * L, -Math.cos(a) * L); g.lineTo(Math.sin(a + 0.3) * r * 0.18, -Math.cos(a + 0.3) * r * 0.18); g.lineTo(Math.sin(a - 0.3) * r * 0.18, -Math.cos(a - 0.3) * r * 0.18); g.fill();
    }
    g.font = "700 14px 'Barlow Condensed', sans-serif"; g.textAlign = 'center'; g.fillStyle = '#ece6d6'; g.fillText('N', 0, -r - 5);
    g.restore();
  }

  dispose(): void { this.root.remove(); }
}
