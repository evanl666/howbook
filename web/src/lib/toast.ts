import * as React from "react";

/** Shows a short line at the bottom of the window. */
export const ToastContext = React.createContext<(text: string) => void>(() => undefined);

export function useToast(): (text: string) => void {
  return React.useContext(ToastContext);
}
