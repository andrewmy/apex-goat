// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('analytics', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    document.head.innerHTML = '';
    delete window.goatcounter;
  });

  afterEach(() => {
    vi.useRealTimers();
    document.head.innerHTML = '';
    delete window.goatcounter;
  });

  it('sends immediately when goatcounter is ready, strips leading slashes, and deduplicates trackEventOnce', async () => {
    const count = vi.fn();
    window.goatcounter = { count };
    const { trackEvent, trackEventOnce } = await import('./analytics');

    trackEvent('///run/start', 'Run Start');
    trackEvent('///'); // empty after stripping -> ignored
    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith({ path: 'run/start', title: 'Run Start', event: true });

    trackEventOnce('/camera/gopro', 'Camera: gopro');
    trackEventOnce('camera/gopro', 'Camera: gopro');
    expect(count).toHaveBeenCalledTimes(2);
    expect(count).toHaveBeenLastCalledWith({
      path: 'camera/gopro',
      title: 'Camera: gopro',
      event: true,
    });

    // Exceptions from goatcounter.count must never propagate
    count.mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    expect(() => trackEvent('run/finish')).not.toThrow();
  });

  it('queues up to 16 events while script loads and flushes them FIFO on load', async () => {
    const script = document.createElement('script');
    script.setAttribute('data-goatcounter', 'https://example.goatcounter.com/count');
    document.head.appendChild(script);

    const { trackEvent } = await import('./analytics');

    for (let i = 0; i < 20; i++) {
      trackEvent(`ev/${i}`);
    }

    const count = vi.fn();
    window.goatcounter = { count };
    script.dispatchEvent(new Event('load'));

    // Capped at MAX_QUEUED_EVENTS = 16
    expect(count).toHaveBeenCalledTimes(16);
    expect(count).toHaveBeenNthCalledWith(1, { path: 'ev/0', event: true });
    expect(count).toHaveBeenNthCalledWith(16, { path: 'ev/15', event: true });
  });

  it('discards queued events on script error or 10s timeout and no-ops without script tag', async () => {
    // 1. No script tag -> safely no-ops
    const noScriptMod = await import('./analytics');
    expect(() => noScriptMod.trackEvent('game/start')).not.toThrow();

    // 2. Script error discards queue
    vi.resetModules();
    const errScript = document.createElement('script');
    errScript.setAttribute('data-goatcounter', 'https://example.goatcounter.com/count');
    document.head.appendChild(errScript);

    const errMod = await import('./analytics');
    errMod.trackEvent('before/error');
    errScript.dispatchEvent(new Event('error'));
    const countAfterErr = vi.fn();
    window.goatcounter = { count: countAfterErr };
    errScript.dispatchEvent(new Event('load'));
    expect(countAfterErr).not.toHaveBeenCalled();

    // 3. Timeout after 10s discards queue
    vi.resetModules();
    document.head.innerHTML = '';
    delete window.goatcounter;
    const slowScript = document.createElement('script');
    slowScript.setAttribute('data-goatcounter', 'https://example.goatcounter.com/count');
    document.head.appendChild(slowScript);

    const slowMod = await import('./analytics');
    slowMod.trackEvent('before/timeout');
    vi.advanceTimersByTime(10_000);
    const countAfterTimeout = vi.fn();
    window.goatcounter = { count: countAfterTimeout };
    slowScript.dispatchEvent(new Event('load'));
    expect(countAfterTimeout).not.toHaveBeenCalled();
  });
});
