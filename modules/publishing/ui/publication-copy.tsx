"use client";
import { useHydrated } from "@tanstack/react-router";
import { useT } from "@/modules/i18n/ui/i18n";
import { LoadState } from "@/modules/ui/ui/load-state";
import { Select } from "@/modules/ui/ui/select";
import { useCallback, useState } from "react";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { publishingError, usePublishingAction } from "./publishing-action";
import { api, Modal } from "@/modules/ui/ui/ui";
import type { Bootstrap } from "@/modules/shared/types";

// Lets signed-in visitors copy a publication into one of their workspaces.
// On the address for public pages (#819) there is no session: `appHref`
// leads to the publication on the app's address, where `autoOpen` (?copy=1)
// opens the copy at once.
export function PublicationCopy({ token, appHref, autoOpen = false }: { token: string; appHref?: string; autoOpen?: boolean }) {
  return <CopyForm key={token} token={token} appHref={appHref} autoOpen={autoOpen} />;
}

function CopyForm({ token, appHref, autoOpen }: { token: string; appHref?: string; autoOpen: boolean }) {
  const t = useT();
  const hydrated = useHydrated();
  const { busy, begin, finish } = usePublishingAction(token);
  const [open, setOpen] = useState(autoOpen && !appHref),
    [boot, setBoot] = useState<Bootstrap | null>(null),
    [signedOut, setSignedOut] = useState(false),
    [workspace, setWorkspace] = useState(""),
    [space, setSpace] = useState(""),
    [request, setRequest] = useState({ workspaceId: "" }),
    [attempt, setAttempt] = useState(0),
    [error, setError] = useState(""),
    [failed, setFailed] = useState<unknown>(null),
    // Copied, with pages a copy cannot hold left out (#1414): said before
    // the copy opens.
    [done, setDone] = useState<{ id: string; skipped: { title: string; kind: string }[] } | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    if (!open || appHref) return;
    const requested = request.workspaceId;
    const query = requested ? "?" + new URLSearchParams({ workspace: requested }) : "";
    const response = await fetch("/api/bootstrap" + query, { signal, cache: "no-store" });
    if (signal.aborted) return;
    if (response.status === 401) {
      setBoot(null);
      setSignedOut(true);
      return;
    }
    if (!response.ok) throw new Error();
    const next: Bootstrap = await response.json();
    if (signal.aborted) return;
    const id = next.workspace.id;
    if (requested && requested !== id) throw new Error();
    const writable = next.workspaces.filter((w) => w.role !== "viewer");
    if (!requested && writable.length && !writable.some((w) => w.id === id)) {
      setRequest({ workspaceId: writable[0].id });
      return;
    }
    const destination = next.spaces.find((s) => s.visibility === "private") ?? next.spaces[0];
    setSignedOut(false);
    setBoot(next);
    setWorkspace(id);
    setSpace(destination?.id ?? "");
  }, [open, appHref, request]);
  useAbortableTask(load, {
    reload: attempt,
    onStart: () => {
      if (open && !appHref) {
        setError("");
        setFailed(null);
      }
    },
    onError: setFailed,
  });
  const requested = request.workspaceId;
  const loading = !!requested && requested !== workspace;
  const canCopy = !loading && !!space && boot?.workspaces.some((w) => w.id === workspace && w.role !== "viewer");
  const title = t("In meinen Arbeitsbereich kopieren", "Copy to my workspace");
  const close = () => {
    if (busy) return;
    setOpen(false);
    setBoot(null);
    setFailed(null);
    setSignedOut(false);
    setDone(null);
    setError("");
  };
  if (appHref)
    return (
      <div className="publication-copy">
        <a className="button" href={appHref} rel="nofollow" data-link-checked="">
          {title}
        </a>
      </div>
    );
  return (
    <div className="publication-copy">
      <button
        className="button"
        disabled={!hydrated}
        onClick={() => {
          setOpen(true);
          setRequest({ workspaceId: workspace });
        }}
      >
        {title}
      </button>
      <Modal open={open} onClose={close} title={title} className="publication-copy-dialog">
        {done ? (
          <div className="publication-copy-done" role="status">
            <p>
              {t(
                `Kopiert. Nicht dabei, weil sich diese Seitenart nicht kopieren lässt: ${done.skipped.map((p) => `„${p.title || "Ohne Titel"}“`).join(", ")}.`,
                `Copied. Left out because this kind of page can't be copied: ${done.skipped.map((p) => `“${p.title || "Untitled"}”`).join(", ")}.`,
              )}
            </p>
            <a className="button primary" href={`/#page=${done.id}`}>
              {t("Kopie öffnen", "Open the copy")}
            </a>
          </div>
        ) : signedOut ? (
          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              {t("Abbrechen", "Cancel")}
            </button>
            <a className="button primary" href={`/api/auth/login?returnTo=${encodeURIComponent(`/share/${token}?copy=1`)}`}>
              {t("Anmelden, um zu kopieren", "Sign in to copy")}
            </a>
          </div>
        ) : boot && !failed ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!canCopy) return;
              const signal = begin();
              if (!signal) return;
              setError("");
              try {
                const result = await api<{ id: string; skipped?: { title: string; kind: string }[] }>("/api/command", {
                  action: "publication.copy",
                  token,
                  workspaceId: workspace,
                  spaceId: space,
                });
                if (signal.aborted) return;
                if (!result?.id) throw new Error();
                if (result.skipped?.length) {
                  setDone({ id: result.id, skipped: result.skipped });
                  finish(signal);
                  return;
                }
                location.href = `/#page=${result.id}`;
              } catch (err) {
                if (!signal.aborted) setError(publishingError(err, token));
                finish(signal);
              }
            }}
          >
            <label>
              {t("Arbeitsbereich", "Workspace")}
              <Select value={requested || workspace} disabled={busy} onChange={(e) => setRequest({ workspaceId: e.target.value })}>
                {boot.workspaces
                  .filter((w) => w.role !== "viewer")
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </Select>
            </label>
            <label>
              {t("Bereich", "Space")}
              <Select value={space} disabled={busy || loading} onChange={(e) => setSpace(e.target.value)}>
                {boot.spaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
            <p className="muted">
              {t("Kopiert werden die veröffentlichten Seiten, sichtbare Eigenschaften und veröffentlichte Dateien. Kommentare, Versionen und Freigaben bleiben beim Original.", "The published pages, visible properties and published files are copied. Comments, versions and shares stay with the original.")}
            </p>
            <div className="modal-actions">
              <button type="button" className="button" disabled={busy} onClick={close}>
                {t("Abbrechen", "Cancel")}
              </button>
              <button className="button primary" disabled={busy || !canCopy}>
                {busy ? t("Wird kopiert …", "Copying …") : loading ? t("Wird geladen …", "Loading …") : t("Kopie erstellen", "Create copy")}
              </button>
            </div>
          </form>
        ) : (
          <LoadState size="sm" name={t("Arbeitsbereiche konnten nicht geladen werden.", "Workspaces could not be loaded.")} error={failed} onRetry={() => setAttempt(attempt + 1)}>
            <p role="status" className="muted">
              {t("Arbeitsbereiche werden geladen …", "Loading workspaces …")}
            </p>
          </LoadState>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </Modal>
    </div>
  );
}
