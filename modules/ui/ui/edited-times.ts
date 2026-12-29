"use client";
import { useSubscription } from "./effects";

const views = new Set<object>();
const listeners = new Set<() => void>();
export const editedTimesShown = () => views.size > 0;
export function onEditedTimes(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function showEditedTimes() {
  const view = {};
  views.add(view);
  for (const listener of listeners) listener();
  return () => {
    views.delete(view);
  };
}
export function useEditedTimes(active = true) {
  useSubscription(() => (active ? showEditedTimes() : () => {}), [active]);
}
