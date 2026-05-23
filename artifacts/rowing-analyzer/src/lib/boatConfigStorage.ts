import type { BoatConfig } from "../pages/Analyzer";

const LAST_KEY = "rowing-analyzer:last-boat-config:v1";
const PRESETS_KEY = "rowing-analyzer:boat-config-presets:v1";

export interface BoatPreset {
  name: string;
  config: BoatConfig;
  updatedAt: number;
}

function readLocalStorage<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private-mode failures are non-fatal — defaults will be used instead.
  }
}

/**
 * Load the last-used boat config, merging it with the supplied defaults so any
 * missing or stale fields fall back to safe values. Returns null if nothing
 * was stored or the stored value was unusable.
 */
export function loadLastBoatConfig(defaults?: BoatConfig): BoatConfig | null {
  const raw = readLocalStorage<unknown>(LAST_KEY);
  if (!raw || typeof raw !== "object") return null;
  if (!defaults) return raw as BoatConfig;
  return { ...defaults, ...(raw as Partial<BoatConfig>) };
}

export function saveLastBoatConfig(cfg: BoatConfig): void {
  writeLocalStorage(LAST_KEY, cfg);
}

export function listBoatPresets(): BoatPreset[] {
  const arr = readLocalStorage<BoatPreset[]>(PRESETS_KEY) ?? [];
  return arr.sort((a, b) => a.name.localeCompare(b.name));
}

export function presetExists(name: string): boolean {
  return listBoatPresets().some(p => p.name === name.trim());
}

export function saveBoatPreset(name: string, config: BoatConfig): BoatPreset[] {
  const trimmed = name.trim();
  if (!trimmed) return listBoatPresets();
  const all = listBoatPresets().filter(p => p.name !== trimmed);
  all.push({ name: trimmed, config, updatedAt: Date.now() });
  writeLocalStorage(PRESETS_KEY, all);
  return listBoatPresets();
}

export function deleteBoatPreset(name: string): BoatPreset[] {
  const all = listBoatPresets().filter(p => p.name !== name);
  writeLocalStorage(PRESETS_KEY, all);
  return all;
}

export function getBoatPreset(name: string): BoatPreset | undefined {
  return listBoatPresets().find(p => p.name === name);
}
