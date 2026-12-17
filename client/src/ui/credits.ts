/**
 * OWNER: polish5. Credits sheet: renders CREDITS.md (bundled as text) with a tiny Markdown subset (headings, lists,
 * tables as lists, bold, code, links shown as text).
 */
import creditsMd from '../../../CREDITS.md?raw';
import { audio } from '../audio/audio';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s: string): string {
  return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
}
export function creditsHtml(md: string = creditsMd): string {
  const out: string[] = []; let list = false; let tableHead = true;
  const close = () => { if (list) { out.push('</ul>'); list = false; } };
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    if (/^# /.test(line)) { close(); continue; } // the sheet has its own title
    const h = /^(#{2,4}) (.*)$/.exec(line);
    if (h) {
      // Headings read as a credits roll: drop internal notes (repo paths, which worker owns what).
      const t = h[2].replace(/\s*[—-]\s*`[^`]*`.*$/, '').replace(/\s*\([^)]*worker[^)]*\)/i, '').trim();
      close(); out.push(h[1].length === 2 ? `<h3>${inline(t)}</h3>` : `<h4>${inline(t)}</h4>`); tableHead = true; continue;
    }
    if (/^\|[-| :]+\|$/.test(line)) continue;
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (tableHead) { tableHead = false; continue; }
      if (!list) { out.push('<ul>'); list = true; }
      out.push(`<li>${inline(cells.join(' · '))}</li>`); continue;
    }
    const li = /^\s*[-*] (.*)$/.exec(line);
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
    if (!line.trim()) { close(); tableHead = true; continue; }
    if (list && /^\s{2,}/.test(raw)) { out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`); continue; }
    close(); out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join('\n');
}

export class CreditsScreen {
  readonly root: HTMLDivElement;
  onClose: () => void = () => {};
  constructor(parent: HTMLElement, version: string) {
    this.root = document.createElement('div'); this.root.className = 'sheet'; parent.appendChild(this.root);
    this.root.innerHTML = `<div class="sheet-box"><div class="sheet-head"><h2>Credits</h2></div><div class="sheet-body credits">
      <p class="lead">Saltwake ${esc(version)} · made with Three.js, TypeScript, Vite, Node and Electron. Built from free, public-domain
      (CC0) assets and original procedural art, music and sound. Thank you to everyone who shares their work.</p>${creditsHtml()}</div>
      <div class="sheet-foot"><span>Full text: CREDITS.md</span><button class="sheet-btn">Back</button></div></div>`;
    (this.root.querySelector('.sheet-btn') as HTMLButtonElement).onclick = () => this.close();
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) this.close(); });
    addEventListener('keydown', (e) => { if (this.isOpen && e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); } }, true);
  }
  get isOpen(): boolean { return this.root.classList.contains('show'); }
  open(): void { this.root.classList.add('show'); (this.root.querySelector('.sheet-body') as HTMLElement).scrollTop = 0; audio.uiSfx('open'); }
  close(): void { if (!this.isOpen) return; this.root.classList.remove('show'); audio.uiSfx('close'); this.onClose(); }
}
