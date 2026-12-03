import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Play, RefreshCw, RotateCcw, Save, Sparkles, Terminal, X, Zap } from "lucide-react";
import type { AiCommitConfig, SkillEntry } from "../types";
import {
  AI_CONFIG_CHANGED_EVENT,
  DEFAULT_SKILL_PROMPT_TEMPLATE,
  getAiConfigSummary,
  isAiConfigured,
  loadAiConfig,
  loadDefaultSkillPath,
  loadExtraSkillDirs,
  loadSkillPromptTemplate,
  saveSkillPromptTemplate,
  supportsSkills,
} from "./AiSettingsModal";
import { useI18n } from "../i18n";
import { AiProgressPanel } from "./AiProgressPanel";
import { type AiProgressState, useAiProgress } from "../hooks/useAiProgress";

interface SkillRunnerModalProps {
  repoPath: string;
  selectedFiles?: string[];
  initialSkillPath?: string | null;
  onApplyCommitMessage?: (msg: string) => void;
  onOpenAiSettings?: () => void;
  onClose: () => void;
}

export function SkillRunnerModal({
  repoPath,
  selectedFiles = [],
  initialSkillPath = null,
  onApplyCommitMessage,
  onOpenAiSettings,
  onClose,
}: SkillRunnerModalProps) {
  const { t } = useI18n();
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>(
    initialSkillPath ?? loadDefaultSkillPath() ?? ""
  );
  const [instruction, setInstruction] = useState("");
  const [promptTemplate, setPromptTemplate] = useState<string>(loadSkillPromptTemplate);
  const [showTemplateEditor, setShowTemplateEditor] = useState(false);
  const [templateSaved, setTemplateSaved] = useState(false);
  const [running, setRunning] = useState(false);
  const [launchingTerminal, setLaunchingTerminal] = useState(false);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const [output, setOutput] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiCommitConfig>(loadAiConfig);
  const aiProgress = useAiProgress();
  const canUseSkills = supportsSkills(aiConfig);
  const aiSummary = getAiConfigSummary(aiConfig);

  useEffect(() => {
    const sync = () => setAiConfig(loadAiConfig());
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_CONFIG_CHANGED_EVENT, sync);
  }, []);

  useEffect(() => {
    let cancelled = false;
    invoke<SkillEntry[]>("discover_skills_cmd", {
      repoPath,
      extraDirs: loadExtraSkillDirs(),
    })
      .then((list) => {
        if (cancelled) return;
        setSkills(list);
        const preferred = initialSkillPath ?? loadDefaultSkillPath();
        if (preferred && list.some((s) => s.path === preferred)) {
          setSelectedPath(preferred);
        } else if (list.length > 0 && !list.some((s) => s.path === selectedPath)) {
          const rdm = list.find((s) => s.name.toLowerCase().includes("rdm"));
          setSelectedPath((rdm ?? list[0]).path);
        }
      })
      .catch(() => {
        if (!cancelled) setSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const activeSkill = skills.find((s) => s.path === selectedPath) ?? null;

  const handleRun = async () => {
    if (!selectedPath || !instruction.trim() || running) return;
    const cfg: AiCommitConfig = loadAiConfig();
    if (!supportsSkills(cfg)) {
      setError(t("skills.injectHint"));
      return;
    }
    if (!isAiConfigured(cfg)) {
      setError(t("ai.notConfigured"));
      onOpenAiSettings?.();
      return;
    }
    setError(null);
    setTerminalNotice(null);
    setOutput("");
    setRunning(true);
    const progressChannel = aiProgress.start();
    try {
      const res = await invoke<string>("run_skill_cmd", {
        repoPath,
        skillPath: selectedPath,
        instruction: instruction.trim(),
        selectedFiles,
        promptTemplate,
        config: cfg,
        progress: progressChannel,
      });
      setOutput(res);
    } catch (e) {
      setError(String(e));
    } finally {
      aiProgress.stop();
      setRunning(false);
    }
  };

  const handleRunInTerminal = async () => {
    if (!selectedPath || launchingTerminal) return;
    const cfg: AiCommitConfig = loadAiConfig();
    if (!supportsSkills(cfg)) {
      setError(t("skills.injectHint"));
      return;
    }
    if (!isAiConfigured(cfg)) {
      setError(t("ai.notConfigured"));
      onOpenAiSettings?.();
      return;
    }
    setError(null);
    setTerminalNotice(null);
    setLaunchingTerminal(true);
    try {
      await invoke<string>("run_skill_in_terminal_cmd", {
        repoPath,
        skillPath: selectedPath,
        instruction: instruction.trim(),
        selectedFiles,
        promptTemplate,
        config: cfg,
      });
      setTerminalNotice(t("skills.terminalLaunched", { cli: getAiConfigSummary(cfg).label }));
    } catch (e) {
      setError(String(e));
    } finally {
      setLaunchingTerminal(false);
    }
  };

  const handleCopy = async () => {
    if (!output) return;
    await navigator.clipboard.writeText(output);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Zap size={14} className="icon-accent" />
            <span>{t("skills.title")}</span>
            {canUseSkills && (
              <span className="ai-engine-badge is-cli" title={aiSummary.detail}>
                <Terminal size={10} />
                <span className="ai-engine-badge-label">{aiSummary.label}</span>
              </span>
            )}
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body ai-settings-body">
          {!canUseSkills ? (
            <div className="skill-disabled-box">
              <div className="skill-inject-hint">{t("skills.injectHint")}</div>
              {onOpenAiSettings && (
                <button className="btn btn-sm btn-primary" onClick={onOpenAiSettings}>
                  <Sparkles size={12} /> {t("skills.switchToCli")}
                </button>
              )}
            </div>
          ) : skills.length === 0 ? (
            <div className="empty-hint">{t("skills.empty")}</div>
          ) : (
            <>
              <label className="modal-field">
                <span className="modal-label">{t("skills.selectSkill")}</span>
                <select
                  className="modal-input"
                  value={selectedPath}
                  onChange={(e) => setSelectedPath(e.target.value)}
                >
                  {skills.map((s) => (
                    <option key={s.path} value={s.path}>
                      {s.name} ({s.source})
                    </option>
                  ))}
                </select>
              </label>

              {activeSkill?.description && (
                <div className="skill-desc-box">{activeSkill.description}</div>
              )}

              <label className="modal-field">
                <span className="modal-label">{t("skills.instruction")}</span>
                <textarea
                  className="modal-input ai-textarea"
                  rows={3}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder={t("skills.instructionPlaceholder")}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleRun();
                    }
                  }}
                />
              </label>

              <div className="skill-template-collapsible">
                <button
                  type="button"
                  className="skill-template-toggle"
                  onClick={() => setShowTemplateEditor((v) => !v)}
                >
                  {showTemplateEditor ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>{t("skills.promptTemplateTitle")}</span>
                  {promptTemplate !== DEFAULT_SKILL_PROMPT_TEMPLATE && (
                    <span className="tree-count">{t("skills.promptTemplateCustomBadge")}</span>
                  )}
                </button>
                {showTemplateEditor && (
                  <div className="skill-template-editor">
                    <div className="skill-vars-hint">{t("skills.promptTemplateVars")}</div>
                    <textarea
                      className="modal-input ai-textarea"
                      rows={7}
                      value={promptTemplate}
                      onChange={(e) => setPromptTemplate(e.target.value)}
                    />
                    <div className="inline-btns" style={{ justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="btn-tiny"
                        disabled={promptTemplate === DEFAULT_SKILL_PROMPT_TEMPLATE}
                        onClick={() => setPromptTemplate(DEFAULT_SKILL_PROMPT_TEMPLATE)}
                      >
                        <RotateCcw size={10} /> {t("skills.promptTemplateReset")}
                      </button>
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => {
                          saveSkillPromptTemplate(promptTemplate);
                          setTemplateSaved(true);
                          window.setTimeout(() => setTemplateSaved(false), 1600);
                        }}
                      >
                        {templateSaved ? <Check size={10} /> : <Save size={10} />}{" "}
                        {templateSaved
                          ? t("skills.promptTemplateSaved")
                          : t("skills.promptTemplateSaveDefault")}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="skill-run-actions">
                <button
                  className="btn btn-sm"
                  disabled={launchingTerminal || !selectedPath}
                  onClick={() => void handleRunInTerminal()}
                  title={t("skills.runInTerminalHint")}
                >
                  {launchingTerminal ? <RefreshCw size={12} className="spin" /> : <Terminal size={12} />}
                  <span>{t("skills.runInTerminal")}</span>
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={running || !selectedPath || !instruction.trim()}
                  onClick={() => void handleRun()}
                >
                  {running ? <RefreshCw size={12} className="spin" /> : <Play size={12} />}
                  <span>{running ? t("skills.running") : t("skills.run")}</span>
                </button>
              </div>
              <AiProgressPanel
                progress={aiProgress.progress}
                label={t("skills.running")}
                className="ai-progress-block"
              />

              {terminalNotice && <div className="skill-ok-box">{terminalNotice}</div>}

              {error && <div className="skill-error-box">{error}</div>}

              {output && (
                <div className="ai-output-box">
                  <div className="ai-output-toolbar">
                    <span className="modal-label">
                      <Sparkles size={11} /> Output
                    </span>
                    <div className="inline-btns">
                      {onApplyCommitMessage && (
                        <button
                          className="btn-tiny"
                          onClick={() => {
                            onApplyCommitMessage(output);
                            onClose();
                          }}
                        >
                          {t("skills.applyToCommit")}
                        </button>
                      )}
                      <button className="btn-tiny" onClick={() => void handleCopy()}>
                        {copied ? <Check size={10} /> : <Copy size={10} />}{" "}
                        {copied ? t("ai.copied") : t("ai.copyMarkdown")}
                      </button>
                    </div>
                  </div>
                  <pre className="ai-output-pre">{output}</pre>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface AiOutputModalProps {
  title: string;
  content: string;
  loading?: boolean;
  progress?: AiProgressState | null;
  loadingLabel?: string;
  onCreatePr?: (prTitle: string, prBody: string) => void;
  onClose: () => void;
}

function splitPrTitleAndBody(markdown: string): { prTitle: string; prBody: string } {
  const lines = markdown.trim().split("\n");
  if (lines.length === 0) return { prTitle: "", prBody: "" };
  const first = lines[0].trim();
  if (first.startsWith("#")) {
    const prTitle = first.replace(/^#+\s*/, "").replace(/^PR\s*标题[:：]?\s*/i, "").trim();
    const prBody = lines.slice(1).join("\n").trim();
    return { prTitle, prBody };
  }
  return { prTitle: first.slice(0, 100), prBody: markdown.trim() };
}

export function AiOutputModal({
  title,
  content,
  loading = false,
  progress = null,
  loadingLabel,
  onCreatePr,
  onClose,
}: AiOutputModalProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleCopy = async () => {
    if (!content) return;
    await navigator.clipboard.writeText(content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Sparkles size={14} className="icon-accent" />
            <span>{title}</span>
          </div>
          <div className="inline-btns">
            {content && !loading && onCreatePr && (
              <button
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const { prTitle, prBody } = splitPrTitleAndBody(content);
                  onCreatePr(prTitle, prBody);
                }}
              >
                <ExternalLink size={12} /> {t("ai.openCreatePr")}
              </button>
            )}
            {content && !loading && (
              <button className="btn btn-sm" onClick={() => void handleCopy()}>
                {copied ? <Check size={12} /> : <Copy size={12} />}{" "}
                {copied ? t("ai.copied") : t("ai.copyMarkdown")}
              </button>
            )}
            <button className="icon-btn" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="modal-body ai-output-modal-body">
          {loading ? (
            progress ? (
              <div className="ai-progress-modal-wrap">
                <AiProgressPanel progress={progress} label={loadingLabel} />
              </div>
            ) : (
              <div className="empty-state">
                <RefreshCw size={16} className="spin" />
              </div>
            )
          ) : (
            <pre className="ai-output-pre full">{content}</pre>
          )}
        </div>
      </div>
    </div>
  );
}
