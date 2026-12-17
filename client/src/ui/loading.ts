/** OWNER: integration. Boot loading screen (GDD §2: stencilled condensed type, off-white on translucent dark). */
export class LoadingScreen {
  readonly root: HTMLDivElement;
  private bar: HTMLElement;
  private label: HTMLElement;
  private parts = new Map<string, number>();
  private weights = new Map<string, number>(); // perf6

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div'); this.root.className = 'loading';
    this.root.innerHTML = `
      <div class="loading-col">
        <h1 class="menu-title">Salt<span>wake</span></h1>
        <div class="loading-bar"><b></b></div>
        <div class="loading-row"><span class="loading-label">Charting the islands</span><span class="loading-pct">0%</span></div>
      </div>
      <div class="loading-tip">Only what reaches your stash is safe.</div>`;
    parent.appendChild(this.root);
    this.bar = this.root.querySelector('.loading-bar b') as HTMLElement;
    this.label = this.root.querySelector('.loading-label') as HTMLElement;
  }

  /** Progress of one named part (0..1); the bar shows the weighted mean over all registered parts (perf6: weights). */
  set(part: string, v: number, label?: string, weight?: number): void {
    this.parts.set(part, Math.max(0, Math.min(1, v)));
    if (weight !== undefined || !this.weights.has(part)) this.weights.set(part, weight ?? this.weights.get(part) ?? 1);
    let sum = 0, wsum = 0; for (const [k, x] of this.parts) { const w = this.weights.get(k) ?? 1; sum += x * w; wsum += w; }
    const p = wsum ? sum / wsum : 0;
    this.bar.style.width = `${(p * 100).toFixed(1)}%`;
    (this.root.querySelector('.loading-pct') as HTMLElement).textContent = `${Math.round(p * 100)}%`;
    if (label) this.label.textContent = label;
  }

  hide(): void {
    this.root.classList.add('done');
    setTimeout(() => this.root.remove(), 450);
  }
}
