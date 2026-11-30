import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Plus, Tag, Trash2, X } from "lucide-react";
import type { RepoInfo, TagEntry } from "../types";
import { useI18n } from "../i18n";

interface TagsPanelProps {
  repoPath: string;
  tagsCount: number;
  refreshToken: number;
  disabled: boolean;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onError: (err: string) => void;
}

export function StashTagsPanel({
  repoPath,
  tagsCount,
  refreshToken,
  disabled,
  onRepoUpdated,
  onError,
}: TagsPanelProps) {
  const { t } = useI18n();
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tags, setTags] = useState<TagEntry[]>([]);
  const [tagModal, setTagModal] = useState(false);
  const [tagName, setTagName] = useState("");
  const [tagMsg, setTagMsg] = useState("");

  useEffect(() => {
    if (!tagsOpen) return;
    invoke<TagEntry[]>("tag_list", { repoPath })
      .then(setTags)
      .catch((e) => onError(String(e)));
  }, [repoPath, tagsOpen, refreshToken]);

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
                <div
                  key={tg.name}
                  className="extra-item"
                  title={`${tg.name} (${tg.commitHash}) - ${tg.subject}`}
                >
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
