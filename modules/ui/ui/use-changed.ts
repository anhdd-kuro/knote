"use client";
// Whether a form holds something else than it opened with: the `dirty` of a
// Modal whose fields live in state. `opening`: a change of it starts anew (a
// dialog that stays mounted while closed, another entry in the same form).
import { useState } from "react";

export function useChanged<Value, Key>(value: Value, opening?: Key): boolean {
  const now = JSON.stringify(value);
  const [start, setStart] = useState({ opening, now });
  if (start.opening !== opening) {
    setStart({ opening, now });
    return false;
  }
  return now !== start.now;
}
