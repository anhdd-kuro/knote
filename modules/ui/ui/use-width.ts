"use client";
import { useResizeMeasure } from "./observer-effects";
import { useRef, useState } from "react";

// The inner width of a box, kept up to date: charts draw themselves at it, so
// their text stays crisp and as large as the rest. 0 until it is measured.
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useResizeMeasure(ref, (element) => setWidth(element.clientWidth));
  return [ref, width] as const;
}
