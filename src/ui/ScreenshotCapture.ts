export interface ScreenshotResult {
  filename: string;
  copiedToClipboard: boolean;
  savedToFile: boolean;
}

const FONT_STACK = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const SPEED_ARC_LEN = 326.73;
const PUMP_ARC_LEN = 263.2;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatTimestamp(date = new Date()): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(
    date.getHours(),
  )}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

function isRectVisible(el: HTMLElement | null): DOMRect | null {
  if (!el || el.classList.contains('hidden')) return null;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return null;
  const opacity = parseFloat(style.opacity || '1');
  if (!Number.isFinite(opacity) || opacity <= 0.02) return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}

function drawGlassBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fill: string,
  stroke?: string,
  shadow?: { color: string; blur: number; offsetY?: number },
): void {
  ctx.save();
  if (shadow) {
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur;
    ctx.shadowOffsetY = shadow.offsetY ?? 0;
  }
  traceRoundedRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: {
    weight?: number;
    size: string;
    color: string;
    align?: CanvasTextAlign;
    shadow?: { color: string; blur: number; offsetY?: number };
  },
): void {
  if (!text) return;
  ctx.save();
  ctx.font = `${opts.weight ?? 800} ${opts.size} ${FONT_STACK}`;
  ctx.fillStyle = opts.color;
  ctx.textAlign = opts.align ?? 'center';
  ctx.textBaseline = 'middle';
  if (opts.shadow) {
    ctx.shadowColor = opts.shadow.color;
    ctx.shadowBlur = opts.shadow.blur;
    ctx.shadowOffsetY = opts.shadow.offsetY ?? 0;
  }
  ctx.fillText(text, x, y);
  ctx.restore();
}

function triggerDownload(blob: Blob, filename: string): boolean {
  try {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // 30s lifetime prevents broken downloads on iOS Safari confirmation prompts
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Instant, zero-dependency screenshot compositor:
 * Composites the live WebGL frame + active gameplay HUD overlays at full native DPR resolution,
 * saves a timestamped PNG immediately, and writes the PNG to the clipboard when supported.
 */
export class ScreenshotCapture {
  private readonly outCanvas: HTMLCanvasElement;
  private readonly outCtx: CanvasRenderingContext2D;
  private readonly compassScratch: HTMLCanvasElement;
  private readonly compassScratchCtx: CanvasRenderingContext2D;
  private readonly flashEl = document.getElementById('shutter-flash');
  private flashTimeout: number | null = null;
  private lastCaptureAt = 0;
  private encodingInFlight = false;

  constructor() {
    this.outCanvas = document.createElement('canvas');
    const ctx = this.outCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for screenshot capture');
    this.outCtx = ctx;

    this.compassScratch = document.createElement('canvas');
    const cCtx = this.compassScratch.getContext('2d');
    if (!cCtx) throw new Error('Could not initialize 2D context for compass compositing');
    this.compassScratchCtx = cCtx;
  }

  public canCapture(cooldownMs = 350): boolean {
    return !this.encodingInFlight && performance.now() - this.lastCaptureAt >= cooldownMs;
  }

  /**
   * Captures the current WebGL canvas + live HUD overlays synchronously so callers can
   * invoke this right after `renderer.render(...)` and inside a `keydown` user gesture.
   */
  public capture(webglCanvas: HTMLCanvasElement): Promise<ScreenshotResult> {
    this.lastCaptureAt = performance.now();
    this.encodingInFlight = true;

    const outW = Math.max(1, webglCanvas.width);
    const outH = Math.max(1, webglCanvas.height);
    if (this.outCanvas.width !== outW || this.outCanvas.height !== outH) {
      this.outCanvas.width = outW;
      this.outCanvas.height = outH;
    }

    const ctx = this.outCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(webglCanvas, 0, 0, outW, outH);

    // Scale HUD from CSS coordinates using actual WebGL canvas layout box when mounted
    const canvasRect = webglCanvas.getBoundingClientRect();
    const cssW = Math.max(1, canvasRect.width > 0 ? canvasRect.width : window.innerWidth);
    const cssH = Math.max(1, canvasRect.height > 0 ? canvasRect.height : window.innerHeight);
    ctx.save();
    ctx.scale(outW / cssW, outH / cssH);
    this.drawVignettes(ctx, cssW, cssH);
    this.drawTopLeftHud(ctx);
    this.drawTopCenterHud(ctx);
    this.drawTopRightHud(ctx);
    this.drawCenterBanners(ctx);
    this.drawBottomRightTelemetry(ctx);
    ctx.restore();

    this.triggerShutterFlash();
    const filename = `apex-goat-${formatTimestamp()}.png`;

    const blobPromise = new Promise<Blob>((resolve, reject) => {
      this.outCanvas.toBlob((blob) => {
        this.encodingInFlight = false;
        if (blob) resolve(blob);
        else reject(new Error('PNG encoding failed'));
      }, 'image/png');
    });

    // Kick off clipboard write synchronously while user activation is still active
    let clipboardPromise: Promise<boolean> = Promise.resolve(false);
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      try {
        const item = new ClipboardItem({ 'image/png': blobPromise });
        clipboardPromise = navigator.clipboard
          .write([item])
          .then(() => true)
          .catch(() => false);
      } catch {
        clipboardPromise = Promise.resolve(false);
      }
    }

    const blobOkPromise = blobPromise.then(
      () => true,
      () => false,
    );
    const downloadPromise = blobPromise
      .then((blob) => triggerDownload(blob, filename))
      .catch(() => false);

    return Promise.all([blobOkPromise, downloadPromise, clipboardPromise]).then(
      ([blobOk, savedToFile, copiedToClipboard]) => ({
        filename,
        copiedToClipboard: blobOk && copiedToClipboard,
        savedToFile,
      }),
    );
  }

  private triggerShutterFlash(): void {
    if (!this.flashEl) return;
    if (this.flashTimeout !== null) window.clearTimeout(this.flashTimeout);
    this.flashEl.classList.remove('active');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('active');
    this.flashTimeout = window.setTimeout(() => {
      this.flashEl?.classList.remove('active');
      this.flashTimeout = null;
    }, 220);
  }

  private drawVignettes(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const drawElliptical = (
      id: string,
      innerFrac: number,
      midFrac: number,
      midColor: string,
      edgeColor: string,
    ) => {
      const el = document.getElementById(id);
      if (!el) return;
      const opacity = parseFloat(window.getComputedStyle(el).opacity || '0');
      if (opacity <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.translate(w * 0.5, h * 0.5);
      ctx.scale(w * 0.5, h * 0.5);
      const grad = ctx.createRadialGradient(0, 0, innerFrac, 0, 0, Math.SQRT2);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      grad.addColorStop(midFrac, midColor);
      grad.addColorStop(1, edgeColor);
      ctx.fillStyle = grad;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    };

    drawElliptical('lens-overlay', 0.62, 0.72, 'rgba(0, 0, 0, 0.22)', 'rgba(0, 0, 0, 0.52)');
    drawElliptical(
      'speed-vignette',
      0.55,
      0.72,
      'rgba(190, 230, 255, 0.14)',
      'rgba(255, 255, 255, 0.28)',
    );
  }

  private drawTopLeftHud(ctx: CanvasRenderingContext2D): void {
    const recEl = document.querySelector<HTMLElement>('.gopro-rec');
    const camLabelEl = document.getElementById('cam-label');
    if (isRectVisible(recEl) && camLabelEl) {
      const dotRect = recEl?.querySelector<HTMLElement>('.rec-dot')?.getBoundingClientRect();
      if (dotRect && dotRect.width > 0) {
        ctx.save();
        ctx.fillStyle = '#ff3b30';
        ctx.shadowColor = '#ff3b30';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(
          dotRect.left + dotRect.width * 0.5,
          dotRect.top + dotRect.height * 0.5,
          dotRect.width * 0.5,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
      const lr = camLabelEl.getBoundingClientRect();
      drawText(
        ctx,
        (camLabelEl.textContent ?? '').toUpperCase(),
        lr.left,
        lr.top + lr.height * 0.5,
        {
          size: '11px',
          color: 'rgba(246, 250, 255, 0.94)',
          align: 'left',
          shadow: { color: 'rgba(0, 0, 0, 0.78)', blur: 8, offsetY: 1 },
        },
      );
    }

    // Mute badge if audio is muted
    const muteEl = document.getElementById('mute-indicator');
    const muteRect = isRectVisible(muteEl);
    if (muteEl && muteRect) {
      drawGlassBox(
        ctx,
        muteRect.left,
        muteRect.top,
        muteRect.width,
        muteRect.height,
        muteRect.height * 0.5,
        'rgba(32, 12, 18, 0.65)',
        'rgba(255, 110, 110, 0.55)',
      );
      drawText(
        ctx,
        (muteEl.textContent ?? '').trim().toUpperCase(),
        muteRect.left + muteRect.width * 0.5,
        muteRect.top + muteRect.height * 0.5,
        { size: '10px', color: '#ff9c9c' },
      );
    }

    const mapCard = document.getElementById('course-map-card');
    if (!isRectVisible(mapCard) || !mapCard) return;

    const headSpan = mapCard.querySelector<HTMLElement>('.course-map-head span');
    if (headSpan) {
      const r = headSpan.getBoundingClientRect();
      drawText(ctx, (headSpan.textContent ?? '').toUpperCase(), r.left, r.top + r.height * 0.5, {
        size: '9px',
        color: 'rgba(235, 245, 255, 0.86)',
        align: 'left',
        shadow: { color: 'rgba(0, 0, 0, 0.9)', blur: 8, offsetY: 1 },
      });
    }

    for (const id of ['minimap-canvas', 'elev-canvas']) {
      const canvas = document.getElementById(id) as HTMLCanvasElement | null;
      const r = isRectVisible(canvas);
      if (canvas && r && canvas.width > 0 && canvas.height > 0) {
        ctx.drawImage(canvas, r.left, r.top, r.width, r.height);
      }
    }

    const divider = mapCard.querySelector<HTMLElement>('.course-map-divider');
    if (divider) {
      const dr = divider.getBoundingClientRect();
      const grad = ctx.createLinearGradient(dr.left, 0, dr.right, 0);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.22)');
      grad.addColorStop(0.75, 'rgba(255, 255, 255, 0.04)');
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(dr.left, dr.top, dr.width, Math.max(1, dr.height));
    }

    mapCard.querySelectorAll<HTMLElement>('.legend-item').forEach((item) => {
      const ir = isRectVisible(item);
      if (!ir) return;
      const dot = item.querySelector<HTMLElement>('.legend-dot');
      const dRect = dot?.getBoundingClientRect() ?? null;
      if (dot && dRect) {
        ctx.save();
        ctx.fillStyle = window.getComputedStyle(dot).backgroundColor || '#ffffff';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
        ctx.shadowBlur = 5;
        ctx.beginPath();
        ctx.arc(
          dRect.left + dRect.width * 0.5,
          dRect.top + dRect.height * 0.5,
          dRect.width * 0.5,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
      drawText(
        ctx,
        (item.textContent ?? '').trim().toUpperCase(),
        dRect ? dRect.right + 4 : ir.left,
        ir.top + ir.height * 0.5,
        {
          size: '8.5px',
          color: 'rgba(235, 245, 255, 0.84)',
          align: 'left',
          shadow: { color: 'rgba(0, 0, 0, 0.92)', blur: 7, offsetY: 1 },
        },
      );
    });
  }

  private drawTopCenterHud(ctx: CanvasRenderingContext2D): void {
    const compassCanvas = document.getElementById('horizon-compass') as HTMLCanvasElement | null;
    const compassRect = isRectVisible(compassCanvas);
    if (compassCanvas && compassRect && compassCanvas.width > 0 && compassCanvas.height > 0) {
      if (
        this.compassScratch.width !== compassCanvas.width ||
        this.compassScratch.height !== compassCanvas.height
      ) {
        this.compassScratch.width = compassCanvas.width;
        this.compassScratch.height = compassCanvas.height;
      }
      const cCtx = this.compassScratchCtx;
      cCtx.setTransform(1, 0, 0, 1, 0, 0);
      cCtx.clearRect(0, 0, compassCanvas.width, compassCanvas.height);
      cCtx.drawImage(compassCanvas, 0, 0);
      cCtx.globalCompositeOperation = 'destination-in';
      const fadeGrad = cCtx.createLinearGradient(0, 0, compassCanvas.width, 0);
      fadeGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      fadeGrad.addColorStop(0.16, 'rgba(0, 0, 0, 1)');
      fadeGrad.addColorStop(0.84, 'rgba(0, 0, 0, 1)');
      fadeGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      cCtx.fillStyle = fadeGrad;
      cCtx.fillRect(0, 0, compassCanvas.width, compassCanvas.height);
      cCtx.globalCompositeOperation = 'source-over';
      ctx.drawImage(
        this.compassScratch,
        compassRect.left,
        compassRect.top,
        compassRect.width,
        compassRect.height,
      );
    }

    const timerEl = document.getElementById('timer-display');
    const tr = isRectVisible(timerEl);
    if (timerEl && tr) {
      drawText(
        ctx,
        timerEl.textContent ?? '',
        tr.left + tr.width * 0.5,
        tr.top + tr.height * 0.52,
        {
          weight: 900,
          size: window.getComputedStyle(timerEl).fontSize || '38px',
          color: '#ffffff',
          shadow: { color: 'rgba(0, 0, 0, 0.74)', blur: 14, offsetY: 2 },
        },
      );
    }

    const metaEl = document.querySelector<HTMLElement>('.timer-meta');
    const mr = isRectVisible(metaEl);
    if (metaEl && mr) {
      const text = ['cp-display', 'alt-display', 'drop-display']
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .filter(Boolean)
        .join(' · ')
        .toUpperCase();
      drawText(ctx, text, mr.left + mr.width * 0.5, mr.top + mr.height * 0.5, {
        size: window.getComputedStyle(metaEl).fontSize || '11px',
        color: 'rgba(242, 248, 255, 0.92)',
        shadow: { color: 'rgba(0, 0, 0, 0.82)', blur: 8, offsetY: 1 },
      });
    }

    const deltaEl = document.getElementById('split-delta');
    const dr = isRectVisible(deltaEl);
    const deltaText = (deltaEl?.textContent ?? '').trim();
    if (deltaEl && dr && deltaText) {
      const ds = window.getComputedStyle(deltaEl);
      drawText(ctx, deltaText, dr.left + dr.width * 0.5, dr.top + dr.height * 0.5, {
        weight: 900,
        size: ds.fontSize || '15px',
        color: ds.color || '#36e692',
        shadow: { color: 'rgba(0, 0, 0, 0.75)', blur: 10, offsetY: 2 },
      });
    }

    const mobileElev = document.getElementById('mobile-elev-canvas') as HTMLCanvasElement | null;
    const mer = isRectVisible(mobileElev);
    if (mobileElev && mer && mobileElev.width > 0 && mobileElev.height > 0) {
      ctx.drawImage(mobileElev, mer.left, mer.top, mer.width, mer.height);
    }

    const comboWrap = document.getElementById('combo-wrap');
    const comboPill = document.getElementById('combo-pill');
    const pr = comboWrap?.classList.contains('visible') ? isRectVisible(comboPill) : null;
    if (comboPill && pr) {
      const pStyle = window.getComputedStyle(comboPill);
      drawGlassBox(
        ctx,
        pr.left,
        pr.top,
        pr.width,
        pr.height,
        12,
        'rgba(10, 16, 28, 0.62)',
        pStyle.borderColor || 'rgba(255, 212, 71, 0.42)',
        { color: 'rgba(0, 0, 0, 0.34)', blur: 20, offsetY: 6 },
      );

      for (const [id, weight, fallbackSize] of [
        ['combo-mult', 900, '18px'],
        ['combo-pts', 800, '15px'],
        ['combo-total', 700, '10px'],
      ] as const) {
        const el = document.getElementById(id);
        const txt = (el?.textContent ?? '').trim();
        const r = el?.getBoundingClientRect();
        if (el && txt && r && r.width > 0) {
          const s = window.getComputedStyle(el);
          drawText(ctx, txt, r.left + r.width * 0.5, r.top + r.height * 0.5, {
            weight,
            size: s.fontSize || fallbackSize,
            color: s.color || '#ffffff',
          });
        }
      }

      const chainEl = document.getElementById('combo-chain');
      const chainText = (chainEl?.textContent ?? '').trim();
      if (chainEl && chainText) {
        const cr = chainEl.getBoundingClientRect();
        drawText(ctx, chainText.toUpperCase(), cr.left + cr.width * 0.5, cr.top + cr.height * 0.5, {
          weight: 700,
          size: '10px',
          color: '#7ef2ff',
        });
      }

      const barTrack = comboPill.querySelector<HTMLElement>('.combo-bar');
      const barFill = document.getElementById('combo-bar-fill');
      if (barTrack && barFill) {
        const tRect = barTrack.getBoundingClientRect();
        const fRect = barFill.getBoundingClientRect();
        drawGlassBox(
          ctx,
          tRect.left,
          tRect.top,
          tRect.width,
          tRect.height,
          4,
          'rgba(255, 255, 255, 0.14)',
        );
        if (fRect.width > 0.5) {
          const grad = ctx.createLinearGradient(tRect.left, 0, tRect.right, 0);
          grad.addColorStop(0, '#5ff3ff');
          grad.addColorStop(0.5, '#ffd447');
          grad.addColorStop(1, '#47ff9c');
          ctx.save();
          traceRoundedRect(ctx, fRect.left, fRect.top, fRect.width, fRect.height, 4);
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  private drawTopRightHud(ctx: CanvasRenderingContext2D): void {
    const drawTrimmedPill = (
      pillId: string,
      textId: string,
      fill: string,
      stroke: string,
      color: string,
    ) => {
      const pill = document.getElementById(pillId);
      const textEl = document.getElementById(textId);
      const r = isRectVisible(pill);
      if (!pill || !textEl || !r) return;
      const label = (textEl.textContent ?? '').toUpperCase();
      ctx.save();
      ctx.font = `800 10.5px ${FONT_STACK}`;
      const pillW = Math.min(r.width, ctx.measureText(label).width + 22);
      ctx.restore();
      const left = r.right - pillW;
      drawGlassBox(ctx, left, r.top, pillW, r.height, r.height * 0.5, fill, stroke);
      drawText(ctx, label, left + pillW * 0.5, r.top + r.height * 0.5, {
        size: '10.5px',
        color,
        shadow: { color: 'rgba(0, 0, 0, 0.65)', blur: 6 },
      });
    };

    drawTrimmedPill(
      'scene-pill',
      'scene-pill-text',
      'rgba(10, 18, 30, 0.48)',
      'rgba(255, 255, 255, 0.22)',
      '#f4f9ff',
    );

    const hazardPill = document.getElementById('hazard-pill');
    if (hazardPill?.classList.contains('active')) {
      drawTrimmedPill(
        'hazard-pill',
        'hazard-pill-text',
        'rgba(58, 12, 18, 0.72)',
        'rgba(255, 96, 96, 0.75)',
        '#ff9c9c',
      );
    }

    const pbLine = document.querySelector<HTMLElement>('.hud-pb-line');
    const pbRect = isRectVisible(pbLine);
    if (pbLine && pbRect) {
      const pbVal = document.getElementById('m-pb')?.textContent ?? '--:--.--';
      const medalEl = document.getElementById('next-medal-target');
      const medalText = (medalEl?.textContent ?? '').toUpperCase();
      const medalColor = medalEl ? window.getComputedStyle(medalEl).color : '#ffd447';
      const rightX = pbRect.right;
      const midY = pbRect.top + pbRect.height * 0.5;

      ctx.save();
      ctx.font = `800 11px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 1;

      ctx.fillStyle = medalColor;
      ctx.fillText(medalText, rightX, midY);
      const medalW = ctx.measureText(medalText).width;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.fillText(' · ', rightX - medalW, midY);
      const dotW = ctx.measureText(' · ').width;
      ctx.fillStyle = '#84d2ff';
      ctx.fillText(`PB ${pbVal}`, rightX - medalW - dotW, midY);
      ctx.restore();
    }
  }

  private drawCenterBanners(ctx: CanvasRenderingContext2D): void {
    const drawAlertBox = (
      wrapId: string,
      titleId: string,
      subId: string,
      fill: string,
      stroke: string,
      titleSize: string,
      subSize: string,
      barId?: string,
    ) => {
      const wrap = document.getElementById(wrapId);
      const r = wrap?.classList.contains('visible') ? isRectVisible(wrap) : null;
      if (!r) return;
      drawGlassBox(ctx, r.left, r.top, r.width, r.height, 14, fill, stroke, {
        color: 'rgba(0, 0, 0, 0.42)',
        blur: 24,
        offsetY: 8,
      });
      const titleEl = document.getElementById(titleId);
      if (titleEl) {
        const tr = titleEl.getBoundingClientRect();
        drawText(
          ctx,
          (titleEl.textContent ?? '').toUpperCase(),
          tr.left + tr.width * 0.5,
          tr.top + tr.height * 0.5,
          { weight: 900, size: titleSize, color: '#ff9c9c' },
        );
      }
      const subEl = document.getElementById(subId);
      if (subEl) {
        const sr = subEl.getBoundingClientRect();
        drawText(
          ctx,
          (subEl.textContent ?? '').toUpperCase(),
          sr.left + sr.width * 0.5,
          sr.top + sr.height * 0.5,
          { weight: 700, size: subSize, color: 'rgba(255, 236, 236, 0.94)' },
        );
      }
      if (barId) {
        const fillEl = document.getElementById(barId);
        const fr = fillEl?.getBoundingClientRect();
        if (fr && fr.width > 0.5) {
          drawGlassBox(ctx, fr.left, fr.top, fr.width, fr.height, 3, '#ff6b6b');
        }
      }
    };

    drawAlertBox(
      'hazard-warning',
      'hazard-warn-title',
      'hazard-warn-sub',
      'rgba(34, 10, 14, 0.78)',
      'rgba(255, 96, 96, 0.85)',
      '13px',
      '10.5px',
    );
    drawAlertBox(
      'wipeout-toast',
      'wipeout-title',
      'wipeout-sub',
      'rgba(20, 8, 12, 0.82)',
      'rgba(255, 92, 92, 0.72)',
      '15px',
      '11.5px',
      'wipeout-bar-fill',
    );

    const banner = document.getElementById('center-banner');
    if (banner?.classList.contains('visible') && isRectVisible(banner)) {
      const titleEl = document.getElementById('banner-title');
      if (titleEl) {
        const tr = titleEl.getBoundingClientRect();
        const ts = window.getComputedStyle(titleEl);
        drawText(
          ctx,
          (titleEl.textContent ?? '').toUpperCase(),
          tr.left + tr.width * 0.5,
          tr.top + tr.height * 0.5,
          {
            weight: 900,
            size: ts.fontSize || '38px',
            color: ts.color || '#ffffff',
            shadow: { color: 'rgba(0, 0, 0, 0.72)', blur: 20, offsetY: 4 },
          },
        );
      }
      const subEl = document.getElementById('banner-sub');
      if (subEl && (subEl.textContent ?? '').trim()) {
        const sr = subEl.getBoundingClientRect();
        const ss = window.getComputedStyle(subEl);
        drawText(
          ctx,
          (subEl.textContent ?? '').toUpperCase(),
          sr.left + sr.width * 0.5,
          sr.top + sr.height * 0.5,
          {
            weight: 700,
            size: ss.fontSize || '14px',
            color: ss.color || '#cfe8ff',
            shadow: { color: 'rgba(0, 0, 0, 0.8)', blur: 10, offsetY: 2 },
          },
        );
      }
    }
  }

  private drawBottomRightTelemetry(ctx: CanvasRenderingContext2D): void {
    const slopeEl = document.getElementById('slope-display');
    const sr = isRectVisible(slopeEl);
    if (slopeEl && sr) {
      drawGlassBox(
        ctx,
        sr.left,
        sr.top,
        sr.width,
        sr.height,
        sr.height * 0.5,
        'rgba(10, 18, 30, 0.54)',
        'rgba(255, 255, 255, 0.22)',
        { color: 'rgba(0, 0, 0, 0.28)', blur: 16, offsetY: 5 },
      );
      drawText(
        ctx,
        (slopeEl.textContent ?? '').toUpperCase(),
        sr.left + sr.width * 0.5,
        sr.top + sr.height * 0.5,
        {
          size: '11px',
          color: window.getComputedStyle(slopeEl).color || '#9be0ff',
          shadow: { color: 'rgba(0, 0, 0, 0.62)', blur: 6, offsetY: 1 },
        },
      );
    }

    const speedoWrap = document.getElementById('speedo-wrap');
    const speedoRect = isRectVisible(speedoWrap);
    if (speedoWrap && speedoRect) {
      this.drawSpeedometerDial(ctx, speedoWrap, speedoRect);
      return;
    }

    const mobilePill = document.getElementById('mobile-speed-pill');
    const mr = isRectVisible(mobilePill);
    if (mobilePill && mr) {
      drawGlassBox(
        ctx,
        mr.left,
        mr.top,
        mr.width,
        mr.height,
        14,
        'rgba(10, 18, 30, 0.62)',
        'rgba(255, 255, 255, 0.24)',
      );
      const cx = mr.left + mr.width * 0.5;
      const surfEl = document.getElementById('m-surface-display');
      drawText(
        ctx,
        document.getElementById('m-speed-display')?.textContent ?? '0',
        cx,
        mr.top + mr.height * 0.38,
        {
          weight: 900,
          size: '26px',
          color: '#f8fbff',
        },
      );
      drawText(ctx, 'KM/H', cx, mr.top + mr.height * 0.64, {
        size: '8px',
        color: 'rgba(215, 232, 252, 0.68)',
      });
      drawText(ctx, (surfEl?.textContent ?? '').toUpperCase(), cx, mr.top + mr.height * 0.84, {
        size: '8px',
        color: surfEl ? window.getComputedStyle(surfEl).color : '#9be0ff',
      });
    }
  }

  private readArcFrac(elId: string, arcLen: number): number {
    const el = document.getElementById(elId);
    const raw = parseFloat(
      el?.style.strokeDashoffset || el?.getAttribute('stroke-dashoffset') || String(arcLen),
    );
    return Math.max(0, Math.min(1, 1 - (Number.isFinite(raw) ? raw : arcLen) / arcLen));
  }

  private drawSpeedometerDial(
    ctx: CanvasRenderingContext2D,
    speedoWrap: HTMLElement,
    rect: DOMRect,
  ): void {
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const scale = rect.width / 180;
    const radius = rect.width * 0.5;
    const isSurge = speedoWrap.classList.contains('surge');
    const isRedline = speedoWrap.classList.contains('redline');
    const speedFrac = this.readArcFrac('speed-arc', SPEED_ARC_LEN);
    const pumpFrac = this.readArcFrac('pump-arc', PUMP_ARC_LEN);

    ctx.save();
    ctx.shadowColor = isSurge
      ? 'rgba(71, 255, 156, 0.45)'
      : isRedline
        ? 'rgba(255, 91, 91, 0.42)'
        : 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = isSurge || isRedline ? 28 : 24;
    ctx.shadowOffsetY = isSurge || isRedline ? 4 : 10;

    const bgGrad = ctx.createRadialGradient(cx, cy - radius * 0.16, radius * 0.1, cx, cy, radius);
    bgGrad.addColorStop(0, 'rgba(10, 18, 30, 0.58)');
    bgGrad.addColorStop(0.72, 'rgba(8, 14, 24, 0.66)');
    bgGrad.addColorStop(1, 'rgba(6, 12, 22, 0.74)');
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = isSurge
      ? 'rgba(71, 255, 156, 0.78)'
      : isRedline
        ? 'rgba(255, 107, 74, 0.78)'
        : 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const startRad = (140 * Math.PI) / 180;
    const sweepRad = (260 * Math.PI) / 180;
    const endRad = startRad + sweepRad;
    ctx.lineCap = 'round';

    const drawArc = (
      r: number,
      width: number,
      stroke: string | CanvasGradient,
      frac = 1,
      glow?: string,
    ) => {
      ctx.save();
      if (glow) {
        ctx.shadowColor = glow;
        ctx.shadowBlur = 7 * scale;
      }
      ctx.beginPath();
      ctx.arc(cx, cy, r * scale, startRad, frac >= 1 ? endRad : startRad + sweepRad * frac);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width * scale;
      ctx.stroke();
      ctx.restore();
    };

    drawArc(72, 10, 'rgba(255, 255, 255, 0.11)');
    if (speedFrac > 0.004) {
      const arcGrad = ctx.createLinearGradient(rect.left, rect.bottom, rect.right, rect.top);
      arcGrad.addColorStop(0, '#4de8ff');
      arcGrad.addColorStop(0.48, '#47ff9c');
      arcGrad.addColorStop(0.78, '#ffd447');
      arcGrad.addColorStop(1, '#ff5252');
      drawArc(
        72,
        10,
        arcGrad,
        speedFrac,
        speedFrac > 0.75 ? 'rgba(255, 130, 70, 0.55)' : 'rgba(71, 255, 156, 0.55)',
      );
    }

    drawArc(58, 4, 'rgba(255, 255, 255, 0.08)');
    if (pumpFrac > 0.004) {
      drawArc(58, 4, '#47ff9c', pumpFrac, 'rgba(71, 255, 156, 0.6)');
    }

    for (let i = 0; i <= 18; i++) {
      const kmhVal = i * 10;
      const isMajor = kmhVal % 20 === 0;
      const isTickRed = kmhVal >= 140;
      const rad = ((-130 + (i / 18) * 260 - 90) * Math.PI) / 180;
      const rInner = (isMajor ? 75 : 78) * scale;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * rInner, cy + Math.sin(rad) * rInner);
      ctx.lineTo(cx + Math.cos(rad) * 82 * scale, cy + Math.sin(rad) * 82 * scale);
      ctx.strokeStyle = isTickRed
        ? 'rgba(255, 92, 92, 0.85)'
        : isMajor
          ? 'rgba(235, 245, 255, 0.72)'
          : 'rgba(235, 245, 255, 0.28)';
      ctx.lineWidth = (isMajor ? 1.8 : 1) * scale;
      ctx.stroke();

      if (kmhVal % 60 === 0) {
        drawText(
          ctx,
          String(kmhVal),
          cx + Math.cos(rad) * 47 * scale,
          cy + Math.sin(rad) * 47 * scale,
          {
            weight: 700,
            size: `${(8.5 * scale).toFixed(1)}px`,
            color: isTickRed ? 'rgba(255, 118, 108, 0.85)' : 'rgba(210, 228, 248, 0.5)',
          },
        );
      }
    }

    // Rotating needle
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(((-130 + speedFrac * 260) * Math.PI) / 180);
    ctx.shadowColor = 'rgba(255, 255, 255, 0.7)';
    ctx.shadowBlur = 6 * scale;
    ctx.beginPath();
    ctx.moveTo(0, -64 * scale);
    ctx.lineTo(0, -77 * scale);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3 * scale;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -72 * scale, 2.6 * scale, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    drawText(
      ctx,
      document.getElementById('speed-display')?.textContent ?? '0',
      cx,
      cy + 2 * scale,
      {
        weight: 900,
        size: `${(46 * scale).toFixed(1)}px`,
        color: '#f8fbff',
        shadow: { color: 'rgba(95, 243, 255, 0.28)', blur: 14, offsetY: 2 },
      },
    );
    drawText(ctx, 'KM/H', cx, cy + 27 * scale, {
      size: `${(10 * scale).toFixed(1)}px`,
      color: 'rgba(215, 232, 252, 0.64)',
    });

    const surfEl = document.getElementById('surface-display');
    const surfRect = isRectVisible(surfEl);
    if (surfEl && surfRect) {
      drawGlassBox(
        ctx,
        surfRect.left,
        surfRect.top,
        surfRect.width,
        surfRect.height,
        surfRect.height * 0.5,
        'rgba(255, 255, 255, 0.08)',
        'rgba(255, 255, 255, 0.14)',
      );
      drawText(
        ctx,
        (surfEl.textContent ?? '').toUpperCase(),
        surfRect.left + surfRect.width * 0.5,
        surfRect.top + surfRect.height * 0.5,
        {
          size: `${(9.5 * scale).toFixed(1)}px`,
          color: window.getComputedStyle(surfEl).color || '#9be0ff',
        },
      );
    }

    ctx.restore();
  }
}
