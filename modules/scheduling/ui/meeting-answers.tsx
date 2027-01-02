"use client";
// What an invited person answers (#953), in the app (meeting-view.tsx) and
// through the link of an invitation by e-mail (invitation-answer.tsx): coming
// or not, and a vote on each proposed time of a poll.
import { useRef } from "react";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { putBack, Select } from "@/modules/ui/ui/select";
import { useT } from "@/modules/i18n/ui/i18n";
import type { Response as MeetingResponse } from "@/modules/calls/meetings";
import { VOTES, type Vote } from "@/modules/shared/meeting-rules";

export const ANSWERS = ["accepted", "tentative", "declined"] as const satisfies readonly MeetingResponse[];

export function answerText(t: ReturnType<typeof useT>, answer: (typeof ANSWERS)[number]) {
  return answer === "accepted" ? t("Zusagen", "Accept") : answer === "tentative" ? t("Vielleicht", "Maybe") : t("Absagen", "Decline");
}

const voteText = (t: ReturnType<typeof useT>, vote: Vote) => (vote === "yes" ? t("Ja", "Yes") : vote === "maybe" ? t("Vielleicht", "Maybe") : t("Nein", "No"));

export function VoteSelect({ time, value, onChange }: { time: string; value: string | null; onChange: (vote: string) => Promise<boolean> }) {
  const t = useT();
  const saved = useLiveRef(value ?? "");
  const latest = useRef(0);
  return (
    <Select
      className="input"
      aria-label={t(`Deine Stimme: ${time}`, `Your vote: ${time}`)}
      value={value ?? ""}
      onChange={async (event) => {
        const select = event.currentTarget;
        const request = ++latest.current;
        const accepted = await onChange(select.value);
        if (!accepted && request === latest.current && saved.current !== null) putBack(select, saved.current);
      }}
    >
      <option value="" disabled>
        –
      </option>
      {VOTES.map((vote) => (
        <option key={vote} value={vote}>
          {voteText(t, vote)}
        </option>
      ))}
    </Select>
  );
}
