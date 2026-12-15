"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { PromptTemplateInfo, PromptTemplateInput } from "@/lib/prompts-service";
import {
  PROMPT_ARGUMENT_HINT_MAX_LENGTH,
  PROMPT_CONTENT_MAX_LENGTH,
  PROMPT_DESCRIPTION_MAX_LENGTH,
  PROMPT_NAME_MAX_LENGTH,
  PROMPT_NAME_PATTERN,
} from "@/lib/prompts-limits";
import { sameSettingsDraft } from "@/lib/settings-draft";
import { formatRelativeTime } from "@/lib/i18n/format";
import { useCommandUsage } from "@/hooks/useCommandUsage";
import { sortByCommandUsage } from "@/lib/command-usage-types";
import { MarkdownBody } from "./MarkdownBody";
import { copyText } from "@/lib/clipboard";
import { readJsonBody, readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailGrid,
  ConfigDetailGridRow,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigDetailTitle,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
  useConfigDetailNavigation,
} from "./SettingsUi";

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 200;

/** The first meaningful line of a template, for a list row's summary. */
export function templateSummary(template: Pick<PromptTemplateInfo, "description" | "content">): string {
  if (template.description) return template.description;
  return template.content.split("\n").find((line) => line.trim())?.trim() ?? "";
}

function formFieldsFrom(template: PromptTemplateInfo): PromptTemplateInput {
  return {
    name: template.name,
    description: template.description,
    ...(template.argumentHint ? { argumentHint: template.argumentHint } : {}),
    content: template.content,
  };
}

interface RouteAnswer {
  error?: string;
  code?: string;
}

/**
 * Settings › Prompt Templates: pi's global prompt files, which the composer
 * runs as `/` commands. The list searches and pages in the browser; saving,
 * renaming and deleting go through /api/prompts, which refuses a file that
 * changed on disk since the panel loaded it.
 */
export function PromptsConfig({
  embedded = false,
  onClose,
  onDirtyChange,
}: {
  embedded?: boolean;
  onClose: () => void;
  /** Whether the open form holds an edit that closing would lose, as ModelsConfig reports. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const detailNavigation = useConfigDetailNavigation();
  const [templates, setTemplates] = useState<PromptTemplateInfo[]>([]);
  // The Usage Ledger (ADR 0011): rows order by how often the template's
  // command is used; the route's mtime order breaks ties.
  const commandUsage = useCommandUsage();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(0);
  /** The open form: the template name it edits, or `create`. `stale`: the file changed on disk under it. */
  const [form, setForm] = useState<{ editing: string | "create" | null; stale: boolean }>({ editing: null, stale: false });
  const [fields, setFields] = useState<PromptTemplateInput>({ name: "", content: "" });
  const [initialFields, setInitialFields] = useState<PromptTemplateInput>({ name: "", content: "" });
  const [baseMtimeMs, setBaseMtimeMs] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const [viewSource, setViewSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<PromptTemplateInfo[]> => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/prompts");
      const data = await readJsonOrThrow<{ templates?: PromptTemplateInfo[] }>(res);
      const list = data.templates ?? [];
      setTemplates(list);
      return list;
    } catch (e) {
      setLoadError(errorMessage(e));
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(0);
  }, [debouncedQuery]);

  const filtered = useMemo(() => {
    const needle = debouncedQuery.trim().toLowerCase();
    const matched = !needle
      ? templates
      : templates.filter((template) =>
        template.name.toLowerCase().includes(needle)
        || template.content.toLowerCase().includes(needle)
        || template.description.toLowerCase().includes(needle));
    // The Usage Ledger (ADR 0011) orders the list: most used first, the
    // route's mtime order breaking ties and deciding for never-used templates.
    return sortByCommandUsage(matched, commandUsage, (template) => template.name);
  }, [templates, debouncedQuery, commandUsage]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const selected = templates.find((template) => template.name === selectedName) ?? null;
  const searching = debouncedQuery.trim().length > 0;

  const openTemplate = useCallback((name: string) => {
    setSelectedName(name);
    // Opening another row leaves any open form behind it, and the preview
    // starts rendered: the source is one button away.
    setForm({ editing: null, stale: false });
    setViewSource(false);
    setSavedHint(null);
    setSaveError(null);
    detailNavigation.openDetail();
  }, [detailNavigation]);

  const startCreate = useCallback(() => {
    const opened: PromptTemplateInput = { name: "", content: "" };
    setFields(opened);
    setInitialFields(opened);
    setBaseMtimeMs(0);
    setForm({ editing: "create", stale: false });
    setSavedHint(null);
    setSaveError(null);
  }, []);

  const openCreate = useCallback(() => {
    setSelectedName(null);
    startCreate();
    detailNavigation.openDetail();
  }, [detailNavigation, startCreate]);

  const startEdit = useCallback((template: PromptTemplateInfo) => {
    const opened = formFieldsFrom(template);
    setFields(opened);
    setInitialFields(opened);
    setBaseMtimeMs(template.mtimeMs);
    setForm({ editing: template.name, stale: false });
    setSavedHint(null);
    setSaveError(null);
  }, []);

  const closeForm = useCallback(() => {
    setForm({ editing: null, stale: false });
    setSaveError(null);
    if (selectedName === null) detailNavigation.closeDetail();
  }, [detailNavigation, selectedName]);

  // A form whose fields differ from what it opened with is a draft.
  const dirty = form.editing !== null && !sameSettingsDraft(fields, initialFields);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const trimmedName = fields.name.trim();
  // Each refusal names its own cause: empty, over the cap, or a bad character.
  const nameError = !trimmedName
    ? t("prompts.nameRequired")
    : trimmedName.length > PROMPT_NAME_MAX_LENGTH
      ? t("prompts.nameTooLong")
      : !PROMPT_NAME_PATTERN.test(trimmedName)
        ? t("prompts.nameInvalid")
        : null;
  const contentOverCap = fields.content.trim().length > PROMPT_CONTENT_MAX_LENGTH;
  const formValid = !nameError && fields.content.trim().length > 0 && !contentOverCap;

  const submit = useCallback(async () => {
    if (!formValid || saving) return;
    setSaving(true);
    setSaveError(null);
    setForm((current) => ({ ...current, stale: false }));
    try {
      const creating = form.editing === "create";
      const body = creating
        ? { ...fields }
        : {
            name: form.editing,
            newName: trimmedName,
            description: fields.description,
            argumentHint: fields.argumentHint,
            content: fields.content,
            baseMtimeMs,
          };
      const res = await fetch("/api/prompts", {
        method: creating ? "POST" : "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await readJsonBody<{ template?: PromptTemplateInfo } & RouteAnswer>(res);
      if (!res.ok || data.error) {
        if (data.code === "stale") setForm((current) => ({ ...current, stale: true }));
        setSaveError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      const saved = data.template;
      if (!saved) {
        setSaveError(`HTTP ${res.status}`);
        return;
      }
      await load();
      setSelectedName(saved.name);
      setForm({ editing: null, stale: false });
      setSavedHint(t("prompts.savedHint", { name: saved.name }));
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }, [formValid, saving, form, fields, trimmedName, baseMtimeMs, load, t]);

  /** A stale save's way out: load the file as it is on disk into the form. */
  const reloadStale = useCallback(async () => {
    setSaveError(null);
    const list = await load();
    setForm((current) => ({ ...current, stale: false }));
    if (typeof form.editing === "string" && form.editing !== "create") {
      const fresh = list.find((item) => item.name === form.editing);
      if (fresh) {
        const opened = formFieldsFrom(fresh);
        setFields(opened);
        setInitialFields(opened);
        setBaseMtimeMs(fresh.mtimeMs);
      } else {
        // The template was deleted on disk; the form has nothing to edit.
        closeForm();
      }
    }
  }, [form.editing, load, closeForm]);

  const remove = useCallback(async () => {
    if (!selected) return;
    if (!window.confirm(t("prompts.deleteConfirm", { name: selected.name }))) return;
    setSaveError(null);
    try {
      const res = await fetch("/api/prompts", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: selected.name, baseMtimeMs: selected.mtimeMs }),
      });
      const data = await readJsonBody<RouteAnswer>(res);
      if (!res.ok || data.error) {
        setSaveError(data.error ?? `HTTP ${res.status}`);
        await load();
        return;
      }
      await load();
      setSelectedName(null);
      setForm({ editing: null, stale: false });
      detailNavigation.closeDetail();
    } catch (e) {
      setSaveError(errorMessage(e));
    }
  }, [selected, t, load, detailNavigation]);

  const copy = useCallback(async (template: PromptTemplateInfo) => {
    try {
      await copyText(template.content);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setSaveError(t("prompts.copyFailed"));
    }
  }, [t]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const emptyDirectory = !loading && !loadError && templates.length === 0 && !searching;

  return (
    <ConfigPanelShell embedded={embedded} title={t("prompts.section")} closeLabel={t("i18n.close")} onClose={onClose}>
      <ConfigSplitView>
        <ConfigSidebar>
          <div className="config-sidebar-search">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="config-sidebar-search-icon">
              <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("prompts.searchPlaceholder")}
              aria-label={t("prompts.searchPlaceholder")}
              className="config-sidebar-search-input"
            />
          </div>
          <ConfigSidebarList>
            {loading ? (
              <div className="config-sidebar-message">{t("i18n.loading")}</div>
            ) : loadError ? (
              <div className="config-sidebar-message is-error">
                <span>{loadError}</span>
                <ConfigButton size="small" onClick={() => void load()}>{t("i18n.refresh")}</ConfigButton>
              </div>
            ) : emptyDirectory ? (
              <ConfigEmptyState>
                <p>{t("prompts.empty")}</p>
                <p className="config-prompts-empty-hint">{t("prompts.emptyHint")}</p>
                <ConfigButton variant="primary" size="small" onClick={openCreate}>{t("prompts.new")}</ConfigButton>
              </ConfigEmptyState>
            ) : visible.length === 0 ? (
              <div className="config-sidebar-message is-empty">
                <span>{t("prompts.noResults")}</span>
                <button type="button" className="config-sidebar-clear" onClick={() => setQuery("")}>
                  {t("prompts.clearSearch")}
                </button>
              </div>
            ) : (
              visible.map((template) => (
                <ConfigSidebarItem
                  key={template.name}
                  className="config-prompts-row"
                  active={template.name === selectedName}
                  onClick={() => openTemplate(template.name)}
                  title={`/${template.name}`}
                >
                  <span className="config-prompts-row-text">
                    <ConfigSidebarText className="config-prompts-row-name">{template.name}</ConfigSidebarText>
                    <span className="config-prompts-row-summary">{templateSummary(template)}</span>
                  </span>
                  <span className="config-prompts-row-time">{formatRelativeTime(new Date(template.mtimeMs), locale)}</span>
                </ConfigSidebarItem>
              ))
            )}
          </ConfigSidebarList>
          {filtered.length > PAGE_SIZE && (
            <div className="config-prompts-pagination">
              <ConfigButton size="small" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} aria-label={t("prompts.prevPage")}>
                ‹
              </ConfigButton>
              <span className="config-prompts-page-info">{t("prompts.pageInfo", { page: safePage + 1, pages: pageCount })}</span>
              <ConfigButton size="small" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)} aria-label={t("prompts.nextPage")}>
                ›
              </ConfigButton>
            </div>
          )}
          <ConfigListAction onClick={openCreate} active={form.editing === "create"}>
            {t("prompts.new")}
          </ConfigListAction>
        </ConfigSidebar>

        <ConfigDetail>
          {form.editing !== null ? (
            <ConfigDetailStack className="is-fill">
              <ConfigDetailHeader>
                <ConfigDetailTitle>{form.editing === "create" ? t("prompts.new") : t("prompts.edit")}</ConfigDetailTitle>
              </ConfigDetailHeader>
              <ConfigField label={t("prompts.name")}>
                <input
                  value={fields.name}
                  onChange={(event) => setFields((current) => ({ ...current, name: event.target.value }))}
                  placeholder="my-template"
                  aria-label={t("prompts.name")}
                  aria-describedby="prompts-name-hint"
                  className="config-prompts-input"
                  spellCheck={false}
                />
                <span id="prompts-name-hint" className="config-prompts-field-hint">{t("prompts.nameHint")}</span>
                {nameError && (
                  <span role="alert" className="config-prompts-field-error">{nameError}</span>
                )}
              </ConfigField>
              <ConfigField label={t("prompts.descriptionField")}>
                <input
                  value={fields.description ?? ""}
                  onChange={(event) => setFields((current) => ({ ...current, description: event.target.value }))}
                  placeholder={t("prompts.descriptionPlaceholder")}
                  aria-label={t("prompts.descriptionField")}
                  maxLength={PROMPT_DESCRIPTION_MAX_LENGTH}
                  className="config-prompts-input"
                />
                <span className="config-prompts-field-hint">
                  {(fields.description ?? "").length}/{PROMPT_DESCRIPTION_MAX_LENGTH}
                </span>
              </ConfigField>
              <ConfigField label={t("prompts.argumentHint")}>
                <input
                  value={fields.argumentHint ?? ""}
                  onChange={(event) => setFields((current) => ({ ...current, argumentHint: event.target.value }))}
                  placeholder={t("prompts.argumentHintPlaceholder")}
                  aria-label={t("prompts.argumentHint")}
                  maxLength={PROMPT_ARGUMENT_HINT_MAX_LENGTH}
                  className="config-prompts-input"
                  spellCheck={false}
                />
                <span className="config-prompts-field-hint">
                  {t("prompts.argumentHintHint")} · {(fields.argumentHint ?? "").length}/{PROMPT_ARGUMENT_HINT_MAX_LENGTH}
                </span>
              </ConfigField>
              <ConfigField label={t("prompts.content")}>
                <textarea
                  value={fields.content}
                  onChange={(event) => setFields((current) => ({ ...current, content: event.target.value }))}
                  aria-label={t("prompts.content")}
                  aria-describedby="prompts-content-hint"
                  className="config-prompts-textarea"
                  rows={10}
                  spellCheck={false}
                />
                <span id="prompts-content-hint" className="config-prompts-field-hint">
                  {t("prompts.placeholdersHint")} · {fields.content.length.toLocaleString(locale)}/{PROMPT_CONTENT_MAX_LENGTH.toLocaleString(locale)}
                  {contentOverCap && (
                    <span role="alert" className="config-prompts-field-error"> {t("prompts.limitReached")}</span>
                  )}
                </span>
                {!fields.content.trim() && (
                  <span role="alert" className="config-prompts-field-error">{t("prompts.contentRequired")}</span>
                )}
              </ConfigField>
              {form.stale && (
                <div role="alert" className="config-prompts-stale">
                  <span>{t("prompts.stale")}</span>
                  <ConfigButton size="small" onClick={() => void reloadStale()}>{t("prompts.reload")}</ConfigButton>
                </div>
              )}
              {saveError && <div role="alert" className="config-prompts-error">{saveError}</div>}
              <ConfigFooter status={savedHint ? <span role="status">{savedHint}</span> : undefined}>
                <ConfigButton onClick={closeForm} disabled={saving}>{t("i18n.cancel")}</ConfigButton>
                <ConfigButton variant="primary" onClick={() => void submit()} disabled={!formValid || saving}>
                  {saving ? t("i18n.saving") : form.editing === "create" ? t("prompts.create") : t("i18n.save")}
                </ConfigButton>
              </ConfigFooter>
            </ConfigDetailStack>
          ) : selected ? (
            <ConfigDetailStack className="is-fill">
              <ConfigDetailHeader>
                <ConfigDetailHeaderInfo>
                  <ConfigDetailTitle>{`/${selected.name}`}</ConfigDetailTitle>
                </ConfigDetailHeaderInfo>
                <ConfigDetailActions>
                  <ConfigButton size="small" onClick={() => setViewSource((current) => !current)}>
                    {viewSource ? t("prompts.showPreview") : t("prompts.showSource")}
                  </ConfigButton>
                  <ConfigButton size="small" onClick={() => void copy(selected)}>
                    {copied ? t("i18n.copied") : t("i18n.copy")}
                  </ConfigButton>
                  <ConfigButton size="small" onClick={() => startEdit(selected)}>{t("prompts.edit")}</ConfigButton>
                  <ConfigButton size="small" variant="danger" onClick={() => void remove()}>{t("i18n.delete")}</ConfigButton>
                </ConfigDetailActions>
              </ConfigDetailHeader>
              <ConfigDetailGrid>
                {selected.description && (
                  <ConfigDetailGridRow label={t("prompts.descriptionField")}>{selected.description}</ConfigDetailGridRow>
                )}
                {selected.argumentHint && (
                  <ConfigDetailGridRow label={t("prompts.argumentHint")} mono>{selected.argumentHint}</ConfigDetailGridRow>
                )}
                <ConfigDetailGridRow label={t("prompts.updated")}>
                  {formatRelativeTime(new Date(selected.mtimeMs), locale)}
                </ConfigDetailGridRow>
              </ConfigDetailGrid>
              {viewSource ? (
                <pre className="config-prompts-content">{selected.content}</pre>
              ) : (
                <div className="config-prompts-content config-prompts-preview">
                  <MarkdownBody keepLineBreaks>{selected.content}</MarkdownBody>
                </div>
              )}
              {saveError && <div role="alert" className="config-prompts-error">{saveError}</div>}
            </ConfigDetailStack>
          ) : (
            <ConfigEmptyState>{t("prompts.placeholder")}</ConfigEmptyState>
          )}
        </ConfigDetail>
      </ConfigSplitView>
    </ConfigPanelShell>
  );
}

