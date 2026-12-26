// src/components/quizzes/MyFilmStudy.tsx
// A player's own film study this week: time on plays plus Quiz myself
// (SQL 240). Shows nothing until there's some, and nothing before SQL 240.
// Only their own time -- the database gives a player nobody else's.

import { useEffect, useState } from "react";
import { getMyStudyThisWeek, formatDuration } from "../../lib/playViewTime";
import { supabase } from "../../lib/supabase";

export default function MyFilmStudy({ compact = false }: { compact?: boolean }) {
  const [t, setT] = useState<{ seconds: number; playSeconds: number; quizSeconds: number; filmSeconds: number } | null>(null);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const id = data.session?.user?.id;
      if (id) getMyStudyThisWeek(id).then(setT).catch(() => undefined);
    }).catch(() => undefined);
  }, []);
  if (!t || !t.seconds) return null;
  const parts = [
    t.playSeconds ? `${formatDuration(t.playSeconds)} on plays` : "",
    t.quizSeconds ? `${formatDuration(t.quizSeconds)} quizzing yourself` : "",
    t.filmSeconds ? `${formatDuration(t.filmSeconds)} of game film` : "",
  ].filter(Boolean).join(" · ");
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10, padding: compact ? "7px 11px" : "10px 13px", marginBottom: 10,
      borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface2)",
    }}>
      <span style={{ fontSize: compact ? 16 : 20 }} aria-hidden="true">🎬</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: compact ? 13 : 14, fontWeight: 700 }}>This week: {formatDuration(t.seconds)} of film study</div>
        {parts && <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{parts}</div>}
      </div>
    </div>
  );
}
