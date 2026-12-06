import { invoke } from "@tauri-apps/api/core";
import type { AiProfile, CommitTemplate } from "./types";

export interface SettingsFileData {
  version: number;
  profiles?: AiProfile[];
  activeProfileId?: string;
  commitTemplates?: CommitTemplate[];
  activeTemplateId?: string | null;
  prTemplate?: string;
  skillPromptTemplate?: string;
  extraSkillDirs?: string[];
  kv: Record<string, string>;
}

const LEGACY_STRUCTURED_KEYS = new Set([
  "gitmerged.aiCommitConfig",
  "gitmerged.ai.profiles.v1",
  "gitmerged.ai.activeProfileId.v1",
  "gitmerged.commitTemplates",
  "gitmerged.activeTemplateId",
  "gitmerged.prTemplate",
  "gitmerged.skillPromptTemplate",
  "gitmerged.extraSkillDirs",
  "gitmerged.enabledSkillPaths",
  "gitmerged.ai.enabledSkillsByScope.v1",
]);

let state: SettingsFileData = {
  version: 2,
  kv: {},
};

let initialized = false;
let persistTimer: number | null = null;
let dirty = false;

function persistNow() {
  if (!dirty) return;
  dirty = false;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    const payload: SettingsFileData = {
      ...state,
      version: 2,
      kv: { ...state.kv },
    };
    const content = JSON.stringify(payload, null, 2) + "\n";
    void invoke<string>("save_ai_settings_file_cmd", { content }).catch(() => {
      // Ignore write errors in non-Tauri browser preview
    });
  } catch {
    // ignore
  }
}

function schedulePersist() {
  dirty = true;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    persistNow();
  }, 150);
}

/**
 * Loads ~/.config/gitmerged/settings.json (or %APPDATA%\gitmerged\settings.json on Windows)
 * into memory once before React renders, migrating any legacy `gitmerged.*` localStorage
 * entries on first run so dev and installed builds share 100% of app state.
 */
export async function initAppStore(): Promise<void> {
  if (initialized) return;
  initialized = true;

  let loadedFromDisk = false;
  try {
    const raw = await invoke<string | null>("load_ai_settings_file_cmd");
    if (raw && raw.trim()) {
      const parsed = JSON.parse(raw) as Partial<SettingsFileData>;
      if (parsed && typeof parsed === "object") {
        state = {
          version: 2,
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles : undefined,
          activeProfileId:
            typeof parsed.activeProfileId === "string" ? parsed.activeProfileId : undefined,
          commitTemplates: Array.isArray(parsed.commitTemplates)
            ? parsed.commitTemplates
            : undefined,
          activeTemplateId:
            parsed.activeTemplateId === null || typeof parsed.activeTemplateId === "string"
              ? parsed.activeTemplateId
              : undefined,
          prTemplate: typeof parsed.prTemplate === "string" ? parsed.prTemplate : undefined,
          skillPromptTemplate:
            typeof parsed.skillPromptTemplate === "string"
              ? parsed.skillPromptTemplate
              : undefined,
          extraSkillDirs: Array.isArray(parsed.extraSkillDirs)
            ? parsed.extraSkillDirs.filter((x): x is string => typeof x === "string")
            : undefined,
          kv:
            parsed.kv && typeof parsed.kv === "object" && !Array.isArray(parsed.kv)
              ? { ...(parsed.kv as Record<string, string>) }
              : {},
        };
        loadedFromDisk = true;
      }
    }
  } catch {
    // Running outside Tauri or unreadable file — fall back to legacy migration below
  }

  // One-time seamless migration from legacy localStorage keys into settings.json
  let migrated = false;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      // Migrate structured AI settings if not present on disk yet
      if (!state.profiles) {
        const rawProfiles = window.localStorage.getItem("gitmerged.ai.profiles.v1");
        if (rawProfiles) {
          const parsed = JSON.parse(rawProfiles);
          if (Array.isArray(parsed) && parsed.length > 0) {
            state.profiles = parsed;
            migrated = true;
          }
        }
      }
      if (!state.activeProfileId) {
        const activeId = window.localStorage.getItem("gitmerged.ai.activeProfileId.v1");
        if (activeId) {
          state.activeProfileId = activeId;
          migrated = true;
        }
      }
      if (!state.commitTemplates) {
        const rawTpls = window.localStorage.getItem("gitmerged.commitTemplates");
        if (rawTpls) {
          const parsed = JSON.parse(rawTpls);
          if (Array.isArray(parsed) && parsed.length > 0) {
            state.commitTemplates = parsed;
            migrated = true;
          }
        }
      }
      if (state.activeTemplateId === undefined) {
        const activeTpl = window.localStorage.getItem("gitmerged.activeTemplateId");
        if (activeTpl) {
          state.activeTemplateId = activeTpl;
          migrated = true;
        }
      }
      if (state.prTemplate === undefined) {
        const prTpl = window.localStorage.getItem("gitmerged.prTemplate");
        if (prTpl !== null) {
          state.prTemplate = prTpl;
          migrated = true;
        }
      }
      if (state.skillPromptTemplate === undefined) {
        const sp = window.localStorage.getItem("gitmerged.skillPromptTemplate");
        if (sp !== null && sp.trim()) {
          state.skillPromptTemplate = sp;
          migrated = true;
        }
      }
      if (!state.extraSkillDirs) {
        const rawDirs = window.localStorage.getItem("gitmerged.extraSkillDirs");
        if (rawDirs) {
          const parsed = JSON.parse(rawDirs);
          if (Array.isArray(parsed)) {
            state.extraSkillDirs = parsed.filter((x): x is string => typeof x === "string");
            migrated = true;
          }
        }
      }

      // Migrate all other gitmerged.* preference keys into kv if missing
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith("gitmerged.") || LEGACY_STRUCTURED_KEYS.has(k)) continue;
        if (state.kv[k] === undefined) {
          const v = window.localStorage.getItem(k);
          if (v !== null) {
            state.kv[k] = v;
            migrated = true;
          }
        }
      }
    }
  } catch {
    // ignore migration errors
  }

  if (migrated || !loadedFromDisk) {
    dirty = true;
    persistNow();
  }

  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", () => {
      persistNow();
    });
  }
}

export function storeGet(key: string): string | null {
  return Object.prototype.hasOwnProperty.call(state.kv, key) ? state.kv[key] : null;
}

export function storeSet(key: string, value: string): void {
  if (state.kv[key] === value) return;
  state.kv[key] = value;
  schedulePersist();
}

export function storeRemove(key: string): void {
  if (!Object.prototype.hasOwnProperty.call(state.kv, key)) return;
  delete state.kv[key];
  schedulePersist();
}

export function storeGetSection<K extends keyof SettingsFileData>(key: K): SettingsFileData[K] {
  return state[key];
}

export function storeSetSection<K extends keyof SettingsFileData>(
  key: K,
  value: SettingsFileData[K]
): void {
  state[key] = value;
  schedulePersist();
}
