import { BUILD_STAMP } from 'virtual:build-info';

/**
 * Tiny corner build marker (`YmdHis`) + live reload indicator.
 * Display-only while running the latest build (prevents accidental mobile thumb-tap reloads);
 * becomes clickable once a newer dev-server build is detected.
 */
export class BuildBadge {
  private readonly badgeEl: HTMLButtonElement | null;
  private readonly loadedStamp: string;
  private updateDetected = false;
  private pollHandle: number | null = null;

  private readonly onClickBound = (): void => {
    if (!this.updateDetected) return;
    window.location.reload();
  };

  constructor() {
    this.loadedStamp = BUILD_STAMP;
    this.badgeEl = document.getElementById('build-badge') as HTMLButtonElement | null;
    if (!this.badgeEl) return;

    this.renderIdle();
    this.badgeEl.addEventListener('click', this.onClickBound);

    if (import.meta.hot) {
      import.meta.hot.on('goat:update', (payload: { stamp?: string }) => {
        if (payload?.stamp && payload.stamp !== this.loadedStamp) {
          this.markOutdated(payload.stamp);
        }
      });

      this.pollHandle = window.setInterval(() => {
        void this.checkServerStamp();
      }, 2500);
    }
  }

  private renderIdle(): void {
    if (!this.badgeEl) return;
    this.badgeEl.classList.remove('needs-reload');
    this.badgeEl.textContent = `b${this.loadedStamp}`;
    this.badgeEl.title = `Build ${this.loadedStamp}`;
  }

  private markOutdated(nextStamp: string): void {
    if (this.updateDetected || !this.badgeEl) return;
    this.updateDetected = true;
    this.badgeEl.classList.add('needs-reload');
    this.badgeEl.textContent = `↻ RELOAD · b${nextStamp}`;
    this.badgeEl.title = `New build ${nextStamp} ready — click to reload`;
  }

  private async checkServerStamp(): Promise<void> {
    if (this.updateDetected || document.hidden) return;
    try {
      const res = await fetch('/__build-info', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { stamp?: string };
      if (data.stamp && data.stamp !== this.loadedStamp) {
        this.markOutdated(data.stamp);
      }
    } catch {
      // Ignore transient dev-server restart blips
    }
  }

  public dispose(): void {
    if (this.pollHandle !== null) {
      window.clearInterval(this.pollHandle);
      this.pollHandle = null;
    }
    this.badgeEl?.removeEventListener('click', this.onClickBound);
  }
}
