import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Plus,
  Tag,
  Trash2,
  Play,
  CornerUpLeft,
  X,
} from "lucide-react";
import type { MergeResult, RepoInfo, StashEntry, TagEntry } from "../types";
import { useI18n } from "../i18n";

interface StashTagsPanelProps {
  repoPath: string;
  stashesCount: number;
  tagsCount: number;
  refreshToken: number;
  disabled: boolean;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onMergeResult: (result: MergeResult) => Promise<void>;
  onError: (err: string) => void;
}

export function StashTagsPanel({
  repoPath,
  stashesCount,
  tagsCount,
  refreshToken,
  disabled,
  onRepoUpdated,
  onMergeResult,
  onError,
}: StashTagsPanelProps) {
  const { t } = useI18n();
  const [stashesOpen, setStashesOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [tags, setTags] = useState<TagEntry[]>([]);

  const [stashModal, setStashModal] = useState(false);
  const [stashMsg, setStashMsg] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);

  const [tagModal, setTagModal] = useState(false);
  const [tagName, setTagName] = useState("");
  const [tagMsg, setTagMsg] = useState("");

  useEffect(() => {
    if (!stashesOpen) return;
    invoke<StashEntry[]>("stash_list", { repoPath })
      .then(setStashes)
      .catch((e) => onError(String(e)));
  }, [repoPath, stashesOpen, refreshToken]);

  useEffect(() => {
    if (!tagsOpen) return;
    invoke<TagEntry[]>("tag_list", { repoPath })
      .then(setTags)
      .catch((e) => onError(String(e)));
  }, [repoPath, tagsOpen, refreshToken]);

  const handleSaveStash = async () => {
    try {
      const repo = await invoke<RepoInfo>("stash_save_cmd", {
        repoPath,
        message: stashMsg.trim() || null,
        includeUntracked,
      });
      setStashModal(false);
      setStashMsg("");
      onRepoUpdated(repo, t("notice.stashed"));
    } catch (e) {
      onError(String(e));
    }
  };

  const handleApplyStash = async (ref: string, pop: boolean) => {
    try {
      const result = await invoke<MergeResult>("stash_apply_cmd", {
        repoPath,
        reference: ref,
        pop,
      });
      await onMergeResult(result);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleDropStash = async (ref: string) => {
    try {
      const repo = await invoke<RepoInfo>("stash_drop_cmd", { repoPath, reference: ref });
      onRepoUpdated(repo, t("notice.stashDropped", { ref }));
    } catch (e) {
      onError(String(e));
    }
  };

  const handleCreateTag = async () => {
    const name = tagName.trim();
    if (!name) return;
    try {
      const repo = await invoke<RepoInfo>("create_tag_cmd", {
        repoPath,
        name,
        target: null,
        message: tagMsg.trim() || null,
      });
      setTagModal(false);
      setTagName("");
      setTagMsg("");
      onRepoUpdated(repo, t("notice.tagCreated", { name }));
    } catch (e) {
      onError(String(e));
    }
  };

  const handleDeleteTag = async (name: string) => {
    try {
      const repo = await invoke<RepoInfo>("delete_tag_cmd", { repoPath, name });
      onRepoUpdated(repo, t("notice.tagDeleted", { name }));
    } catch (e) {
      onError(String(e));
    }
  };

  return (
    <div className="extra-sidebar-sections">
      {/* Stashes */}
      <div className="tree-section">
        <div className="tree-section-bar">
          <button
            className="tree-row tree-section-row"
            onClick={() => setStashesOpen((v) => !v)}
          >
            {stashesOpen ? (
              <ChevronDown size={12} className="tree-chevron" />
            ) : (
              <ChevronRight size={12} className="tree-chevron" />
            )}
            <Archive size={11} className="muted-icon" />
            <span className="tree-section-title">
              {t("stash.section", { count: stashesCount })}
            </span>
          </button>
          <button
            className="icon-btn has-tooltip tooltip-right"
            disabled={disabled}
            onClick={() => setStashModal(true)}
            data-tooltip={t("stash.saveBtn")}
          >
            <Plus size={12} />
          </button>
        </div>

        {stashesOpen && (
          <div className="extra-list">
            {stashes.length === 0 ? (
              <div className="empty-hint">{t("stash.empty")}</div>
            ) : (
              stashes.map((s) => (
                <div key={s.reference} className="extra-item" title={`${s.reference}: ${s.message}`}>
                  <div className="extra-item-main">
                    <span className="extra-item-title">{s.message}</span>
                    <span className="extra-item-sub">
                      {s.reference} · {s.date}
                    </span>
                  </div>
                  <div className="extra-item-actions">
                    <button
                      className="icon-btn"
                      disabled={disabled}
                      onClick={() => handleApplyStash(s.reference, true)}
                      title={t("stash.pop")}
                    >
                      <CornerUpLeft size={11} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={disabled}
                      onClick={() => handleApplyStash(s.reference, false)}
                      title={t("stash.apply")}
                    >
                      <Play size={11} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={disabled}
                      onClick={() => handleDropStash(s.reference)}
                      title={t("stash.drop")}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Tags */}
      <div className="tree-section">
        <div className="tree-section-bar">
          <button
            className="tree-row tree-section-row"
            onClick={() => setTagsOpen((v) => !v)}
          >
            {tagsOpen ? (
              <ChevronDown size={12} className="tree-chevron" />
            ) : (
              <ChevronRight size={12} className="tree-chevron" />
            )}
            <Tag size={11} className="muted-icon" />
            <span className="tree-section-title">
              {t("tag.section", { count: tagsCount })}
            </span>
          </button>
          <button
            className="icon-btn has-tooltip tooltip-right"
            disabled={disabled}
            onClick={() => setTagModal(true)}
            data-tooltip={t("tag.newBtn")}
          >
            <Plus size={12} />
          </button>
        </div>

        {tagsOpen && (
          <div className="extra-list">
            {tags.length === 0 ? (
              <div className="empty-hint">{t("tag.empty")}</div>
            ) : (
              tags.slice(0, 40).map((tg) => (
                <div key={tg.name} className="extra-item" title={`${tg.name} (${tg.commitHash}) - ${tg.subject}`}>
                  <div className="extra-item-main">
                    <span className="extra-item-title">{tg.name}</span>
                    <span className="extra-item-sub">
                      {tg.commitHash} · {tg.date}
                    </span>
                  </div>
                  <div className="extra-item-actions">
                    <button
                      className="icon-btn"
                      disabled={disabled}
                      onClick={() => handleDeleteTag(tg.name)}
                      title={t("tag.delete")}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Stash Save Modal */}
      {stashModal && (
        <div className="modal-backdrop" onClick={() => setStashModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Archive size={14} />
                <span>{t("stash.saveTitle")}</span>
              </div>
              <button className="icon-btn" onClick={() => setStashModal(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="modal-input"
                type="text"
                autoFocus
                placeholder={t("stash.msgPlaceholder")}
                value={stashMsg}
                onChange={(e) => setStashMsg(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveStash();
                  if (e.key === "Escape") setStashModal(false);
                }}
              />
              <label className="modal-checkbox">
                <input
                  type="checkbox"
                  checked={includeUntracked}
                  onChange={(e) => setIncludeUntracked(e.target.checked)}
                />
                <span>{t("stash.includeUntracked")}</span>
              </label>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setStashModal(false)}>
                {t("branch.cancel")}
              </button>
              <button className="btn btn-primary" onClick={handleSaveStash}>
                {t("stash.saveConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tag Create Modal */}
      {tagModal && (
        <div className="modal-backdrop" onClick={() => setTagModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Tag size={14} />
                <span>{t("tag.newTitle")}</span>
              </div>
              <button className="icon-btn" onClick={() => setTagModal(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <label className="modal-field">
                <span className="modal-label">{t("tag.nameLabel")}</span>
                <input
                  className="modal-input"
                  type="text"
                  autoFocus
                  placeholder={t("tag.namePlaceholder")}
                  value={tagName}
                  onChange={(e) => setTagName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && tagName.trim()) void handleCreateTag();
                    if (e.key === "Escape") setTagModal(false);
                  }}
                />
              </label>
              <label className="modal-field">
                <span className="modal-label">{t("tag.msgLabel")}</span>
                <input
                  className="modal-input"
                  type="text"
                  placeholder={t("tag.msgPlaceholder")}
                  value={tagMsg}
                  onChange={(e) => setTagMsg(e.target.value)}
                />
              </label>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setTagModal(false)}>
                {t("branch.cancel")}
              </button>
              <button
                className="btn btn-primary"
                disabled={!tagName.trim()}
                onClick={handleCreateTag}
              >
                {t("tag.create")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
