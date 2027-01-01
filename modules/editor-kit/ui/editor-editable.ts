"use client";
// Whether the editor around a React node view is editable – live.
import { useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { onEditableChange } from "@/modules/document-model/editable-change";

export { onEditableChange };

export function useEditorEditable(editor: Editor): boolean {
  return useSyncExternalStore(
    (notify) => onEditableChange(editor, notify),
    () => editor.isEditable,
    () => editor.isEditable,
  );
}

// Typing and clicks inside the node view belong to its controls, not the
// editor; only a drag that starts at the block's handle (data-drag-handle)
// goes to the editor, which moves the block.
export function nodeViewStopsEvent(event: Event): boolean {
  return !(event.type === "dragstart" && event.target instanceof HTMLElement && event.target.dataset.dragHandle !== undefined);
}
