import * as React from "react";

/** A button on a toast, such as Undo. */
export interface ToastAction {
  label: string;
  run: () => void;
}

/** Shows a short line at the bottom of the window, optionally with one button (e.g. Undo). */
export type Show = (text: string, action?: ToastAction) => void;

export const ToastContext = React.createContext<Show>(() => undefined);

export function useToast(): Show {
  return React.useContext(ToastContext);
}
