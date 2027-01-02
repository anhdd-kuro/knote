"use client";
// Block extensions of a workspace (modules/marketplace/plugins.ts): owners register a plugin
// by its address, see what it may do, switch it off, allow it on published
// pages, pick the databases it may read and fill in its settings.
import { errorMessage } from "@/modules/platform/error-message";
import { useT } from "@/modules/i18n/ui/i18n";
import { NumberInput } from "@/modules/ui/ui/number-field";
import { confirmDanger } from "@/modules/ui/ui/confirm-dialog";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useCallback, useState } from "react";
import { z } from "zod";
import { PuzzlePiece, Trash } from "@phosphor-icons/react";
import { api } from "@/modules/ui/ui/ui";
import { settingsToSave } from "@/modules/shared/plugin-settings-form";
import { GroupLoading, SettingGroup, SettingRow, SwitchRow } from "@/modules/settings-kit/ui/settings-ui";
import { CONTROL, EmptyState, SaveState, StatusBadge, useSaveState } from "@/modules/ui/ui/form-primitives";

type SettingValue = string | number | boolean;
type Draft = Record<string, SettingValue | null>;
const numericSetting = z.number();
type SettingField = { type: "string" | "number" | "boolean"; label: string; default?: SettingValue };
type PluginAction =
  | { action: "plugin.delete"; pluginId: string }
  | { action: "plugin.update"; pluginId: string; enabled?: boolean; public?: boolean; databases?: string[]; settings?: ReturnType<typeof settingsToSave> };
type Plugin = {
  id: string;
  name: string;
  version: string;
  description: string;
  url: string;
  origin: string;
  blocks: { type: string; label: string; icon: string; description: string }[];
  permissions: string[];
  requested: string[];
  settingsSchema: Record<string, SettingField>;
  settings: Record<string, SettingValue>;
  enabled: boolean;
  public: boolean;
};

type PluginSettingsProps = {
  workspaceId: string;
  owner: boolean;
  pages: { id: string; title: string; kind: string }[];
  onError: (message: string) => void;
};

export function PluginSettings(props: PluginSettingsProps) {
  return <WorkspacePlugins key={props.workspaceId} {...props} />;
}

function WorkspacePlugins({ workspaceId, owner, pages, onError }: PluginSettingsProps) {
  const t = useT();
  const [data, setData] = useState<Plugin[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [retry, setRetry] = useState(0);
  const request = useCallback(async (signal?: AbortSignal) => {
    const result = await api<{ plugins: (Plugin & { kind?: string })[] }>(`/api/plugins?workspace=${workspaceId}`, undefined, {}, signal);
    return result.plugins.filter((p) => p.kind !== "bundle");
  }, [workspaceId]);
  useAbortableTask(request, { reload: retry, onStart: () => setError(null), onSuccess: setData, onError: setError });
  const reload = () => setRetry((n) => n + 1);
  const plugins = data ?? [];
  const [status, run] = useSaveState();
  const [savedIn, setSavedIn] = useState("");
  const saving = status.state === "saving";
  const [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const databases = pages.filter((p) => p.kind === "database");
  const act = (body: PluginAction, place = body.pluginId) => {
    setSavedIn(place);
    return run(async () => {
      await api("/api/command", body);
      setData(await request());
      return true;
    });
  };
  const saveState = (place: string) => savedIn === place && status.state !== "idle" && <SaveState status={status} />;
  const register = async () => {
    if (!url.trim() || busy || saving) return;
    setBusy(true);
    try {
      await api("/api/plugins", { workspaceId, url: url.trim() });
      setUrl("");
      if (data) setData(await request());
      else reload();
    } catch (e) {
      onError(errorMessage(e) ?? "");
    }
    setBusy(false);
  };
  const permissionLabel = (permission: string) => {
    if (permission === "read:page") return t("Seitentitel lesen", "Read the page title");
    if (permission === "read:selection") return t("Markierten Text lesen", "Read the selected text");
    if (permission === "write:block") return t("Eigene Blockdaten speichern", "Store its own block data");
    if (permission === "read:database") return t("Ausgewählte Datenbanken lesen", "Read chosen databases");
    const db = /^read:database:(.+)$/.exec(permission)?.[1];
    if (db) return t("Datenbank lesen: ", "Read database: ") + (databases.find((d) => d.id === db)?.title || db);
    return permission;
  };
  return (
    <>
      <SettingGroup
        id="extensions"
        title={t("Erweiterungen des Arbeitsbereichs", "Extensions of the workspace")}
        description={t(
          "Eigene Blocktypen von Webadressen, die die Administration freigegeben hat. Sie laufen abgeschottet in einem Rahmen, sehen weder Konto noch E-Mail-Adresse und lesen Datenbanken nur, wenn du sie hier erlaubst – immer mit den Rechten der lesenden Person.",
          "Custom block types from web addresses your administrators allowed. They run isolated in a frame, see neither account nor e-mail address and read databases only when you allow it here – always with the rights of the person reading.",
        )}
      >
        {owner && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              register().catch(console.error);
            }}
          >
            <SettingRow label={t("Adresse der Erweiterung", "Address of the extension")} id="plugin-url" description={t("Die Adresse ihres Manifests; die Administration muss die Domain freigegeben haben.", "The address of its manifest; the administrators must have allowed the domain.")}>
              <input id="plugin-url" type="url" className={CONTROL.lg} value={url} placeholder="https://plugins.example.org/poll/" onChange={(e) => setUrl(e.target.value)} />
              <button className="button primary" disabled={busy || saving || !url.trim()}>
                {busy ? t("Wird geprüft …", "Checking …") : t("Registrieren", "Register")}
              </button>
            </SettingRow>
          </form>
        )}
        {!data && <GroupLoading error={error} onRetry={reload} />}
        {data && !plugins.length && (
          <div className="setting-row wide">
            <EmptyState icon={<PuzzlePiece size={20} />} title={t("Noch keine Block-Erweiterungen", "No block extensions yet")}>
              {owner ? t("Registriere eine Erweiterung über ihre Adresse.", "Register an extension by its address.") : t("Eigentümer des Arbeitsbereichs registrieren Erweiterungen.", "Owners of the workspace register extensions.")}
            </EmptyState>
          </div>
        )}
      </SettingGroup>
      {plugins.map((plugin) => {
        const draft = drafts[plugin.id] || plugin.settings;
        const anyDatabase = plugin.requested.includes("read:database");
        const granted = plugin.permissions.filter((p) => p.startsWith("read:database:")).map((p) => p.slice(14));
        return (
          <SettingGroup
            key={plugin.id}
            id={`plugin-${plugin.id}`}
            title={`${plugin.name} ${plugin.version}`}
            description={
              <>
                {plugin.description && <>{plugin.description} </>}
                <code className="ws-break wrap-anywhere">{plugin.origin}</code>
              </>
            }
            actions={
              <>
                {saveState(plugin.id)}
                <StatusBadge tone={plugin.enabled ? "ok" : "off"}>{plugin.enabled ? t("Aktiv", "Active") : t("Aus", "Off")}</StatusBadge>
                {owner && (
                  <button
                    type="button"
                    className="icon-button ws-danger-icon"
                    disabled={busy || saving}
                    title={t("Erweiterung entfernen", "Remove extension")}
                    aria-label={`${t("Erweiterung entfernen", "Remove extension")}: ${plugin.name}`}
                    onClick={async () => {
                      if (await confirmDanger(t("Erweiterung entfernen? Ihre Blöcke zeigen danach nur noch ihren Text.", "Remove the extension? Its blocks then only show their text."), t("Entfernen", "Remove")))
                        await act({ action: "plugin.delete", pluginId: plugin.id });
                    }}
                  >
                    <Trash size={18} />
                  </button>
                )}
              </>
            }
          >
            <SettingRow label={t("Blöcke", "Blocks")}>
              <span className="ws-value max-w-[44ch] text-secondary-text [font-size:var(--text-md)]">{plugin.blocks.map((b) => `${b.icon ? b.icon + " " : ""}${b.label}`).join(", ")}</span>
            </SettingRow>
            <SettingRow label={t("Darf", "May")}>
              <span className="ws-value max-w-[44ch] text-secondary-text [font-size:var(--text-md)]">{plugin.permissions.length ? plugin.permissions.map(permissionLabel).join(" · ") : t("nur sich selbst zeigen", "only show itself")}</span>
            </SettingRow>
            {owner && (
              <SwitchRow
                label={t("Aktiv", "Active")}
                description={t("Ausgeschaltet zeigen ihre Blöcke nur ihren Text.", "Switched off, its blocks only show their text.")}
                disabled={busy || saving}
                checked={plugin.enabled}
                onChange={(enabled) => act({ action: "plugin.update", pluginId: plugin.id, enabled })}
              />
            )}
            {owner && (
              <SwitchRow
                label={t("Auch auf veröffentlichten Seiten zeigen", "Also show on published pages")}
                disabled={busy || saving}
                checked={plugin.public}
                onChange={(on) => act({ action: "plugin.update", pluginId: plugin.id, public: on })}
              />
            )}
            {owner && anyDatabase && (
              <SettingRow wide label={t("Datenbanken, die sie lesen darf", "Databases it may read")}>
                <div className="ws-checks display-grid grid-cols-[repeat(auto-fill,_minmax(theme(--spacing-fixed-200),_1fr))] gap-[theme(--spacing-fixed-2)_theme(--spacing-fixed-16)]" role="group" aria-label={t("Datenbanken, die sie lesen darf", "Databases it may read")}>
                  {databases.map((d) => (
                    <label key={d.id} className="ws-check">
                      <input
                        type="checkbox"
                        checked={granted.includes(d.id)}
                        disabled={busy || saving}
                        onChange={(e) =>
                          act({
                            action: "plugin.update",
                            pluginId: plugin.id,
                            databases: e.target.checked ? [...granted, d.id] : granted.filter((id) => id !== d.id),
                          })
                        }
                      />
                      <span>{d.title || t("Ohne Titel", "Untitled")}</span>
                    </label>
                  ))}
                  {!databases.length && <p className="ws-note m-[0] text-secondary-text [font-size:var(--text-md)] [line-height:1.5]">{t("Im Arbeitsbereich gibt es noch keine Datenbank.", "The workspace has no database yet.")}</p>}
                </div>
              </SettingRow>
            )}
            {owner && Object.keys(plugin.settingsSchema).length > 0 && (
              <form
                className="setting-row wide"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy || saving) return;
                  if (await act({ action: "plugin.update", pluginId: plugin.id, settings: settingsToSave(plugin.settingsSchema, draft) }, `${plugin.id}:settings`))
                    setDrafts(({ [plugin.id]: now, ...others }) => (now && now !== draft ? { ...others, [plugin.id]: now } : others));
                }}
              >
                <div className="setting-text display-grid min-w-[0]">
                  <span className="setting-label">{t("Einstellungen", "Settings")}</span>
                  <small>{t("Einstellungen sind für alle sichtbar, die den Block sehen – keine Passwörter eintragen.", "Settings are visible to everyone who sees the block – do not enter passwords.")}</small>
                </div>
                <div className="ws-form display-grid gap-fixed-14">
                  {Object.entries(plugin.settingsSchema).map(([key, field]) => {
                    const id = `plugin-${plugin.id}-${key}`;
                    const change = (value: SettingValue | null) => setDrafts((all) => ({ ...all, [plugin.id]: { ...draft, [key]: value } }));
                    const current = draft[key] === undefined ? field.default : draft[key];
                    return field.type === "boolean" ? (
                      <label key={key} className="ws-check">
                        <input type="checkbox" checked={!!current} onChange={(e) => change(e.target.checked)} />
                        <span>{field.label}</span>
                      </label>
                    ) : (
                      <div key={key} className="ws-field display-grid gap-fixed-6 min-w-[0]">
                        <label htmlFor={id}>{field.label}</label>
                        {field.type === "number" ? (
                          <NumberInput id={id} whole={false} step="any" empty live value={numericSetting.safeParse(current).data ?? null} onValue={change} />
                        ) : (
                          <input id={id} type="text" value={String(current ?? "")} onChange={(e) => change(e.target.value)} />
                        )}
                      </div>
                    );
                  })}
                  <div className="ws-form-actions">
                    {saveState(`${plugin.id}:settings`)}
                    <button className="button" type="submit" disabled={busy || saving}>
                      {t("Einstellungen speichern", "Save settings")}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </SettingGroup>
        );
      })}
    </>
  );
}
