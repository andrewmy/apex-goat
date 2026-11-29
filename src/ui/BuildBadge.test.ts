// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('virtual:build-info', () => ({
  BUILD_STAMP: '20261129220000',
}));

import { BuildBadge } from './BuildBadge';

describe('BuildBadge', () => {
  beforeEach(() => {
    document.body.innerHTML = `<button id="build-badge"></button>`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('does not reload on accidental click when build is current, tolerates missing DOM element, and cleans up on dispose', () => {
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { href: 'http://localhost/', reload: reloadSpy },
      configurable: true,
    });

    const badge = new BuildBadge();
    const btn = document.getElementById('build-badge') as HTMLButtonElement;
    expect(btn.textContent).toMatch(/^b/);

    // Idle click in production must NOT nuke the player's run!
    btn.click();
    expect(reloadSpy).not.toHaveBeenCalled();

    // Only once marked outdated does clicking reload the page
    (badge as unknown as { markOutdated: (s: string) => void }).markOutdated('20990101000000');
    expect(btn.classList.contains('needs-reload')).toBe(true);
    btn.click();
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    badge.dispose();
    // Clicking after dispose must not fire again
    btn.click();
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Missing #build-badge element must not throw
    document.body.innerHTML = '';
    expect(() => new BuildBadge().dispose()).not.toThrow();
  });
});
