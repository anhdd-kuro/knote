"use client";
// Settings → API & KI-Assistenten → Verbundene Apps (#1862, modules/auth/oauth.ts):
// the apps this person connected by signing in, and how to end that.
import { accountMessage } from "./account-message";
import { displayDateTime } from "@/modules/shared/display-date";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useCallback, useState } from "react";
import { PlugsConnected } from "@phosphor-icons/react";
import type { ConnectedApps } from "@/modules/auth/oauth";
import { confirmDanger } from "@/modules/ui/ui/confirm-dialog";
import { useT } from "@/modules/i18n/ui/i18n";
import { SettingGroup } from "@/modules/settings-kit/ui/settings-ui";
import { EmptyState, ResponsiveTable, StatusBadge } from "@/modules/ui/ui/form-primitives";
import { api } from "@/modules/ui/ui/ui";

export function useConnectedApps(onError: (message: string) => void) {
  const [state, setState] = useState<ConnectedApps | null>(null);
  const read = useCallback((signal: AbortSignal) => api<ConnectedApps>("/api/oauth/apps", undefined, {}, signal), []);
  useAbortableTask(read, { onSuccess: setState, onError: (cause) => onError(accountMessage(cause)) });
  // Never rejects: what goes wrong is reported.
  const load = async () => {
    try {
      setState(await api<ConnectedApps>("/api/oauth/apps"));
    } catch (cause) {
      onError(accountMessage(cause));
    }
  };
  return { state, load };
}

export function ConnectedAppsSettings({ state, load, onError }: ReturnType<typeof useConnectedApps> & { onError: (message: string) => void }) {
  const t = useT();
  const [busy, setBusy] = useState("");
  const when = (ms: number | null) => (ms ? displayDateTime(ms) : t("nie", "never"));
  const disconnect = async ({ id, name }: { id: string; name: string }) => {
    if (!(await confirmDanger(t(`${name} trennen? Der Zugriff der App endet sofort; danach musst du sie neu anmelden.`, `Disconnect ${name}? The app's access ends at once; you then have to sign it in again.`), t("Trennen", "Disconnect")))) return;
    setBusy(id);
    await api("/api/command", { action: "token.revoke", id }).catch((e) => onError(accountMessage(e)));
    await load();
    setBusy("");
  };
  if (!state) return null;
  return (
    <SettingGroup
      id="connected-apps"
      title={t("Verbundene Apps", "Connected apps")}
      description={t(
        "Apps wie ChatGPT, denen du per Anmeldung Zugriff gegeben hast. Sie handeln mit deinen Rechten. Trennst du eine App, endet ihr Zugriff sofort. Nach 90 Tagen ohne Nutzung endet er von selbst.",
        "Apps such as ChatGPT that you gave access by signing in. They act with your permissions. When you disconnect an app, its access ends at once. After 90 days without use it ends by itself.",
      )}
    >
      <div className="setting-row wide">
        {!state.apps.length ? (
          <EmptyState icon={<PlugsConnected size={20} />} title={t("Keine verbundenen Apps", "No connected apps")}>
            {state.available === "yes"
              ? t("Füge in der App die Adresse unter „KI-Assistenten (MCP)“ hinzu und melde dich an, wenn sie danach fragt.", "Add the address under “AI assistants (MCP)” in the app and sign in when it asks you to.")
              : state.available === "off"
                ? t("Die Administration hat das Verbinden per Anmeldung ausgeschaltet. API-Tokens gehen weiterhin.", "Your administrators have switched off connecting by signing in. API tokens still work.")
                : t("Verbinden per Anmeldung braucht eine K-Note-Adresse mit https. API-Tokens gehen weiterhin.", "Connecting by signing in needs a K-Note address with https. API tokens still work.")}
          </EmptyState>
        ) : (
          <div className="integration-list [list-style:none] m-[0] p-[0]">
            <ResponsiveTable
              label={t("Verbundene Apps", "Connected apps")}
              rows={state.apps}
              rowKey={(app) => app.id}
              columns={[
                {
                  key: "name",
                  header: t("Name", "Name"),
                  primary: true,
                  render: (app) => (
                    <span className="api-token-name display-grid gap-fixed-2 min-w-[0]">
                      <strong>{app.name}</strong>
                      <code>{app.host ?? t("Programm auf deinem Gerät", "Program on your device")}</code>
                    </span>
                  ),
                },
                {
                  key: "scope",
                  header: t("Rechte", "Permissions"),
                  render: (app) =>
                    app.scope === "write" ? <StatusBadge tone="warn">{t("Lesen und schreiben", "Read and write")}</StatusBadge> : <StatusBadge tone="info">{t("Nur lesen", "Read only")}</StatusBadge>,
                },
                { key: "since", header: t("Verbunden seit", "Connected since"), render: (app) => when(app.createdAt) },
                { key: "used", header: t("Zuletzt benutzt", "Last used"), render: (app) => when(app.lastUsedAt) },
                {
                  key: "actions",
                  header: t("Aktionen", "Actions"),
                  align: "end",
                  render: (app) => (
                    <button type="button" className="button compact" disabled={!!busy} aria-label={t(`${app.name} trennen`, `Disconnect ${app.name}`)} onClick={() => disconnect(app)}>
                      {t("Trennen", "Disconnect")}
                    </button>
                  ),
                },
              ]}
            />
          </div>
        )}
      </div>
      {!!state.apps.length && state.available !== "yes" && (
        <p className="setting-note">
          {state.available === "off"
            ? t("Die Administration hat das Verbinden per Anmeldung ausgeschaltet: Diese Apps haben gerade keinen Zugriff.", "Your administrators have switched off connecting by signing in: these apps have no access at the moment.")
            : t("Diese K-Note-Adresse hat kein https: Diese Apps haben gerade keinen Zugriff.", "This K-Note address has no https: these apps have no access at the moment.")}
        </p>
      )}
    </SettingGroup>
  );
}
