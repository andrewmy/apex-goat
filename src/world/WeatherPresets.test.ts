// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getNextScenePresetId,
  getScenePreset,
  loadSavedScenePresetId,
  SCENE_PRESETS,
  SCENE_STORAGE_KEY,
  ScenePresetId,
} from './WeatherPresets';

describe('WeatherPresets', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves known presets and falls back to noon on unknown id', () => {
    expect(getScenePreset('alpenglow').id).toBe('alpenglow');
    expect(getScenePreset('invalid' as ScenePresetId).id).toBe('noon');
  });

  it('cycles through all presets and wraps around', () => {
    const ids = SCENE_PRESETS.map((p) => p.id);
    for (let i = 0; i < ids.length; i++) {
      const next = getNextScenePresetId(ids[i]);
      expect(next).toBe(ids[(i + 1) % ids.length]);
    }
  });

  it('loads valid saved scene preset and falls back to noon on invalid or throwing storage', () => {
    expect(loadSavedScenePresetId()).toBe('noon');

    window.localStorage.setItem(SCENE_STORAGE_KEY, 'squall');
    expect(loadSavedScenePresetId()).toBe('squall');

    window.localStorage.setItem(SCENE_STORAGE_KEY, 'bogus-weather');
    expect(loadSavedScenePresetId()).toBe('noon');

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(loadSavedScenePresetId()).toBe('noon');
  });
});
