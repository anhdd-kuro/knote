"use client";
// While `dirty`, leaving the section (or tab) of the settings one is in –
// or, `exact`, this very address – asks "Discard?" first (modules/ui/leave-guard.ts).
import { useEffect } from "react";
import { holdPlace } from "@/modules/ui/leave-guard";
import { confirmDiscard } from "@/modules/ui/ui/confirm-dialog";

export function useLeaveGuard(dirty: boolean, exact = false) {
  useEffect(() => (dirty ? holdPlace({ ask: () => confirmDiscard(), exact }) : undefined), [dirty, exact]);
}
