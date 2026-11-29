// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OnboardingPointers } from './OnboardingPointers';

function setupOnboardingDom(): HTMLElement {
  document.body.innerHTML = `
    <div id="onboarding-pointers">
      <div data-callout="map"></div>
      <div data-callout="scene"></div>
      <div data-callout="help"></div>
    </div>
  `;
  return document.getElementById('onboarding-pointers')!;
}

describe('OnboardingPointers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    setupOnboardingDom();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    window.localStorage.clear();
  });

  it('skips onboarding on mobile, narrow viewports, or returning visitors', () => {
    const layer = document.getElementById('onboarding-pointers')!;

    // Mobile profile
    const mobile = new OnboardingPointers(true);
    mobile.startAfterDropIn();
    mobile.update(2.0, 0);
    expect(layer.classList.contains('visible')).toBe(false);

    // Narrow viewport (<= 820px)
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
    const narrow = new OnboardingPointers(false);
    narrow.startAfterDropIn();
    narrow.update(2.0, 0);
    expect(layer.classList.contains('visible')).toBe(false);

    // Already onboarded in localStorage
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    window.localStorage.setItem('apex-goat-onboarded-v1', '1');
    const returning = new OnboardingPointers(false);
    returning.startAfterDropIn();
    returning.update(2.0, 0);
    expect(layer.classList.contains('visible')).toBe(false);
  });

  it('shows after 1.2s, suspends during pause, and completes when all callouts are dismissed', () => {
    const layer = document.getElementById('onboarding-pointers')!;
    const onboarding = new OnboardingPointers(false);

    onboarding.startAfterDropIn();
    onboarding.update(1.1, 0);
    expect(layer.classList.contains('visible')).toBe(false);

    onboarding.update(0.2, 0);
    expect(layer.classList.contains('visible')).toBe(true);

    onboarding.setSuspended(true);
    expect(layer.classList.contains('suspended')).toBe(true);
    onboarding.setSuspended(false);
    expect(layer.classList.contains('suspended')).toBe(false);

    // Dismissing callouts one by one marks each dismissed and persists completion on the last
    onboarding.dismiss('map');
    expect(layer.querySelector('[data-callout="map"]')?.classList.contains('dismissed')).toBe(true);
    expect(window.localStorage.getItem('apex-goat-onboarded-v1')).toBeNull();

    onboarding.dismiss('scene');
    onboarding.dismiss('help');
    expect(layer.classList.contains('visible')).toBe(false);
    expect(window.localStorage.getItem('apex-goat-onboarded-v1')).toBe('1');
  });

  it('auto-completes at Checkpoint 1 or after 11.2s of active play', () => {
    const layer = document.getElementById('onboarding-pointers')!;
    const cpFlow = new OnboardingPointers(false);
    cpFlow.startAfterDropIn();
    cpFlow.update(1.5, 0);
    expect(layer.classList.contains('visible')).toBe(true);

    cpFlow.update(0.1, 1);
    expect(layer.classList.contains('visible')).toBe(false);
    expect(window.localStorage.getItem('apex-goat-onboarded-v1')).toBe('1');

    // Fresh instance tests 11.2s timeout auto-dismiss
    window.localStorage.clear();
    const timeoutFlow = new OnboardingPointers(false);
    timeoutFlow.startAfterDropIn();
    timeoutFlow.update(1.5, 0);
    expect(layer.classList.contains('visible')).toBe(true);

    timeoutFlow.update(9.8, 0);
    expect(layer.classList.contains('visible')).toBe(false);
    expect(window.localStorage.getItem('apex-goat-onboarded-v1')).toBe('1');
  });
});
