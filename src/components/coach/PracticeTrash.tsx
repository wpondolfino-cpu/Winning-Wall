// src/components/coach/PracticeTrash.tsx
// "Recently deleted": practices deleted in the last 30 days, who deleted
// them, and a Restore button that brings back everything with them
// (blocks, drills, groups, attendance, wins). SQL 229.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";

interface Trashed {
  id: string; practice_id: string; practice_date: string | null; start_time: string | null; roster_ids: string[];
  is_template: boolean; title: string | null; deleted_at: string; deleted_by_name: string | null; blocks: number; wins: number;
}

const btn: React.CSSProperties = { padding: "5px 10px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };

function time12(t: string | null) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
function ago(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? "" : "s"} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export default function PracticeTrash({ rosters, onClose, onRestored }: {
  rosters: { id: string; name: string }[]; onClose: () => void; onRestored: () => void;
}) {
  const [list, setList] = useState<Trashed[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    const { data, error } = await supabase.rpc("practice_trash");
    if (error) { setProblem(/practice_trash|function/i.test(error.message) ? "Run SQL 229 to turn on Recently deleted." : error.message); setList([]); return; }
    setList((data ?? []) as Trashed[]);
  }
  useEffect(() => { load(); }, []);

  async function restore(t: Trashed) {
    setBusy(t.id);
    const { data, error } = await supabase.rpc("restore_practice", { p_trash_id: t.id });
    setBusy(null);
    if (error || data) { setProblem(error?.message ?? String(data)); return; }
    setProblem(null);
    await load();
    onRestored();
  }
  async function purge(t: Trashed) {
    if (!window.confirm("Delete this practice for good? It can't be restored after this.")) return;
    setBusy(t.id);
    await supabase.rpc("purge_deleted_practice", { p_trash_id: t.id });
    setBusy(null);
    load();
  }

  const teams = (ids: string[]) => ids.map(id => rosters.find(r => r.id === id)?.name).filter(Boolean).join(", ");

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.65)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 18, width: "100%", maxWidth: 560, maxHeight: "88vh", overflow: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
          <div style={{ fontSize: 16, fontWeight: 700, flex: 1 }}>🗑 Recently deleted</div>
          <button style={btn} onClick={onClose}>Close</button>
        </div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
          Deleted practices stay here for 30 days. Restore brings back the whole practice: blocks, drills, groups, attendance and wins.
        </div>
        {problem && <div style={{ fontSize: 12, color: "var(--amber-text)", marginBottom: 10 }}>{problem}</div>}
        {list === null ? <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>
          : list.length === 0 ? <div style={{ fontSize: 13, color: "var(--muted)" }}>Nothing deleted in the last 30 days.</div>
          : list.map(t => (
            <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                  {t.is_template ? `Template${t.title ? `: ${t.title}` : ""}`
                    : t.practice_date ? `${new Date(t.practice_date + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}${t.start_time ? ` @ ${time12(t.start_time)}` : ""}` : "Practice"}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                  {[teams(t.roster_ids), `${t.blocks} block${t.blocks === 1 ? "" : "s"}`, t.wins ? `${t.wins} win${t.wins === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                  Deleted {ago(t.deleted_at)}{t.deleted_by_name ? ` by ${t.deleted_by_name}` : ""}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button style={{ ...btn, background: "var(--royal)", borderColor: "var(--royal)", color: "#fff" }} disabled={busy === t.id} onClick={() => restore(t)}>
                  {busy === t.id ? "…" : "Restore"}
                </button>
                <button style={{ ...btn, color: "var(--tx-ff9b9b)" }} disabled={busy === t.id} onClick={() => purge(t)}>Delete for good</button>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}
