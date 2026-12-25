"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { AuthStatus } from "@/lib/types";
import { AuthScreen } from "./AuthScreen";

export function UnlockScreen({ onUnlock }: { onUnlock: () => void }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);

  useEffect(() => {
    let live = true;
    api
      .authStatus()
      .then((s) => {
        if (live) setStatus(s);
      })
      .catch(() => {
        if (live) {
          setStatus({
            mode: "api-key",
            locked: true,
            authed: false,
            user: null,
            canEnableMultiUser: false,
          });
        }
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (status?.authed) onUnlock();
  }, [status?.authed, onUnlock]);

  if (!status) {
    return (
      <div className="flex min-h-[80vh] items-center justify-center px-4">
        <p className="text-sm text-zinc-500">Loading…</p>
      </div>
    );
  }
  if (status.authed) return null;
  return <AuthScreen status={status} onAuthenticated={onUnlock} />;
}
