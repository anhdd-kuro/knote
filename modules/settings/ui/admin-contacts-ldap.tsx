"use client";
// Administration → Anmeldung & SSO → "Kontakte aus LDAP" (issue #64): the
// directory area contacts databases import from. Server, search account
// and TLS are those of the LDAP sign-in (environment); here only the base
// DN, the person filter, the interval, the switch and the attributes
// mappings may use beyond the default mapping's – stored values win over
// LDAP_CONTACTS_BASE_DN / LDAP_CONTACTS_FILTER, attributes add to
// LDAP_CONTACTS_ATTRIBUTES. Changes are recorded as security events
// (modules/contacts/contacts-ldap-settings.ts).
import { useState } from "react";
import { Plugs } from "@phosphor-icons/react";
import { ConfirmButton } from "@/modules/ui/ui/confirm-button";
import { useT } from "@/modules/i18n/ui/i18n";
import { NumberInput } from "@/modules/ui/ui/number-field";
import { useStoredDraft } from "@/modules/ui/ui/settings-draft";
import { SettingGroup, SettingRow } from "@/modules/settings-kit/ui/settings-ui";
import { StatusBadge, CONTROL, SaveState, useSaveState } from "@/modules/ui/ui/form-primitives";
import { when } from "@/modules/settings/ui/admin/format";
import type { ScimOverview } from "@/modules/auth/scim";
import type { LdapStatus } from "@/modules/auth/ldap-auth";
import type { ProxyAuthStatus } from "@/modules/auth/proxy-auth";
import { useLeaveGuard } from "@/modules/ui/ui/use-leave-guard";
import type { ContactsLdapStatus } from "@/modules/contacts/contacts-ldap-settings";
import { counted } from "@/modules/i18n/counted";

type DirectoryFields = {
  name?: string;
  id?: ScimOverview["tokens"][number]["id"];
  settings?: Partial<Pick<ContactsLdapStatus, "baseDn" | "filter" | "intervalMinutes" | "attributes" | "enabled">>;
};
type DirectoryActionResult = {
  scim: ScimOverview;
  ldap: LdapStatus;
  contacts?: ContactsLdapStatus;
  proxy?: ProxyAuthStatus;
  token?: string;
  test?: { ok: boolean; ms: number; error: string; at: number };
};

// "a, b c" → ["a", "b", "c"]; the server checks each name.
const attributeNames = (value: string) => [...new Set(value.split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean))];
// What the fields show: only values set here, the others are placeholders.
const fieldsOf = (status: ContactsLdapStatus) => ({
  baseDn: status.baseDnSource === "admin" ? status.baseDn : "",
  filter: status.filterSource === "admin" ? status.filter : "",
  interval: status.intervalMinutes,
  attributes: status.attributes.join(", "),
});

export function AdminContactsLdap({
  status,
  busy,
  act,
}: {
  status: ContactsLdapStatus;
  busy: string;
  act: (action: string, extra?: DirectoryFields) => Promise<DirectoryActionResult | undefined>;
}) {
  const t = useT();
  // Every answer brings a new status (a test, the switch, a sync): the
  // fields keep what was typed until it is saved.
  const { draft, setDraft, dirty } = useStoredDraft(fieldsOf(status));
  const { baseDn, filter, interval, attributes } = draft;
  const set = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const [allowed, saveAllowed] = useSaveState();
  const [test, setTest] = useState<NonNullable<DirectoryActionResult["test"]> | null>(null);
  useLeaveGuard(dirty && !busy);
  const tone = !status.server || !status.enabled ? "off" : status.lastSync && !status.lastSync.ok ? "error" : "ok";
  const source = (s: string) =>
    s === "admin" ? t("hier gesetzt", "set here") : s === "env" ? t("aus der Umgebung", "from the environment") : s === "sign-in" ? t("wie die Anmeldung (LDAP_BASE_DN)", "as for sign-in (LDAP_BASE_DN)") : t("Standard", "default");
  return (
    <SettingGroup
      id="ldap-contacts"
      title={t("Kontakte aus LDAP", "Contacts from LDAP")}
      description={
        status.server
          ? t(
              "Kontakte-Datenbanken übernehmen Personen aus einer OU und gleichen sie regelmäßig ab (nur Verzeichnis → K-Note). Server, Suchkonto und TLS sind die der LDAP-Anmeldung; das Passwort bleibt in der Umgebung.",
              "Contacts databases import people from an OU and sync them regularly (directory → K-Note only). Server, search account and TLS are those of the LDAP sign-in; the password stays in the environment.",
            )
          : t("Nicht verfügbar: LDAP_URL ist nicht gesetzt.", "Not available: LDAP_URL is not set.")
      }
      actions={<StatusBadge tone={tone}>{tone === "off" ? t("Aus", "Off") : tone === "error" ? t("Fehler", "Error") : t("An", "On")}</StatusBadge>}
    >
      {status.server && (
        <>
          <SettingRow label={t("Kontakte aus dem Verzeichnis", "Contacts from the directory")} description={t("Ausgeschaltet können keine Personen importiert werden und der Abgleich ruht.", "Switched off, nobody can import people and the sync rests.")}>
            {allowed.state !== "idle" && <SaveState status={allowed} />}
            <label className="checkbox-label">
              <input type="checkbox" checked={status.enabled} disabled={!!busy} onChange={(e) => {
                const enabled = e.target.checked;
                saveAllowed(async () => {
                  if (!(await act("contacts.ldap.save", { settings: { enabled } }))) throw new Error("");
                }).catch(console.error);
              }} />
              {t("Erlaubt", "Allowed")}
            </label>
          </SettingRow>
          <SettingRow id="contacts-base-dn" label={t("Basis-DN für Kontakte", "Base DN for contacts")} description={`${status.baseDn || "–"} · ${source(status.baseDnSource)}`}>
            <input id="contacts-base-dn" className={CONTROL.lg} value={baseDn} placeholder={status.baseDnSource === "admin" ? "" : status.baseDn} spellCheck={false} onChange={(e) => set({ baseDn: e.target.value })} />
          </SettingRow>
          <SettingRow id="contacts-filter" label={t("Filter für Personen", "Filter for people")} description={source(status.filterSource)}>
            <input id="contacts-filter" className={CONTROL.lg} value={filter} placeholder={status.filterSource === "admin" ? "" : status.filter} spellCheck={false} onChange={(e) => set({ filter: e.target.value })} />
          </SettingRow>
          <SettingRow id="contacts-interval" label={t("Abgleich alle", "Sync every")} description={t("Minuten (15 bis 1440)", "minutes (15 to 1440)")}>
            <NumberInput id="contacts-interval" className={CONTROL.sm} min={15} max={1440} value={interval} live onValue={(interval) => set({ interval })} />
          </SettingRow>
          <SettingRow
            id="contacts-attributes"
            label={t("Weitere Attribute", "More attributes")}
            description={
              t(
                "Kontakte-Datenbanken dürfen nur freigegebene Attribute zuordnen: die der Standardzuordnung und die hier genannten (durch Kommas getrennt).",
                "Contacts databases may only map allowed attributes: those of the default mapping and the ones named here (separated by commas).",
              ) + (status.envAttributes.length ? ` LDAP_CONTACTS_ATTRIBUTES: ${status.envAttributes.join(", ")}` : "")
            }
          >
            <input id="contacts-attributes" className={CONTROL.lg} value={attributes} placeholder="employeeNumber, department" spellCheck={false} onChange={(e) => set({ attributes: e.target.value })} />
          </SettingRow>
          <SettingRow
            label={t("Übernehmen", "Apply")}
            description={
              test
                ? test.ok
                  ? t(`Erreichbar (${test.ms} ms) · ${when(test.at)}`, `Reachable (${test.ms} ms) · ${when(test.at)}`)
                  : t(`Fehler: ${test.error} · ${when(test.at)}`, `Error: ${test.error} · ${when(test.at)}`)
                : t("Leere Felder nehmen den Wert aus der Umgebung.", "Empty fields take the value from the environment.")
            }
          >
            <span className="no-select inline-flex flex-wrap gap-2">
              <ConfirmButton
                className="button primary"
                disabled={!!busy}
                done={t("Gespeichert", "Saved")}
                onClick={async () => {
                  const saved = await act("contacts.ldap.save", { settings: { baseDn: baseDn.trim(), filter: filter.trim(), intervalMinutes: Math.min(1440, Math.max(15, Math.round(interval) || 60)), attributes: attributeNames(attributes) } });
                  if (saved?.contacts) setDraft(fieldsOf(saved.contacts));
                  return !!saved;
                }}
              >
                {t("Speichern", "Save")}
              </ConfirmButton>
              <ConfirmButton
                className="button"
                disabled={!!busy}
                icon={<Plugs size={16} />}
                done={t("Verbunden", "Connected")}
                onClick={async () => {
                  const r = await act("contacts.ldap.test", { settings: { baseDn: baseDn.trim(), filter: filter.trim() } });
                  if (r?.test) setTest(r.test);
                  return !!r?.test?.ok;
                }}
              >
                {t("Verbindung testen", "Test connection")}
              </ConfirmButton>
            </span>
          </SettingRow>
          <SettingRow
            label={t("Stand", "Status")}
            description={
              status.lastSync
                ? status.lastSync.ok
                  ? t(`${when(status.lastSync.at)} · ${counted(t, "databases", status.databases)}, ${counted(t, "contacts", status.records)} aus dem Verzeichnis`, `${when(status.lastSync.at)} · ${counted(t, "databases", status.databases)}, ${counted(t, "contacts", status.records)} from the directory`)
                  : t(`${when(status.lastSync.at)} · Fehler: ${status.lastSync.error}`, `${when(status.lastSync.at)} · Error: ${status.lastSync.error}`)
                : `${t("Noch kein Abgleich", "No sync yet")} · ${counted(t, "databases", status.databases)}`
            }
          >
            <span />
          </SettingRow>
        </>
      )}
    </SettingGroup>
  );
}
