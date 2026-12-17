import {
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import type { UiMode } from "./mode";

interface UiModeContextValue {
  mode: UiMode;
  setMode: (mode: UiMode) => void;
}

const UiModeContext = createContext<UiModeContextValue>({
  mode: "sandbox",
  setMode: () => {},
});

export function useUiMode(): UiModeContextValue {
  return useContext(UiModeContext);
}

export function UiModeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<UiMode>("sandbox");

  return (
    <UiModeContext.Provider value={{ mode, setMode }}>
      {children}
    </UiModeContext.Provider>
  );
}
