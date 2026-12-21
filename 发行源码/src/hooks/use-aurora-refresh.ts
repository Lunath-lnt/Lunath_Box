import { useEffect, useState } from "react";
import {
  AURORA_REFRESH_EVENT,
  AURORA_REFRESH_STORAGE_KEY,
  readAuroraRefreshMs,
  sanitizeAuroraRefreshMs,
} from "@/lib/aurora-refresh";

export function useAuroraRefreshInterval(): number {
  const [intervalMs, setIntervalMs] = useState(readAuroraRefreshMs);

  useEffect(() => {
    const sync = (event?: Event) => {
      if (event instanceof CustomEvent) {
        setIntervalMs(sanitizeAuroraRefreshMs(event.detail));
        return;
      }
      setIntervalMs(readAuroraRefreshMs());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === AURORA_REFRESH_STORAGE_KEY) sync();
    };
    window.addEventListener(AURORA_REFRESH_EVENT, sync);
    window.addEventListener("storage", onStorage);
    sync();
    return () => {
      window.removeEventListener(AURORA_REFRESH_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return intervalMs;
}
