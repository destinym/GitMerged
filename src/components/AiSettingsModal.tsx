import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Check, FileText, FolderOpen, Play, Plus, RefreshCw, RotateCcw, Search, Sparkles, Square, Terminal, Trash2, X, Zap } from "lucide-react";
import type { AiCommitConfig, AiProfile, AiProvider, CommitTemplate, SkillEntry } from "../types";
import { useI18n } from "../i18n";

const AI_CONFIG_KEY = "gitmerged.aiCommitConfig";
const TEMPLATES_KEY = "gitmerged.commitTemplates";
const ACTIVE_TEMPLATE_KEY = "gitmerged.activeTemplateId";
const PR_TEMPLATE_KEY = "gitmerged.prTemplate";
const ENABLED_SKILLS_KEY = "gitmerged.enabledSkillPaths";
const DEFAULT_SKILL_KEY = "gitmerged.defaultSkillPath";
const EXTRA_SKILL_DIRS_KEY = "gitmerged.extraSkillDirs";
const SKILL_PROMPT_TEMPLATE_KEY = "gitmerged.skillPromptTemplate";

export const DEFAULT_SKILL_PROMPT_TEMPLATE = `You must follow the Agent Skill instructions below to complete the user's request.
Skill Name: {skill_name}
Skill Directory: {skill_dir} (resolve any relative script/reference paths in the skill from this directory)

=== Skill Instructions ({skill_path}) ===
{skill_content}

=== Git Context ===
{git_context}

=== User Instruction ===
{instruction}`;

export function loadSkillPromptTemplate(): string {
  try {
    const saved = localStorage.getItem(SKILL_PROMPT_TEMPLATE_KEY);
    if (saved !== null && saved.trim().length > 0) return saved;
  } catch {
    // ignore
  }
  return DEFAULT_SKILL_PROMPT_TEMPLATE;
}

export function saveSkillPromptTemplate(value: string) {
  try {
    if (value.trim().length === 0 || value === DEFAULT_SKILL_PROMPT_TEMPLATE) {
      localStorage.removeItem(SKILL_PROMPT_TEMPLATE_KEY);
    } else {
      localStorage.setItem(SKILL_PROMPT_TEMPLATE_KEY, value);
    }
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

export function loadPrTemplate(): string {
  try {
    return localStorage.getItem(PR_TEMPLATE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function savePrTemplate(value: string) {
  try {
    localStorage.setItem(PR_TEMPLATE_KEY, value);
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

export function loadDefaultSkillPath(): string | null {
  try {
    return localStorage.getItem(DEFAULT_SKILL_KEY) || null;
  } catch {
    return null;
  }
}

export function saveDefaultSkillPath(path: string | null) {
  try {
    if (path) localStorage.setItem(DEFAULT_SKILL_KEY, path);
    else localStorage.removeItem(DEFAULT_SKILL_KEY);
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

const ENABLED_SKILLS_BY_SCOPE_KEY = "gitmerged.ai.enabledSkillsByScope.v1";

export function getAiSkillScopeKey(cfg: AiCommitConfig): string {
  if (cfg.provider === "cli") {
    const bin =
      cfg.cliCommand
        .trim()
        .split(/\s+/)[0]
        ?.split(/[\\/]/)
        .pop()
        ?.toLowerCase() || "cli";
    return `cli:${bin}`;
  }
  const model = cfg.model.trim().toLowerCase() || "default";
  return `${cfg.provider}:${model}`;
}

function readEnabledSkillsScopeMap(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(ENABLED_SKILLS_BY_SCOPE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string[]>;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

export function loadEnabledSkillPaths(cfg?: AiCommitConfig): string[] {
  try {
    const profiles = loadAiProfiles();
    const activeId = loadActiveAiProfileId();
    const active = profiles.find((p) => p.id === activeId) ?? profiles[0];
    if (!cfg || getAiSkillScopeKey(active.config) === getAiSkillScopeKey(cfg)) {
      return active.enabledSkills;
    }
    const targetScope = getAiSkillScopeKey(cfg);
    const matched = profiles.find((p) => getAiSkillScopeKey(p.config) === targetScope);
    if (matched) return matched.enabledSkills;
    return loadLegacyEnabledSkillsRaw(cfg);
  } catch {
    // ignore
  }
  return [];
}

export function saveEnabledSkillPaths(paths: string[], cfg?: AiCommitConfig) {
  try {
    const unique = Array.from(new Set(paths.filter(Boolean)));
    const profiles = loadAiProfiles();
    const activeId = loadActiveAiProfileId();
    const targetScope = cfg ? getAiSkillScopeKey(cfg) : null;
    const updated = profiles.map((p) => {
      if (!cfg && p.id === activeId) return { ...p, enabledSkills: unique };
      if (targetScope && getAiSkillScopeKey(p.config) === targetScope) {
        return { ...p, enabledSkills: unique };
      }
      return p;
    });
    saveAiProfilesAndActive(updated, activeId);
  } catch {
    // ignore
  }
}

export function loadExtraSkillDirs(): string[] {
  try {
    const raw = localStorage.getItem(EXTRA_SKILL_DIRS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveExtraSkillDirs(dirs: string[]) {
  try {
    localStorage.setItem(EXTRA_SKILL_DIRS_KEY, JSON.stringify(dirs));
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT));
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

export const DEFAULT_AI_CONFIG: AiCommitConfig = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  cliCommand: "claude -p",
  language: "zh",
  customPrompt: "",
  cliTimeoutSecs: 600,
};

export const DEFAULT_COMMIT_TEMPLATES: CommitTemplate[] = [
  {
    id: "conventional",
    name: "Conventional Commits",
    content: "feat(scope): 简述本次改动\n\n- 主要变更点 1\n- 主要变更点 2",
  },
  {
    id: "bugfix",
    name: "Bug Fix (原因/方案)",
    content: "fix: 修复问题描述\n\n原因：\n方案：",
  },
  {
    id: "ticket",
    name: "任务/需求关联",
    content: "feat: [#任务号] 简述需求改动\n\n- 变更内容：\n- 影响范围：",
  },
];

const AI_PROFILES_KEY = "gitmerged.ai.profiles.v1";
const ACTIVE_AI_PROFILE_ID_KEY = "gitmerged.ai.activeProfileId.v1";

function loadLegacyAiConfigRaw(): AiCommitConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_AI_CONFIG, ...parsed };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_AI_CONFIG };
}

function loadLegacyEnabledSkillsRaw(cfg: AiCommitConfig): string[] {
  try {
    const scopeKey = getAiSkillScopeKey(cfg);
    const map = readEnabledSkillsScopeMap();
    if (Object.prototype.hasOwnProperty.call(map, scopeKey)) {
      const list = map[scopeKey];
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
    }
    const raw = localStorage.getItem(ENABLED_SKILLS_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string");
    }
    const legacy = localStorage.getItem(DEFAULT_SKILL_KEY);
    if (legacy) return [legacy];
  } catch {
    // ignore
  }
  return [];
}

export function loadAiProfiles(): AiProfile[] {
  try {
    const raw = localStorage.getItem(AI_PROFILES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((p, idx) => {
          const cfg: AiCommitConfig = { ...DEFAULT_AI_CONFIG, ...(p?.config ?? {}) };
          const summary = getAiConfigSummary(cfg);
          const name =
            typeof p?.name === "string" && p.name.trim() ? p.name.trim() : summary.label;
          const enabledSkills = Array.isArray(p?.enabledSkills)
            ? p.enabledSkills.filter((x: unknown): x is string => typeof x === "string")
            : [];
          return {
            id: typeof p?.id === "string" && p.id ? p.id : `profile-${idx}`,
            name,
            config: cfg,
            enabledSkills,
          };
        });
      }
    }
  } catch {
    // ignore
  }
  const legacyCfg = loadLegacyAiConfigRaw();
  const initial: AiProfile = {
    id: "profile-default",
    name: getAiConfigSummary(legacyCfg).label,
    config: legacyCfg,
    enabledSkills: loadLegacyEnabledSkillsRaw(legacyCfg),
  };
  return [initial];
}

export function loadActiveAiProfileId(): string {
  const profiles = loadAiProfiles();
  try {
    const saved = localStorage.getItem(ACTIVE_AI_PROFILE_ID_KEY);
    if (saved && profiles.some((p) => p.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return profiles[0].id;
}

export function loadActiveAiProfile(): AiProfile {
  const profiles = loadAiProfiles();
  const activeId = loadActiveAiProfileId();
  return profiles.find((p) => p.id === activeId) ?? profiles[0];
}

export function saveAiProfilesAndActive(profiles: AiProfile[], activeId: string) {
  try {
    const safeProfiles = profiles.length > 0 ? profiles : loadAiProfiles();
    const active = safeProfiles.find((p) => p.id === activeId) ?? safeProfiles[0];
    localStorage.setItem(AI_PROFILES_KEY, JSON.stringify(safeProfiles));
    localStorage.setItem(ACTIVE_AI_PROFILE_ID_KEY, active.id);
    localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(active.config));
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT));
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

interface SharedAiSettingsFile {
  version: number;
  profiles?: AiProfile[];
  activeProfileId?: string;
  commitTemplates?: CommitTemplate[];
  activeTemplateId?: string | null;
  prTemplate?: string;
  skillPromptTemplate?: string;
  extraSkillDirs?: string[];
}

let persistTimer: number | null = null;

function buildSharedSettingsSnapshot(): SharedAiSettingsFile {
  return {
    version: 1,
    profiles: loadAiProfiles(),
    activeProfileId: loadActiveAiProfileId(),
    commitTemplates: loadCommitTemplates(),
    activeTemplateId: loadActiveTemplateId(),
    prTemplate: loadPrTemplate(),
    skillPromptTemplate: loadSkillPromptTemplate(),
    extraSkillDirs: loadExtraSkillDirs(),
  };
}

function schedulePersistAiSettingsToDisk() {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const content = JSON.stringify(buildSharedSettingsSnapshot(), null, 2) + "\n";
      void invoke<string>("save_ai_settings_file_cmd", { content }).catch(() => {
        // ignore disk write errors in non-Tauri preview
      });
    } catch {
      // ignore
    }
  }, 150);
}

export async function hydrateAiSettingsFromDisk(): Promise<void> {
  try {
    const raw = await invoke<string | null>("load_ai_settings_file_cmd");
    if (raw && raw.trim()) {
      const data = JSON.parse(raw) as SharedAiSettingsFile;
      if (Array.isArray(data.profiles) && data.profiles.length > 0) {
        const activeId =
          data.activeProfileId && data.profiles.some((p) => p.id === data.activeProfileId)
            ? data.activeProfileId
            : data.profiles[0].id;
        const active = data.profiles.find((p) => p.id === activeId) ?? data.profiles[0];
        localStorage.setItem(AI_PROFILES_KEY, JSON.stringify(data.profiles));
        localStorage.setItem(ACTIVE_AI_PROFILE_ID_KEY, activeId);
        localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ ...DEFAULT_AI_CONFIG, ...active.config }));
      }
      if (Array.isArray(data.commitTemplates) && data.commitTemplates.length > 0) {
        localStorage.setItem(TEMPLATES_KEY, JSON.stringify(data.commitTemplates));
      }
      if (data.activeTemplateId !== undefined) {
        if (data.activeTemplateId) {
          localStorage.setItem(ACTIVE_TEMPLATE_KEY, data.activeTemplateId);
        } else {
          localStorage.removeItem(ACTIVE_TEMPLATE_KEY);
        }
      }
      if (typeof data.prTemplate === "string") {
        localStorage.setItem(PR_TEMPLATE_KEY, data.prTemplate);
      }
      if (typeof data.skillPromptTemplate === "string") {
        localStorage.setItem(SKILL_PROMPT_TEMPLATE_KEY, data.skillPromptTemplate);
      }
      if (Array.isArray(data.extraSkillDirs)) {
        localStorage.setItem(EXTRA_SKILL_DIRS_KEY, JSON.stringify(data.extraSkillDirs));
      }
      window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT));
    } else {
      // First run: seed shared ~/.config/gitmerged/settings.json from current localStorage
      const content = JSON.stringify(buildSharedSettingsSnapshot(), null, 2) + "\n";
      await invoke<string>("save_ai_settings_file_cmd", { content });
    }
  } catch {
    // ignore if running outside Tauri or file is unreadable
  }
}

export function setActiveAiProfile(profileId: string): AiProfile | null {
  const profiles = loadAiProfiles();
  const target = profiles.find((p) => p.id === profileId);
  if (!target) return null;
  saveAiProfilesAndActive(profiles, target.id);
  return target;
}

export function loadAiConfig(): AiCommitConfig {
  return loadActiveAiProfile().config;
}

export const AI_CONFIG_CHANGED_EVENT = "gitmerged:ai-config-changed";

export function saveAiConfig(cfg: AiCommitConfig) {
  try {
    const profiles = loadAiProfiles();
    const activeId = loadActiveAiProfileId();
    const updated = profiles.map((p) => (p.id === activeId ? { ...p, config: cfg } : p));
    saveAiProfilesAndActive(updated, activeId);
  } catch {
    // ignore
  }
}

export function supportsSkills(cfg: AiCommitConfig): boolean {
  return isAiConfigured(cfg);
}

export function supportsTerminalSkills(cfg: AiCommitConfig): boolean {
  return cfg.provider === "cli";
}

export function getAiConfigSummary(cfg: AiCommitConfig): {
  label: string;
  detail: string;
  isCli: boolean;
  configured: boolean;
} {
  const configured = isAiConfigured(cfg);
  if (cfg.provider === "cli") {
    const cmd = cfg.cliCommand.trim();
    const bin = cmd.split(/\s+/)[0]?.toLowerCase() ?? "";
    const labelMap: Record<string, string> = {
      agy: "Antigravity CLI",
      claude: "Claude CLI",
      opencode: "OpenCode CLI",
      codex: "Codex CLI",
      ollama: "Ollama CLI",
    };
    const label = labelMap[bin] ?? (bin ? `${bin} CLI` : "CLI");
    return { label, detail: cmd || label, isCli: true, configured };
  }
  if (cfg.provider === "anthropic") {
    const model = cfg.model.trim() || "Claude API";
    return { label: model, detail: `Anthropic · ${model}`, isCli: false, configured };
  }
  const model = cfg.model.trim() || "OpenAI API";
  return {
    label: model,
    detail: cfg.baseUrl.trim() ? `${model} (${cfg.baseUrl.trim()})` : model,
    isCli: false,
    configured,
  };
}

export function isAiConfigured(cfg: AiCommitConfig): boolean {
  if (cfg.provider === "cli") {
    return cfg.cliCommand.trim().length > 0;
  }
  if (cfg.provider === "anthropic") {
    return cfg.apiKey.trim().length > 0 && cfg.model.trim().length > 0;
  }
  const base = cfg.baseUrl.trim();
  const isLocal = base.includes("localhost") || base.includes("127.0.0.1");
  return base.length > 0 && cfg.model.trim().length > 0 && (isLocal || cfg.apiKey.trim().length > 0);
}

export function loadCommitTemplates(): CommitTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return DEFAULT_COMMIT_TEMPLATES;
}

export function saveCommitTemplates(list: CommitTemplate[]) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

export function loadActiveTemplateId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_TEMPLATE_KEY) || null;
  } catch {
    return null;
  }
}

export function saveActiveTemplateId(id: string | null) {
  try {
    if (id) localStorage.setItem(ACTIVE_TEMPLATE_KEY, id);
    else localStorage.removeItem(ACTIVE_TEMPLATE_KEY);
    schedulePersistAiSettingsToDisk();
  } catch {
    // ignore
  }
}

interface AiSettingsModalProps {
  initialTab?: "ai" | "templates" | "skills";
  notice?: string | null;
  repoPath?: string;
  config: AiCommitConfig;
  templates: CommitTemplate[];
  activeTemplateId: string | null;
  onSaveConfig: (cfg: AiCommitConfig) => void;
  onSaveTemplates: (list: CommitTemplate[]) => void;
  onApplyTemplate: (tpl: CommitTemplate) => void;
  onRunSkill?: (skillPath: string) => void;
  onClose: () => void;
}

const OPENAI_PRESETS: Array<{ label: string; patch: Partial<AiCommitConfig> }> = [
  {
    label: "OpenAI",
    patch: { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  },
  {
    label: "DeepSeek",
    patch: { provider: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  },
  {
    label: "火山方舟 Ark",
    patch: {
      provider: "openai",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      model: "doubao-seed-1-6-250615",
    },
  },
  {
    label: "Ollama (本地)",
    patch: { provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder:7b", apiKey: "" },
  },
];

const ANTHROPIC_PRESETS: Array<{ label: string; patch: Partial<AiCommitConfig> }> = [
  {
    label: "Claude Haiku 4.5",
    patch: { provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-haiku-4-5" },
  },
  {
    label: "Claude Sonnet 4.5",
    patch: { provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" },
  },
];

export function AiSettingsModal({
  initialTab = "ai",
  notice = null,
  repoPath,
  config,
  templates,
  activeTemplateId,
  onSaveConfig,
  onSaveTemplates,
  onApplyTemplate,
  onRunSkill,
  onClose,
}: AiSettingsModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"ai" | "templates">(
    initialTab === "templates" ? "templates" : "ai"
  );
  const [skillsExpanded, setSkillsExpanded] = useState<boolean>(initialTab === "skills");
  const [showSkillAdvanced, setShowSkillAdvanced] = useState(false);
  const [profiles, setProfiles] = useState<AiProfile[]>(() => {
    const list = loadAiProfiles();
    const activeId = loadActiveAiProfileId();
    return list.map((p) => (p.id === activeId ? { ...p, config } : p));
  });
  const [editingProfileId, setEditingProfileId] = useState<string>(() => loadActiveAiProfileId());
  const editingProfile =
    profiles.find((p) => p.id === editingProfileId) ?? profiles[0];
  const draft = editingProfile.config;
  const enabledSkillPaths = editingProfile.enabledSkills;
  const setDraft = (
    updater: AiCommitConfig | ((prev: AiCommitConfig) => AiCommitConfig)
  ) => {
    setProfiles((prevList) =>
      prevList.map((p) => {
        if (p.id !== editingProfile.id) return p;
        const nextCfg =
          typeof updater === "function" ? updater(p.config) : updater;
        return { ...p, config: nextCfg };
      })
    );
  };
  const setEditingProfileName = (name: string) => {
    setProfiles((prevList) =>
      prevList.map((p) => (p.id === editingProfile.id ? { ...p, name } : p))
    );
  };
  const handleAddProfile = () => {
    setTestResult(null);
    const newId = `profile-${Date.now()}`;
    const nextCfg: AiCommitConfig = { ...DEFAULT_AI_CONFIG };
    const newProfile: AiProfile = {
      id: newId,
      name: `Profile ${profiles.length + 1}`,
      config: nextCfg,
      enabledSkills: [],
    };
    setProfiles((prev) => [...prev, newProfile]);
    setEditingProfileId(newId);
  };
  const handleDeleteProfile = (id: string) => {
    if (profiles.length <= 1) return;
    setTestResult(null);
    const remaining = profiles.filter((p) => p.id !== id);
    setProfiles(remaining);
    if (editingProfileId === id) {
      setEditingProfileId(remaining[0].id);
    }
  };
  const [newName, setNewName] = useState("");
  const [newContent, setNewContent] = useState("");
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [skillSearch, setSkillSearch] = useState("");
  const [skillSourceFilter, setSkillSourceFilter] = useState<string>("all");
  const [prTemplate, setPrTemplate] = useState<string>(loadPrTemplate);
  const [skillPromptTemplate, setSkillPromptTemplate] = useState<string>(loadSkillPromptTemplate);
  const [extraDirsText, setExtraDirsText] = useState<string>(() =>
    loadExtraSkillDirs().join("\n")
  );
  const canUseSkills = supportsSkills(draft);
  const draftSummary = getAiConfigSummary(draft);

  const cliBinOf = (cmd?: string) =>
    ((cmd ?? "").trim().split(/\s+/)[0]?.split(/[\\/]/).pop() ?? "").toLowerCase();
  const isPresetSelected = (patch: Partial<AiCommitConfig>) => {
    if (patch.provider !== draft.provider) return false;
    if (patch.provider === "anthropic") {
      return (patch.model ?? "").trim() === (draft.model ?? "").trim();
    }
    return (patch.baseUrl ?? "").trim() === (draft.baseUrl ?? "").trim();
  };
  const isCliSelected = (cli: { command: string }) => {
    const cur = (draft.cliCommand ?? "").trim();
    return cur === cli.command || (cliBinOf(cur) !== "" && cliBinOf(cur) === cliBinOf(cli.command));
  };

  const handleSwitchProvider = (nextProvider: AiProvider) => {
    setTestResult(null);
    setDraft((prev) => {
      if (nextProvider === "anthropic") {
        const isAnthropicUrl = prev.baseUrl.includes("anthropic");
        return {
          ...prev,
          provider: "anthropic",
          baseUrl: isAnthropicUrl ? prev.baseUrl : "https://api.anthropic.com",
          model: prev.model.startsWith("claude") ? prev.model : "claude-haiku-4-5",
        };
      }
      if (nextProvider === "openai") {
        const isAnthropicUrl = prev.baseUrl.includes("anthropic");
        return {
          ...prev,
          provider: "openai",
          baseUrl: isAnthropicUrl || !prev.baseUrl.trim() ? "https://api.openai.com/v1" : prev.baseUrl,
          model: prev.model.startsWith("claude") || !prev.model.trim() ? "gpt-4o-mini" : prev.model,
        };
      }
      // Switching to local CLI: if current cliCommand isn't installed, pick the first installed CLI
      const curBin = cliBinOf(prev.cliCommand);
      const curMatch = detectedClis.find((c) => cliBinOf(c.command) === curBin);
      const firstAvailable = detectedClis.find((c) => c.available);
      const nextCmd =
        curMatch && !curMatch.available && firstAvailable
          ? firstAvailable.command
          : prev.cliCommand || firstAvailable?.command || "claude -p";
      return {
        ...prev,
        provider: "cli",
        cliCommand: nextCmd,
      };
    });
  };

  const handlePrTemplateChange = (val: string) => {
    setPrTemplate(val);
    savePrTemplate(val);
  };

  const handleSkillPromptTemplateChange = (val: string) => {
    setSkillPromptTemplate(val);
    saveSkillPromptTemplate(val);
  };

  const handleResetSkillPromptTemplate = () => {
    setSkillPromptTemplate(DEFAULT_SKILL_PROMPT_TEMPLATE);
    saveSkillPromptTemplate(DEFAULT_SKILL_PROMPT_TEMPLATE);
  };

  const handlePickPrTemplateFile = async () => {
    try {
      const picked = await open({
        directory: false,
        multiple: false,
        filters: [{ name: "Markdown / Text", extensions: ["md", "txt"] }],
      });
      if (typeof picked === "string" && picked.length > 0) {
        handlePrTemplateChange(picked);
      }
    } catch {
      // ignore dialog errors
    }
  };

  const toggleEnabledSkill = (path: string) => {
    setProfiles((prevList) =>
      prevList.map((p) => {
        if (p.id !== editingProfile.id) return p;
        const nextSkills = p.enabledSkills.includes(path)
          ? p.enabledSkills.filter((x) => x !== path)
          : [...p.enabledSkills, path];
        return { ...p, enabledSkills: nextSkills };
      })
    );
  };
  const [detectedClis, setDetectedClis] = useState<
    Array<{ id: string; label: string; command: string; available: boolean }>
  >([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const handleTestConnection = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await invoke<string>("test_ai_connection_cmd", { config: draft });
      setTestResult({ ok: true, text: `${t("ai.testOk")} ${res}` });
    } catch (e) {
      setTestResult({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };

  useEffect(() => {
    invoke<Array<{ id: string; label: string; command: string; available: boolean }>>(
      "detect_ai_clis_cmd"
    )
      .then((list) => setDetectedClis(list))
      .catch(() => setDetectedClis([]));
  }, []);

  const scanSkills = (dirs?: string[]) => {
    setLoadingSkills(true);
    const extraDirs =
      dirs ??
      extraDirsText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
    invoke<SkillEntry[]>("discover_skills_cmd", {
      repoPath: repoPath ?? null,
      extraDirs,
    })
      .then((list) => setSkills(list))
      .catch(() => setSkills([]))
      .finally(() => setLoadingSkills(false));
  };

  useEffect(() => {
    scanSkills();
  }, [repoPath]);

  useEffect(() => {
    if (skillsExpanded) {
      scanSkills();
    }
  }, [skillsExpanded]);

  const handleSaveExtraDirs = () => {
    const dirs = extraDirsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    saveExtraSkillDirs(dirs);
    scanSkills(dirs);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const clampCliTimeout = (val?: number) => {
    if (typeof val !== "number" || !Number.isFinite(val)) return 600;
    return Math.min(1800, Math.max(10, Math.round(val)));
  };

  const handleSave = () => {
    const normalizedProfiles = profiles.map((p) => {
      const cfg: AiCommitConfig = {
        ...p.config,
        cliTimeoutSecs: clampCliTimeout(p.config.cliTimeoutSecs),
      };
      const name = p.name.trim() || getAiConfigSummary(cfg).label;
      return { ...p, name, config: cfg };
    });
    const active =
      normalizedProfiles.find((p) => p.id === editingProfile.id) ?? normalizedProfiles[0];
    saveAiProfilesAndActive(normalizedProfiles, active.id);
    onSaveConfig(active.config);
    onClose();
  };

  const handleAddTemplate = () => {
    const name = newName.trim();
    const content = newContent.trim();
    if (!name || !content) return;
    const next: CommitTemplate[] = [
      ...templates,
      { id: `tpl-${Date.now()}`, name, content },
    ];
    onSaveTemplates(next);
    setNewName("");
    setNewContent("");
  };

  const handleDeleteTemplate = (id: string) => {
    onSaveTemplates(templates.filter((tpl) => tpl.id !== id));
  };

  const handleResetTemplates = () => {
    onSaveTemplates(DEFAULT_COMMIT_TEMPLATES);
  };

  const showSkillsSidePanel = tab === "ai" && skillsExpanded;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal-card modal-ai ${showSkillsSidePanel ? "modal-ai-split" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Sparkles size={14} className="icon-accent" />
            <span>{t("ai.modalTitle")}</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="ai-modal-tabs">
          <button
            className={`commit-subtab ${tab === "ai" ? "active" : ""}`}
            onClick={() => setTab("ai")}
          >
            <Sparkles size={12} /> {t("ai.tabAi")}
          </button>
          <button
            className={`commit-subtab ${tab === "templates" ? "active" : ""}`}
            onClick={() => setTab("templates")}
          >
            <FileText size={12} /> {t("ai.tabTemplates")} ({templates.length})
          </button>
        </div>

        {tab === "ai" ? (
          <>
            <div className="ai-split-body">
              <div className="modal-body ai-settings-body">
              {notice && (
                <div className="ai-setup-guide-banner">
                  <Sparkles size={13} />
                  <span>{notice}</span>
                </div>
              )}
              <div className="ai-profiles-bar">
                <div className="tpl-card-head">
                  <span className="modal-label">{t("ai.profilesLabel")}</span>
                  <div className="inline-btns">
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={handleAddProfile}
                    >
                      <Plus size={10} /> {t("ai.profileNew")}
                    </button>
                    {profiles.length > 1 && (
                      <button
                        type="button"
                        className="btn-tiny btn-tiny-danger"
                        onClick={() => handleDeleteProfile(editingProfile.id)}
                      >
                        <Trash2 size={10} /> {t("ai.profileDelete")}
                      </button>
                    )}
                  </div>
                </div>
                <div className="ai-preset-chips">
                  {profiles.map((p) => {
                    const isCur = p.id === editingProfile.id;
                    const displayName = p.name.trim() || getAiConfigSummary(p.config).label;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`btn-tiny ${isCur ? "ai-chip-selected" : ""}`}
                        onClick={() => {
                          setTestResult(null);
                          setEditingProfileId(p.id);
                        }}
                      >
                        {isCur && <Check size={10} />}
                        <span>{displayName}</span>
                        {p.enabledSkills.length > 0 && (
                          <span className="tree-count">{p.enabledSkills.length}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="modal-field">
                <span className="modal-label">{t("ai.profileName")}</span>
                <input
                  className="modal-input"
                  value={editingProfile.name}
                  onChange={(e) => setEditingProfileName(e.target.value)}
                  placeholder={t("ai.profileNamePlaceholder")}
                />
              </label>

              <div className="modal-field">
                <span className="modal-label">{t("ai.providerLabel")}</span>
                <div className="ai-provider-segmented" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draft.provider === "openai"}
                    className={`ai-provider-seg-btn ${draft.provider === "openai" ? "is-active" : ""}`}
                    onClick={() => handleSwitchProvider("openai")}
                  >
                    <Sparkles size={12} />
                    <span>{t("ai.providerTabOpenai")}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draft.provider === "anthropic"}
                    className={`ai-provider-seg-btn ${draft.provider === "anthropic" ? "is-active" : ""}`}
                    onClick={() => handleSwitchProvider("anthropic")}
                  >
                    <Sparkles size={12} />
                    <span>{t("ai.providerTabAnthropic")}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draft.provider === "cli"}
                    className={`ai-provider-seg-btn ${draft.provider === "cli" ? "is-active" : ""}`}
                    onClick={() => handleSwitchProvider("cli")}
                  >
                    <Terminal size={12} />
                    <span>{t("ai.providerTabCli")}</span>
                  </button>
                </div>
              </div>

              {draft.provider === "cli" ? (
                <>
                  {detectedClis.length > 0 && (
                    <div className="ai-preset-row">
                      <span className="modal-label">{t("ai.detectedClis")}</span>
                      <div className="ai-preset-chips">
                        {detectedClis.map((cli) => {
                          const selected = isCliSelected(cli);
                          return (
                            <button
                              key={cli.id}
                              type="button"
                              className={`btn-tiny ${selected ? "ai-chip-selected" : ""} ${
                                !cli.available ? "ai-chip-unavailable" : ""
                              }`}
                              style={{
                                borderColor: selected
                                  ? undefined
                                  : cli.available
                                    ? "rgba(89, 204, 116, 0.45)"
                                    : undefined,
                              }}
                              onClick={() => {
                                setTestResult(null);
                                setDraft((prev) => ({ ...prev, cliCommand: cli.command }));
                              }}
                              title={
                                cli.available
                                  ? `${cli.label} (installed)`
                                  : `${cli.label} (not found in PATH)`
                              }
                            >
                              <span
                                className={`cli-status-dot ${cli.available ? "is-on" : "is-off"}`}
                              >
                                {cli.available ? "●" : "○"}
                              </span>
                              <span>{cli.label}</span>
                              {selected && <Check size={10} />}
                            </button>
                          );
                        })}
                      </div>
                      {(() => {
                        const matched = detectedClis.find((c) => isCliSelected(c));
                        if (matched && !matched.available) {
                          return (
                            <div className="skill-error-box">
                              {t("ai.cliNotInstalled", { bin: cliBinOf(matched.command) })}
                            </div>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  )}
                  <label className="modal-field">
                    <span className="modal-label">{t("ai.cliCommand")}</span>
                    <input
                      className="modal-input"
                      value={draft.cliCommand}
                      onChange={(e) => {
                        setTestResult(null);
                        setDraft((prev) => ({ ...prev, cliCommand: e.target.value }));
                      }}
                      placeholder="claude -p / opencode run / codex exec -"
                    />
                  </label>
                  <label className="modal-field">
                    <span className="modal-label">{t("ai.cliTimeout")}</span>
                    <input
                      className="modal-input"
                      type="number"
                      min={10}
                      max={1800}
                      value={draft.cliTimeoutSecs ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        setDraft((prev) => ({
                          ...prev,
                          cliTimeoutSecs: raw === "" ? undefined : Number(raw),
                        }));
                      }}
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          cliTimeoutSecs: clampCliTimeout(prev.cliTimeoutSecs),
                        }))
                      }
                      placeholder="600"
                    />
                    <span className="modal-hint">{t("ai.cliTimeoutHint")}</span>
                  </label>
                </>
              ) : (
                <>
                  <div className="ai-preset-row">
                    <span className="modal-label">{t("ai.quickPresets")}</span>
                    <div className="ai-preset-chips">
                      {(draft.provider === "anthropic" ? ANTHROPIC_PRESETS : OPENAI_PRESETS).map(
                        (p) => {
                          const selected = isPresetSelected(p.patch);
                          return (
                            <button
                              key={p.label}
                              type="button"
                              className={`btn-tiny ${selected ? "ai-chip-selected" : ""}`}
                              onClick={() => {
                                setTestResult(null);
                                setDraft((prev) => ({ ...prev, ...p.patch }));
                              }}
                            >
                              {selected && <Check size={10} />}
                              {p.label}
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>
                  <label className="modal-field">
                    <span className="modal-label">{t("ai.baseUrl")}</span>
                    <input
                      className="modal-input"
                      value={draft.baseUrl}
                      onChange={(e) => {
                        setTestResult(null);
                        setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                      }}
                      placeholder={
                        draft.provider === "anthropic"
                          ? "https://api.anthropic.com"
                          : "https://api.openai.com/v1"
                      }
                    />
                  </label>
                  <label className="modal-field">
                    <span className="modal-label">{t("ai.apiKey")}</span>
                    <input
                      className="modal-input"
                      type="password"
                      value={draft.apiKey}
                      onChange={(e) => {
                        setTestResult(null);
                        setDraft((prev) => ({ ...prev, apiKey: e.target.value }));
                      }}
                      placeholder="sk-..."
                    />
                  </label>
                  <label className="modal-field">
                    <span className="modal-label">{t("ai.model")}</span>
                    <input
                      className="modal-input"
                      value={draft.model}
                      onChange={(e) => {
                        setTestResult(null);
                        setDraft((prev) => ({ ...prev, model: e.target.value }));
                      }}
                      placeholder={
                        draft.provider === "anthropic" ? "claude-haiku-4-5" : "gpt-4o-mini"
                      }
                    />
                  </label>
                </>
              )}

              <label className="modal-field">
                <span className="modal-label">{t("ai.language")}</span>
                <select
                  className="modal-input"
                  value={draft.language}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      language: e.target.value === "en" ? "en" : "zh",
                    }))
                  }
                >
                  <option value="zh">{t("ai.langZh")}</option>
                  <option value="en">{t("ai.langEn")}</option>
                </select>
              </label>

              <label className="modal-field">
                <span className="modal-label">{t("ai.customPrompt")}</span>
                <textarea
                  className="modal-input ai-textarea"
                  rows={2}
                  value={draft.customPrompt}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, customPrompt: e.target.value }))
                  }
                  placeholder={t("ai.customPromptPlaceholder")}
                />
              </label>

              <div className="ai-bound-skills-box">
                <div className="tpl-card-head">
                  <span className="modal-label">
                    <Zap size={11} style={{ verticalAlign: "-1px", marginRight: "4px" }} />
                    {t("skills.boundForConfig", { name: draftSummary.label })}
                  </span>
                  <button
                    type="button"
                    className={`btn-tiny ${skillsExpanded ? "btn-tpl-active" : ""}`}
                    onClick={() => setSkillsExpanded((v) => !v)}
                  >
                    {skillsExpanded ? t("ai.progressCollapse") : t("skills.manageBound")} (
                    {enabledSkillPaths.length})
                  </button>
                </div>
                {enabledSkillPaths.length === 0 ? (
                  <div className="skill-vars-hint">{t("skills.noneBound")}</div>
                ) : (
                  <div className="ai-bound-skill-chips">
                    {enabledSkillPaths.map((p) => {
                      const entry = skills.find((s) => s.path === p);
                      const fallbackName =
                        p.split(/[\\/]/).slice(-2, -1)[0] || p.split(/[\\/]/).pop() || p;
                      return (
                        <span key={p} className="ai-bound-skill-chip" title={p}>
                          <span>{entry?.name ?? fallbackName}</span>
                          {entry?.source && (
                            <span className="ai-bound-skill-src">{entry.source}</span>
                          )}
                          <button
                            type="button"
                            className="ai-bound-skill-remove"
                            onClick={() => toggleEnabledSkill(p)}
                          >
                            <X size={10} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
              </div>

              {showSkillsSidePanel && (
                <div className="ai-skills-side-panel">
                  <div className="ai-skills-side-header">
                    <div className="modal-title">
                      <Zap size={13} style={{ color: "#f5b95b" }} />
                      <span>
                        {t("skills.boundForConfig", { name: draftSummary.label })}
                      </span>
                      <span className="skills-count-badge">{enabledSkillPaths.length}</span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setSkillsExpanded(false)}
                      title={t("ai.progressCollapse")}
                    >
                      <X size={13} />
                    </button>
                  </div>

                  {skills.length > 0 && (() => {
                    const sourceCounts = new Map<string, number>();
                    for (const s of skills) {
                      sourceCounts.set(s.source, (sourceCounts.get(s.source) ?? 0) + 1);
                    }
                    const sources = Array.from(sourceCounts.entries());
                    return (
                      <div className="skill-source-tabs">
                        <button
                          type="button"
                          className={`btn-tiny ${skillSourceFilter === "all" ? "ai-chip-selected" : ""}`}
                          onClick={() => setSkillSourceFilter("all")}
                        >
                          {t("skills.allTools")} ({skills.length})
                        </button>
                        {sources.map(([src, cnt]) => (
                          <button
                            key={src}
                            type="button"
                            className={`btn-tiny ${skillSourceFilter === src ? "ai-chip-selected" : ""}`}
                            onClick={() => setSkillSourceFilter(src)}
                          >
                            {src} ({cnt})
                          </button>
                        ))}
                      </div>
                    );
                  })()}

                  {skills.length > 0 && (
                    <div className="skill-search-box">
                      <Search size={12} className="skill-search-icon" />
                      <input
                        type="text"
                        className="skill-search-input"
                        value={skillSearch}
                        onChange={(e) => setSkillSearch(e.target.value)}
                        placeholder={t("skills.searchPlaceholder")}
                      />
                      {skillSearch && (
                        <button
                          type="button"
                          className="icon-btn skill-search-clear"
                          onClick={() => setSkillSearch("")}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  )}

                  <div className="tpl-list ai-side-skills-list">
                    {loadingSkills ? (
                      <div className="empty-hint">
                        <RefreshCw size={12} className="spin" />
                      </div>
                    ) : skills.length === 0 ? (
                      <div className="empty-hint">{t("skills.empty")}</div>
                    ) : (() => {
                      const q = skillSearch.trim().toLowerCase();
                      const filtered = skills
                        .filter((s) => {
                          if (skillSourceFilter !== "all" && s.source !== skillSourceFilter) {
                            return false;
                          }
                          if (!q) return true;
                          return (
                            s.name.toLowerCase().includes(q) ||
                            s.description.toLowerCase().includes(q) ||
                            s.source.toLowerCase().includes(q) ||
                            s.path.toLowerCase().includes(q)
                          );
                        })
                        .sort((a, b) => {
                          const ae = enabledSkillPaths.includes(a.path) ? 0 : 1;
                          const be = enabledSkillPaths.includes(b.path) ? 0 : 1;
                          return ae - be;
                        });
                      if (filtered.length === 0) {
                        return <div className="empty-hint">{t("skills.noMatch")}</div>;
                      }
                      return filtered.map((s) => {
                        const isEnabled = enabledSkillPaths.includes(s.path);
                        return (
                          <div
                            key={s.path}
                            className={`tpl-card ${isEnabled ? "is-active" : ""}`}
                          >
                            <div className="tpl-card-head">
                              <label className="modal-checkbox">
                                <input
                                  type="checkbox"
                                  checked={isEnabled}
                                  onChange={() => toggleEnabledSkill(s.path)}
                                />
                                <span className="tpl-card-name">{s.name}</span>
                                <span className="tree-count">{s.source}</span>
                              </label>
                              <div className="inline-btns">
                                <button
                                  type="button"
                                  className={`btn-tiny ${isEnabled ? "btn-tpl-active" : ""}`}
                                  onClick={() => toggleEnabledSkill(s.path)}
                                >
                                  <Check size={10} />{" "}
                                  {isEnabled ? t("skills.enabled") : t("skills.enable")}
                                </button>
                                {onRunSkill && canUseSkills && (
                                  <button
                                    type="button"
                                    className="btn-tiny"
                                    onClick={() => {
                                      onClose();
                                      onRunSkill(s.path);
                                    }}
                                  >
                                    <Play size={10} /> {t("skills.runNow")}
                                  </button>
                                )}
                              </div>
                            </div>
                            {s.description && (
                              <div className="skill-item-desc">{s.description}</div>
                            )}
                          </div>
                        );
                      });
                    })()}
                  </div>

                  <div className="ai-skills-side-footer">
                    <div className="tpl-card-head">
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => setShowSkillAdvanced((v) => !v)}
                      >
                        {showSkillAdvanced ? t("ai.progressCollapse") : t("skills.extraDirs")} /{" "}
                        {t("skills.promptTemplateTitle")}
                      </button>
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => scanSkills()}
                      >
                        <RefreshCw size={10} /> {t("skills.rescan")}
                      </button>
                    </div>

                    {showSkillAdvanced && (
                      <div className="ai-skills-side-advanced">
                        <div className="tpl-add-box">
                          <span className="modal-label">{t("skills.extraDirs")}</span>
                          <textarea
                            className="modal-input ai-textarea"
                            rows={2}
                            value={extraDirsText}
                            onChange={(e) => setExtraDirsText(e.target.value)}
                            placeholder="/path/to/custom/skills"
                          />
                          <div className="tpl-add-actions">
                            <span />
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={handleSaveExtraDirs}
                            >
                              <RefreshCw size={11} /> {t("skills.rescan")}
                            </button>
                          </div>
                        </div>

                        <div className="tpl-add-box">
                          <div className="tpl-card-head">
                            <span className="modal-label">{t("skills.promptTemplateTitle")}</span>
                            <button
                              type="button"
                              className="btn-tiny"
                              disabled={skillPromptTemplate === DEFAULT_SKILL_PROMPT_TEMPLATE}
                              onClick={handleResetSkillPromptTemplate}
                            >
                              <RotateCcw size={10} /> {t("skills.promptTemplateReset")}
                            </button>
                          </div>
                          <div className="skill-vars-hint">{t("skills.promptTemplateVars")}</div>
                          <textarea
                            className="modal-input ai-textarea"
                            rows={4}
                            value={skillPromptTemplate}
                            onChange={(e) => handleSkillPromptTemplateChange(e.target.value)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
            {testResult && (
              <div className="ai-test-result-bar">
                <div className={testResult.ok ? "skill-ok-box" : "skill-error-box"}>
                  {testResult.text}
                </div>
              </div>
            )}
            <div className="modal-footer">
              <div className="inline-btns" style={{ marginRight: "auto" }}>
                <button
                  className="btn btn-sm"
                  disabled={testing}
                  onClick={() => void handleTestConnection()}
                >
                  {testing ? <RefreshCw size={12} className="spin" /> : <Play size={12} />}{" "}
                  {testing
                    ? t("ai.testing")
                    : draft.provider === "cli"
                      ? t("ai.testCliBtn")
                      : t("ai.testBtn")}
                </button>
                {testing && draft.provider === "cli" && (
                  <button
                    className="btn btn-sm btn-tiny-danger"
                    onClick={() => void invoke<number>("cancel_ai_cli_cmd")}
                    title={t("ai.stopHint")}
                  >
                    <Square size={10} fill="currentColor" /> {t("ai.stopBtn")}
                  </button>
                )}
              </div>
              <button className="btn btn-sm" onClick={onClose}>
                {t("branch.cancel")}
              </button>
              <button className="btn btn-sm btn-primary" onClick={handleSave}>
                <Check size={12} /> {t("ai.save")}
              </button>
            </div>
          </>
        ) : (
          <div className="modal-body ai-settings-body">
            <div className="tpl-list">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className={`tpl-card ${activeTemplateId === tpl.id ? "is-active" : ""}`}
                >
                  <div className="tpl-card-head">
                    <span className="tpl-card-name">{tpl.name}</span>
                    <div className="inline-btns">
                      <button
                        className="btn-tiny"
                        onClick={() => {
                          onApplyTemplate(tpl);
                          onClose();
                        }}
                      >
                        {t("tpl.apply")}
                      </button>
                      <button
                        className="btn-tiny btn-tiny-danger"
                        onClick={() => handleDeleteTemplate(tpl.id)}
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  </div>
                  <pre className="tpl-card-preview">{tpl.content}</pre>
                </div>
              ))}
            </div>

            <div className="tpl-add-box">
              <input
                className="modal-input"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t("tpl.newNamePlaceholder")}
              />
              <textarea
                className="modal-input ai-textarea"
                rows={3}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder={t("tpl.newContentPlaceholder")}
              />
              <div className="tpl-add-actions">
                <button className="btn btn-sm" onClick={handleResetTemplates}>
                  <RotateCcw size={11} /> {t("tpl.resetDefaults")}
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!newName.trim() || !newContent.trim()}
                  onClick={handleAddTemplate}
                >
                  <Plus size={12} /> {t("tpl.add")}
                </button>
              </div>
            </div>

            <div className="tpl-add-box">
              <div className="tpl-card-head">
                <span className="modal-label">{t("tpl.prTitle")}</span>
                <div className="inline-btns">
                  <button className="btn-tiny" onClick={() => void handlePickPrTemplateFile()}>
                    <FolderOpen size={10} /> {t("tpl.pickFile")}
                  </button>
                  {prTemplate && (
                    <button className="btn-tiny" onClick={() => handlePrTemplateChange("")}>
                      {t("tpl.clearPr")}
                    </button>
                  )}
                </div>
              </div>
              <textarea
                className="modal-input ai-textarea"
                rows={4}
                value={prTemplate}
                onChange={(e) => handlePrTemplateChange(e.target.value)}
                placeholder={t("tpl.prPlaceholder")}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
