import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Minimize2, Play, RefreshCw, RotateCcw, Save, Search, Sparkles, Terminal, X, Zap } from "lucide-react";
import type { AiCommitConfig, SkillEntry, SkillPrSubmitResult } from "../types";
import {
  AI_CONFIG_CHANGED_EVENT,
  DEFAULT_SKILL_PROMPT_TEMPLATE,
  getAiConfigSummary,
  isAiConfigured,
  loadAiConfig,
  loadEnabledSkillPaths,
  loadExtraSkillDirs,
  loadSkillPromptTemplate,
  saveSkillPromptTemplate,
  supportsSkills,
  supportsTerminalSkills,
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
  const [skillSearch, setSkillSearch] = useState("");
  const [selectedPath, setSelectedPath] = useState<string>(
    initialSkillPath ?? loadEnabledSkillPaths()[0] ?? ""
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
  const canRunInTerminal = supportsTerminalSkills(aiConfig);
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
        const preferred = initialSkillPath ?? loadEnabledSkillPaths()[0] ?? null;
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

  const handleClose = () => {
    if (running) {
      void invoke<number>("cancel_ai_cli_cmd").catch(() => {});
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, running]);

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
    if (!supportsTerminalSkills(cfg)) {
      setError(t("skills.cliOnlyTooltip"));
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
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) {
          onClose();
        }
      }}
    >
      <div className="modal-card modal-lg" onMouseDown={(e) => e.stopPropagation()}>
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
              <div className="modal-field">
                <span className="modal-label">{t("skills.selectSkill")}</span>
                <div className="skill-search-box">
                  <Search size={12} className="skill-search-icon" />
                  <input
                    type="text"
                    className="skill-search-input"
                    value={skillSearch}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSkillSearch(next);
                      const q = next.trim().toLowerCase();
                      if (q) {
                        const matched = skills.filter(
                          (s) =>
                            s.name.toLowerCase().includes(q) ||
                            s.description.toLowerCase().includes(q) ||
                            s.source.toLowerCase().includes(q)
                        );
                        if (matched.length > 0 && !matched.some((s) => s.path === selectedPath)) {
                          setSelectedPath(matched[0].path);
                        }
                      }
                    }}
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
                {(() => {
                  const q = skillSearch.trim().toLowerCase();
                  const filtered = q
                    ? skills.filter(
                        (s) =>
                          s.name.toLowerCase().includes(q) ||
                          s.description.toLowerCase().includes(q) ||
                          s.source.toLowerCase().includes(q)
                      )
                    : skills;
                  if (filtered.length === 0) {
                    return <div className="empty-hint">{t("skills.noMatch")}</div>;
                  }
                  return (
                    <select
                      className="modal-input"
                      value={selectedPath}
                      onChange={(e) => setSelectedPath(e.target.value)}
                    >
                      {filtered.map((s) => (
                        <option key={s.path} value={s.path}>
                          {s.name} ({s.source})
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </div>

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
                  disabled={!canRunInTerminal || launchingTerminal || !selectedPath}
                  onClick={() => void handleRunInTerminal()}
                  title={canRunInTerminal ? t("skills.runInTerminalHint") : t("skills.cliOnlyTooltip")}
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
  error?: string | null;
  onRetry?: () => void;
  progress?: AiProgressState | null;
  loadingLabel?: string;
  onCreatePr?: (prTitle: string, prBody: string) => void;
  skillPrContext?: {
    repoPath: string;
    targetBranch: string;
  } | null;
  minimized?: boolean;
  onMinimize?: () => void;
  onSkillPrStatusChange?: (status: {
    submitting: boolean;
    result: SkillPrSubmitResult | null;
    error: string | null;
  }) => void;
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

export async function resolvePrSkillPath(repoPath: string): Promise<string | null> {
  const enabled = loadEnabledSkillPaths();
  if (enabled.length > 0) {
    const preferred =
      enabled.find((p) => p.toLowerCase().includes("rdm-skills-plus")) ??
      enabled.find((p) => p.toLowerCase().includes("pr")) ??
      enabled.find((p) => p.toLowerCase().includes("rdm")) ??
      enabled[0];
    return preferred;
  }
  try {
    const list = await invoke<SkillEntry[]>("discover_skills_cmd", {
      repoPath,
      extraDirs: loadExtraSkillDirs(),
    });
    if (list.length === 0) return null;
    const preferred =
      list.find((s) => s.name.toLowerCase().includes("rdm-skills-plus")) ??
      list.find((s) => s.name.toLowerCase().includes("pr")) ??
      list.find((s) => s.name.toLowerCase().includes("rdm")) ??
      list[0];
    return preferred.path;
  } catch {
    return null;
  }
}

export function AiOutputModal({
  title,
  content,
  loading = false,
  error = null,
  onRetry,
  progress = null,
  loadingLabel,
  onCreatePr,
  skillPrContext = null,
  minimized = false,
  onMinimize,
  onSkillPrStatusChange,
  onClose,
}: AiOutputModalProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(content);
  const [submittingSkillPr, setSubmittingSkillPr] = useState(false);
  const [skillPrResult, setSkillPrResult] = useState<SkillPrSubmitResult | null>(null);
  const [skillPrError, setSkillPrError] = useState<string | null>(null);
  const skillPrProgress = useAiProgress();

  const canSubmitViaSkill = Boolean(skillPrContext && supportsSkills(loadAiConfig()));
  const isPrMode = Boolean(onCreatePr || skillPrContext);

  useEffect(() => {
    setDraft(content);
    setSkillPrResult(null);
    setSkillPrError(null);
  }, [content]);

  const handleClose = () => {
    if (loading || submittingSkillPr) {
      void invoke<number>("cancel_ai_cli_cmd").catch(() => {});
    }
    onClose();
  };

  useEffect(() => {
    if (minimized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, loading, submittingSkillPr, minimized]);

  const effectiveContent = isPrMode ? draft : content;

  const handleCopy = async () => {
    if (!effectiveContent) return;
    await navigator.clipboard.writeText(effectiveContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleSubmitViaSkill = async () => {
    if (!skillPrContext || submittingSkillPr || !effectiveContent.trim()) return;
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg) || !supportsSkills(cfg)) {
      setSkillPrError(t("ai.notConfigured"));
      return;
    }
    const skillPath = await resolvePrSkillPath(skillPrContext.repoPath);
    if (!skillPath) {
      setSkillPrError(t("ai.skillPrNoSkill"));
      return;
    }
    const { prTitle, prBody } = splitPrTitleAndBody(effectiveContent);
    setSkillPrError(null);
    setSkillPrResult(null);
    setSubmittingSkillPr(true);
    onSkillPrStatusChange?.({ submitting: true, result: null, error: null });
    const channel = skillPrProgress.start();
    try {
      const res = await invoke<SkillPrSubmitResult>("ai_submit_pr_via_skill_cmd", {
        repoPath: skillPrContext.repoPath,
        targetBranch: skillPrContext.targetBranch,
        title: prTitle,
        body: prBody || effectiveContent,
        skillPath,
        config: cfg,
        progress: channel,
      });
      setSkillPrResult(res);
      onSkillPrStatusChange?.({ submitting: false, result: res, error: null });
    } catch (e) {
      const msg = String(e);
      setSkillPrError(msg);
      onSkillPrStatusChange?.({ submitting: false, result: null, error: msg });
    } finally {
      skillPrProgress.stop();
      setSubmittingSkillPr(false);
    }
  };

  const handleOpenExternalUrl = async (url: string) => {
    try {
      await invoke("open_external_url_cmd", { url });
    } catch (e) {
      setSkillPrError(String(e));
    }
  };

  return (
    <div
      className="modal-backdrop"
      style={minimized ? { display: "none" } : undefined}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading && !submittingSkillPr) {
          onClose();
        }
      }}
    >
      <div className="modal-card modal-lg" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Sparkles size={14} className="icon-accent" />
            <span>{title}</span>
          </div>
          <div className="inline-btns">
            {effectiveContent && !loading && canSubmitViaSkill && (
              <button
                className="btn btn-sm btn-primary"
                disabled={submittingSkillPr}
                onClick={() => void handleSubmitViaSkill()}
              >
                {submittingSkillPr ? (
                  <RefreshCw size={12} className="spin" />
                ) : (
                  <Zap size={12} />
                )}{" "}
                {submittingSkillPr ? t("ai.submittingPrViaSkill") : t("ai.submitPrViaSkill")}
              </button>
            )}
            {effectiveContent && !loading && onCreatePr && (
              <button
                className={`btn btn-sm ${canSubmitViaSkill ? "" : "btn-primary"}`}
                disabled={submittingSkillPr}
                onClick={() => {
                  const { prTitle, prBody } = splitPrTitleAndBody(effectiveContent);
                  onCreatePr(prTitle, prBody);
                }}
              >
                <ExternalLink size={12} /> {t("ai.openCreatePr")}
              </button>
            )}
            {effectiveContent && !loading && (
              <button className="btn btn-sm" onClick={() => void handleCopy()}>
                {copied ? <Check size={12} /> : <Copy size={12} />}{" "}
                {copied ? t("ai.copied") : t("ai.copyMarkdown")}
              </button>
            )}
            {onMinimize && (
              <button
                className="icon-btn"
                title={t("pr.minimizeBtn")}
                onClick={onMinimize}
              >
                <Minimize2 size={14} />
              </button>
            )}
            <button className="icon-btn" onClick={handleClose}>
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="modal-body ai-output-modal-body">
          {submittingSkillPr && skillPrProgress.progress && (
            <div className="skill-pr-status-banner">
              <AiProgressPanel
                progress={skillPrProgress.progress}
                label={t("ai.submittingPrViaSkill")}
              />
            </div>
          )}
          {!loading && error && (
            <div className="skill-pr-status-banner is-error">
              <div className="skill-pr-result-header">
                <span>{error}</span>
                {onRetry && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={onRetry}
                  >
                    <RefreshCw size={12} /> {t("ai.retry")}
                  </button>
                )}
              </div>
            </div>
          )}
          {!loading && error && progress && progress.preview.trim().length > 0 && (
            <div className="skill-pr-status-banner">
              <AiProgressPanel progress={progress} label={loadingLabel} />
            </div>
          )}
          {skillPrError && (
            <div className="skill-pr-status-banner is-error">
              <span>{skillPrError}</span>
            </div>
          )}
          {skillPrResult && (
            <div className="skill-pr-status-banner is-success">
              <div className="skill-pr-result-header">
                <span className="skill-pr-result-title">
                  <Check size={13} /> {t("ai.skillPrSuccess")}
                </span>
                {skillPrResult.prUrl && (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleOpenExternalUrl(skillPrResult.prUrl!)}
                  >
                    <ExternalLink size={12} /> {t("ai.skillPrOpenUrl")}
                  </button>
                )}
              </div>
              <pre className="skill-pr-result-output">{skillPrResult.output}</pre>
            </div>
          )}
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
          ) : isPrMode ? (
            <textarea
              className="ai-output-editor"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
            />
          ) : (
            <pre className="ai-output-pre full">{content}</pre>
          )}
        </div>
      </div>
    </div>
  );
}
