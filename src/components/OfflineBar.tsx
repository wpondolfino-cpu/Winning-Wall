// src/components/OfflineBar.tsx
// A thin bar under the top of the app while there's no connection, and
// while changes made offline are still on their way. Shows nothing online
// with nothing waiting.

import { useEffect, useState } from "react";
import { onOfflineStatus, type OfflineStatus } from "../lib/offlineFetch";

export default function OfflineBar() {
  const [s, setS] = useState<OfflineStatus>({ offline: false, pending: 0 });
  useEffect(() => onOfflineStatus(setS), []);
  if (!s.offline && !s.pending) return null;
  const text = s.offline
    ? `Offline — showing what's saved on this device. ${s.pending ? `${s.pending} change${s.pending === 1 ? "" : "s"} will send` : "Changes will send"} when you're back online.`
    : `Back online — sending ${s.pending} saved change${s.pending === 1 ? "" : "s"}…`;
  return (
    <div role="status" style={{
      background: s.offline ? "#4a4f5c" : "#2f6e56", color: "#fff", fontSize: 12.5, lineHeight: 1.4,
      padding: "6px 14px", display: "flex", alignItems: "center", gap: 8, flexShrink: 0,
    }}>
      <span aria-hidden="true">{s.offline ? "📴" : "🔄"}</span>
      <span>{text}</span>
    </div>
  );
}
