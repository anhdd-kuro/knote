// An open dialog marks the page around it with aria-hidden – down to the
// single blocks as soon as anything in the editor is an aria-live region (a
// chart, a drawing being edited). ProseMirror took these marks for edits and
// drew every block between the first and the last marked one anew: the dialog
// a block had just opened (a meeting's settings on a phone) was gone with it.
import { Plugin } from "@tiptap/pm/state";

const MARKS = ["aria-hidden", "data-aria-hidden"];
type Observer = { registerMutation: (mutation: MutationRecord, added: Node[]) => { from: number; to: number; typeOver?: boolean } | null | undefined };

export const dialogMarksPlugin = () =>
  new Plugin({
    view: (view) => {
      const observed: typeof view & { domObserver?: Observer } = view;
      const observer = observed.domObserver;
      if (!observer) return {};
      const register = observer.registerMutation;
      observer.registerMutation = (mutation, added) => (mutation.type === "attributes" && MARKS.includes(mutation.attributeName ?? "") ? null : register.call(observer, mutation, added));
      return { destroy: () => { observer.registerMutation = register; } };
    },
  });
