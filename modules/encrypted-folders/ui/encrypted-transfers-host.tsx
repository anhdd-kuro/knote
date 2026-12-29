"use client";
// The place of modules/encrypted-folders/ui/encrypted-transfers.tsx in the app's shell: its
// code, and the encryption's, load with the first transfer (#1662), not with
// every page.
import { useState } from "react";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { loadView } from "@/modules/ui/ui/load-view";
import dynamic from "@/modules/ui/ui/lazy-view";
import { SECRET_TRANSFER_EVENT } from "@/modules/folders/folder-client";

const EncryptedTransfers = dynamic(() => loadView(() => import("./encrypted-transfers").then((m) => m.EncryptedTransfers), { quiet: true }), { ssr: false });

export function EncryptedTransfersHost() {
  const [started, setStarted] = useState(false);
  useWindowListener(SECRET_TRANSFER_EVENT, () => setStarted(true));
  return started ? <EncryptedTransfers /> : null;
}
