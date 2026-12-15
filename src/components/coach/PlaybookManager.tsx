// src/components/coach/PlaybookManager.tsx
// Coach-facing playbook manager. Mirrors GroupManager.tsx's draft/active/
// archived pattern and visual style, applied to Playbooks instead of
// Workout Groups.

import { supabase } from "../../lib/supabase";
import { useState, useEffect } from "react";
import { getYouTubeId, youTubeEmbedUrl } from "../../lib/youtube";
import VideoClipTag from "../shared/VideoClipTag";
import VideoField from "../shared/VideoField";
import PlayPrintView from "../plays/PlayPrintView";
import PlaylistPlayer from "../plays/PlaylistPlayer";
import RosterShareRows from "../shared/RosterShareRows";
import { getSeasonMode } from "../../lib/seasonMode";
import { getPlaybookViewTime, totalsByPlayer, formatDuration, formatWhen } from "../../lib/playViewTime";
import {
  Playbook, Play, RosterPlayer,
  getPlaybooks, createPlaybook, updatePlaybook, setPlaybookStatus, deletePlaybook,
  getPlaybookPlays, addPlayToPlaybook, removePlayFromPlaybook,
  setPlaybookPlayHidden, savePlaybookLayout, groupBySection, type PlaybookPlay,
  getPlaybookShares, publishPlaybookTo, unassignPlaybookFrom,
  getMyPlays, getRoster,
} from "../../lib/plays";

const STATUS_COLOR: Record<string, { bg: string; color: string; label: string }> = {
  draft:    { bg: "rgba(240,192,64,0.12)",  color: "var(--gold-text)",  label: "📝 Draft"    },
  active:   { bg: "rgba(40,180,80,0.12)",   color: "var(--success-text)",      label: "🌐 Live"     },
  archived: { bg: "rgba(255,255,255,0.06)", color: "var(--muted)", label: "📦 Archived" },
};

const NEW_SECTION = "__new__";
const miniBtn = { background: "none", border: "none", color: "var(--muted)", fontSize: 11, cursor: "pointer", padding: "0 2px" } as const;
const arrowBtn = { background: "none", border: "none", color: "var(--muted)", fontSize: 9, lineHeight: 1, cursor: "pointer", padding: "1px 3px" } as const;

const inputStyle = { width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" as const };


interface Props {
  /** Open a play from inside a playbook. The playbook id comes back too so
   *  the caller can return you to the one you were looking at. */
  onOpenPlay?: (play: Play, playbookId: string) => void;
  /** Re-open this playbook on mount — used when coming back from a play. */
  initialExpandedId?: string | null;
  /** "Make quiz" / "Open quiz": go to the Quizzes page for this playbook. */
  onMakeQuiz?: (playbook: Playbook, existingQuizId: string | null) => void;
}

export default function PlaybookManager({ onOpenPlay, initialExpandedId, onMakeQuiz }: Props = {}) {
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  // The playbook currently being printed, if any. Printing takes over the
  // screen the same way it does for a single play.
  const [printing, setPrinting] = useState<{ plays: Play[]; name: string } | null>(null);
  // "Play all" takes over the screen the same way.
  const [watching, setWatching] = useState<{ plays: Play[]; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newVideoUrl, setNewVideoUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(initialExpandedId ?? null);
  // Each playbook's current play quiz (live first, else a draft), so the
  // button can say "Open quiz" instead of making a second one.
  const [quizFor, setQuizFor] = useState<Record<string, string>>({});

  useEffect(() => {
    load();
    getRoster().then(setRoster).catch(console.error);
  }, []);
  async function load() {
    setLoading(true);
    const list = await getPlaybooks();
    setPlaybooks(list);
    setLoading(false);
    if (!onMakeQuiz || !list.length) return;
    const { data } = await supabase.from("quizzes").select("id, playbook_id, status")
      .in("playbook_id", list.map(p => p.id)).neq("status", "archived");
    const map: Record<string, string> = {};
    for (const q of (data ?? []) as { id: string; playbook_id: string; status: string }[]) {
      if (!map[q.playbook_id] || q.status === "published") map[q.playbook_id] = q.id;
    }
    setQuizFor(map);
  }

  if (printing) {
    const rosterMap: Record<string, RosterPlayer> = Object.fromEntries(roster.map((r) => [r.id, r]));
    return <PlayPrintView plays={printing.plays} playbookName={printing.name} roster={rosterMap} onBack={() => setPrinting(null)} />;
  }
  if (watching) {
    const rosterMap: Record<string, RosterPlayer> = Object.fromEntries(roster.map((r) => [r.id, r]));
    return <PlaylistPlayer title={watching.name} plays={watching.plays} roster={rosterMap} onClose={() => setWatching(null)} />;
  }

  async function createNew() {
    if (!newName.trim()) return;
    setSaving(true);
    try {
      await createPlaybook(newName.trim(), newDesc.trim() || undefined, newVideoUrl.trim() || undefined);
      setNewName(""); setNewDesc(""); setNewVideoUrl(""); setShowForm(false);
      await load();
    } catch (e: any) { alert("Error: " + e.message); }
    finally { setSaving(false); }
  }

  async function publish(id: string) {
    if (!window.confirm("Publish this playbook? It'll become visible to whoever it's assigned to.")) return;
    await setPlaybookStatus(id, "active");
    await load();
  }
  /** Take it back off players so it can be worked on. Distinct from
   *  archiving: unpublish means "I'm coming back to this", archive means
   *  "I'm finished with it". */
  async function unpublish(id: string) {
    if (!window.confirm("Unpublish this playbook? It goes back to draft so you can edit it, and assigned players stop seeing it until you publish again.")) return;
    await setPlaybookStatus(id, "draft");
    await load();
  }
  async function archive(id: string) {
    if (!window.confirm("Archive this playbook? It'll be hidden from assigned players but not deleted.")) return;
    await setPlaybookStatus(id, "archived");
    await load();
  }
  /** Archiving used to be a dead end — this is the way back. */
  async function restoreToDraft(id: string) {
    await setPlaybookStatus(id, "draft");
    await load();
  }
  async function remove(id: string, name: string) {
    if (!window.confirm(`Delete playbook "${name}"? This can't be undone.`)) return;
    await deletePlaybook(id);
    await load();
  }

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: "16px 20px", marginBottom: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--title)", letterSpacing: 1 }}>📋 Playbooks</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>Bundle plays into a playbook, then publish it to specific players</div>
        </div>
        <button onClick={() => setShowForm((s) => !s)}
          style={{ background: showForm ? "var(--surface)" : "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
          {showForm ? "✕ Cancel" : "+ New Playbook"}
        </button>
      </div>

      {showForm && (
        <div style={{ background: "var(--surface)", border: "1px solid rgba(26,63,168,0.3)", borderRadius: 10, padding: 14, marginBottom: 14 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Playbook name (e.g. Baseline out-of-bounds sets)" style={inputStyle} />
            <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Description (optional)" style={inputStyle} />
            <div><VideoField value={newVideoUrl} onChange={setNewVideoUrl} placeholder="🎬 Walkthrough video — YouTube link" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} /></div>
            <div style={{ fontSize: 11, color: "var(--muted)", padding: "8px 10px", background: "rgba(240,192,64,0.06)", borderRadius: 8, border: "1px solid rgba(240,192,64,0.15)" }}>
              📝 Playbooks start as <strong style={{ color: "var(--gold-text)" }}>Draft</strong> — add plays and assign players, then hit <strong style={{ color: "var(--success-text)" }}>Publish</strong>.
            </div>
            <button onClick={createNew} disabled={saving || !newName.trim()}
              style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: 10, fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
              {saving ? "Creating…" : "Create Playbook"}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>Loading…</div>
      ) : playbooks.length === 0 ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>No playbooks yet. Create one above to get started.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {playbooks.map((pb) => {
            const sc = STATUS_COLOR[pb.status] ?? STATUS_COLOR.draft;
            const isOpen = expanded === pb.id;
            return (
              <div key={pb.id} style={{ background: "var(--surface)", border: `1px solid ${pb.status === "active" ? "rgba(40,180,80,0.3)" : "var(--border)"}`, borderRadius: 10, padding: "12px 14px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ flex: "1 1 160px", minWidth: 0, cursor: "pointer" }} onClick={() => setExpanded(isOpen ? null : pb.id)}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 700, fontSize: 14, color: "var(--text)" }}>{pb.name}</span>
                      <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 5, background: sc.bg, color: sc.color }}>{sc.label}</span>
                    </div>
                    {pb.description && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{pb.description}</div>}
                  </div>
                  {/* On a phone these drop under the name instead of running off the card. */}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {onMakeQuiz && (
                      <button onClick={() => onMakeQuiz(pb, quizFor[pb.id] ?? null)}
                        title={quizFor[pb.id] ? "Open this playbook's quiz" : "Make a play quiz from this playbook"}
                        style={{ background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7, padding: "5px 10px", fontSize: 11, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                        📝 {quizFor[pb.id] ? "Open quiz" : "Make quiz"}
                      </button>
                    )}
                    {pb.status === "draft" && (
                      <button onClick={() => publish(pb.id)}
                        style={{ background: "rgba(40,180,80,0.12)", border: "1px solid rgba(40,180,80,0.3)", color: "var(--success-text)", borderRadius: 7, padding: "5px 10px", fontSize: 11, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                        🌐 Publish
                      </button>
                    )}
                    {pb.status === "active" && (
                      <button onClick={() => unpublish(pb.id)} title="Back to draft so you can edit it"
                        style={{ background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7, padding: "5px 10px", fontSize: 11, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                        ↩ Unpublish
                      </button>
                    )}
                    {pb.status === "active" && (
                      <button onClick={() => archive(pb.id)} title="Done with this one — hide it without deleting"
                        style={{ background: "rgba(255,107,107,0.1)", border: "1px solid rgba(255,107,107,0.25)", color: "var(--danger-text)", borderRadius: 7, padding: "5px 10px", fontSize: 11, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                        📦 Archive
                      </button>
                    )}
                    {pb.status === "archived" && (
                      <button onClick={() => restoreToDraft(pb.id)} title="Bring it back as a draft"
                        style={{ background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7, padding: "5px 10px", fontSize: 11, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                        ↩ Restore to draft
                      </button>
                    )}
                    {pb.status !== "active" && (
                      <button onClick={() => remove(pb.id, pb.name)}
                        style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 7, padding: "5px 8px", fontSize: 11, fontFamily: "inherit", cursor: "pointer" }}>
                        🗑
                      </button>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <PlaybookDetail
                    playbook={pb}
                    onChanged={load}
                    onPrint={(plays) => setPrinting({ plays, name: pb.name })}
                    onWatch={(plays) => setWatching({ plays, name: pb.name })}
                    onOpenPlay={onOpenPlay ? (play) => onOpenPlay(play, pb.id) : undefined}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PlaybookDetail({ playbook, onChanged, onPrint, onWatch, onOpenPlay }: {
  playbook: Playbook;
  onChanged: () => void;
  onPrint: (plays: Play[]) => void;
  onWatch: (plays: Play[]) => void;
  onOpenPlay?: (play: Play) => void;
}) {
  const [plays, setPlays] = useState<PlaybookPlay[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [myPlays, setMyPlays] = useState<Play[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  // Filters the add-a-play list as you type: every word typed has to be in
  // the title, in any order, ignoring capitals ("x3 scr" finds "X3 - Screen Inbounder").
  const [addSearch, setAddSearch] = useState("");
  const [shares, setShares] = useState<any[]>([]);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  // Time players have spent on this playbook's plays (SQL 240), and whose is open.
  const [viewTime, setViewTime] = useState<ReturnType<typeof totalsByPlayer>>(new Map());
  const [timeOpenFor, setTimeOpenFor] = useState<string | null>(null);
  const [showAssign, setShowAssign] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [editingVideo, setEditingVideo] = useState(false);
  const [videoDraft, setVideoDraft] = useState(playbook.video_url ?? "");
  const [savingVideo, setSavingVideo] = useState(false);
  // Rename: the name players see on the playbook and at the top of Play all.
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(playbook.name);
  const [descDraft, setDescDraft] = useState(playbook.description ?? "");
  const [savingName, setSavingName] = useState(false);

  async function saveName() {
    const name = nameDraft.trim();
    if (!name) return;
    setSavingName(true);
    try {
      await updatePlaybook(playbook.id, { name, description: descDraft.trim() || null });
      setEditingName(false);
      onChanged();
    } catch (e: any) { alert("Error: " + e.message); }
    finally { setSavingName(false); }
  }

  async function saveVideo() {
    setSavingVideo(true);
    try {
      await updatePlaybook(playbook.id, { video_url: videoDraft.trim() || null });
      setEditingVideo(false);
      onChanged();
    } catch (e: any) { alert("Error: " + e.message); }
    finally { setSavingVideo(false); }
  }

  useEffect(() => { refresh(); }, [playbook.id]);

  async function refresh() {
    const [pp, mp, sh, r] = await Promise.all([
      getPlaybookPlays(playbook.id), getMyPlays(), getPlaybookShares(playbook.id), getRoster(),
    ]);
    setPlays(pp); setMyPlays(mp); setShares(sh); setRoster(r);
    setPicked(new Set(sh.map((s: any) => s.shared_with)));
    getPlaybookViewTime(playbook.id).then((rows) => setViewTime(totalsByPlayer(rows))).catch(() => undefined);
  }

  async function addPlay(playId: string) {
    await addPlayToPlaybook(playbook.id, playId, plays.length);
    setShowAdd(false);
    refresh();
  }
  async function removePlay(playId: string) {
    await removePlayFromPlaybook(playbook.id, playId);
    refresh();
  }

  function togglePick(id: string) {
    setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function saveAssignments() {
    const currentIds = new Set(shares.map((s: any) => s.shared_with));
    const toAdd = [...picked].filter((id) => !currentIds.has(id));
    const toRemove = [...currentIds].filter((id) => !picked.has(id));
    if (toAdd.length) await publishPlaybookTo(playbook.id, toAdd);
    for (const id of toRemove) await unassignPlaybookFrom(playbook.id, id);
    setShowAssign(false);
    refresh();
    onChanged();
  }

  const availablePlays = myPlays.filter((p) => !plays.some((pp) => pp.id === p.id));
  const visiblePlays = plays.filter((p) => !p.hidden);
  const sections = [...new Set(plays.map((p) => p.section).filter((x): x is string => !!x))];

  // ── Organizing ──
  // Every change is shown straight away and saved in the background; if
  // the save fails, the list reloads from the database so it never shows
  // an order that isn't really saved.
  async function commit(next: PlaybookPlay[]) {
    setPlays(next);
    setLayoutError(null);
    try { await savePlaybookLayout(playbook.id, next.map((p) => ({ playId: p.id, section: p.section }))); }
    catch (e: any) { setLayoutError("Couldn't save the new order: " + (e?.message ?? e)); refresh(); }
  }
  /** ▲▼: swap with the neighbour -- or, at the edge of a section, step
   *  across into the next section instead of jumping past its first play. */
  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= plays.length) return;
    const next = plays.slice();
    if ((next[j].section ?? null) !== (next[i].section ?? null)) {
      next[i] = { ...next[i], section: next[j].section };
    } else {
      [next[i], next[j]] = [next[j], next[i]];
    }
    commit(next);
  }
  /** Drag and drop: the dragged play lands just above the one it's dropped
   *  on, joining that play's section. */
  function dropBefore(dragged: string, target: string) {
    const from = plays.findIndex((p) => p.id === dragged);
    if (from < 0) return;
    const moving = plays[from];
    const rest = plays.filter((p) => p.id !== dragged);
    const to = rest.findIndex((p) => p.id === target);
    if (to < 0) return;
    rest.splice(to, 0, { ...moving, section: rest[to].section });
    commit(rest);
  }
  /** Picking a section moves the play to the end of that section (a new
   *  section starts at the bottom of the playbook). */
  function pickSection(playId: string, value: string) {
    let section: string | null = value || null;
    if (value === NEW_SECTION) {
      const name = window.prompt("Name the new section (e.g. Sets, BLOB, 2026)")?.trim();
      if (!name) return;
      section = name.slice(0, 60);
    }
    const moving = plays.find((p) => p.id === playId);
    if (!moving) return;
    const rest = plays.filter((p) => p.id !== playId);
    let at = rest.length;
    if (section) {
      const lastInSection = rest.map((p) => p.section).lastIndexOf(section);
      if (lastInSection >= 0) at = lastInSection + 1;
    }
    rest.splice(at, 0, { ...moving, section });
    commit(rest);
  }
  function renameSection(old: string) {
    const name = window.prompt("Rename section", old)?.trim();
    if (!name || name === old) return;
    commit(plays.map((p) => (p.section === old ? { ...p, section: name.slice(0, 60) } : p)));
  }
  function clearSection(old: string) {
    if (!window.confirm(`Remove the "${old}" heading? Its plays stay in the playbook, just without a heading.`)) return;
    commit(plays.map((p) => (p.section === old ? { ...p, section: null } : p)));
  }
  async function toggleHidden(p: PlaybookPlay) {
    setPlays((list) => list.map((x) => (x.id === p.id ? { ...x, hidden: !p.hidden } : x)));
    try { await setPlaybookPlayHidden(playbook.id, p.id, !p.hidden); }
    catch (e: any) { setLayoutError("Couldn't change that: " + (e?.message ?? e)); refresh(); }
  }

  return (
    <div style={{ marginTop: 12, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
      <div style={{ marginBottom: 14 }}>
        {editingName ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} placeholder="Playbook name" style={inputStyle} autoFocus
              onKeyDown={(e) => { if (e.key === "Enter") saveName(); if (e.key === "Escape") setEditingName(false); }} />
            <input value={descDraft} onChange={(e) => setDescDraft(e.target.value)} placeholder="Description (optional)" style={inputStyle} />
            <div style={{ display: "flex", gap: 6 }}>
              <button onClick={saveName} disabled={savingName || !nameDraft.trim()} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 7, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                {savingName ? "Saving…" : "Save"}
              </button>
              <button onClick={() => setEditingName(false)} style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 7, padding: "6px 12px", fontSize: 12, cursor: "pointer" }}>Cancel</button>
            </div>
          </div>
        ) : (
          <button onClick={() => { setNameDraft(playbook.name); setDescDraft(playbook.description ?? ""); setEditingName(true); }}
            style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" }}>
            ✎ Rename / edit description
          </button>
        )}
      </div>
      <div style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <span style={{ fontSize: 12, color: "var(--muted)" }}>🎬 Walkthrough video</span>
          <button onClick={() => { setVideoDraft(playbook.video_url ?? ""); setEditingVideo((v) => !v); }}
            style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" }}>
            {editingVideo ? "✕ Cancel" : playbook.video_url ? "Edit" : "+ Add video"}
          </button>
        </div>
        {editingVideo ? (
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 0 }}><VideoField value={videoDraft} onChange={setVideoDraft} placeholder="YouTube URL" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} /></div>
            <button onClick={saveVideo} disabled={savingVideo} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 7, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}>
              {savingVideo ? "Saving…" : "Save"}
            </button>
          </div>
        ) : getYouTubeId(playbook.video_url) ? (<>
          <div style={{ position: "relative", paddingTop: "56.25%", background: "#000", borderRadius: 10, overflow: "hidden" }}>
            <iframe src={youTubeEmbedUrl(playbook.video_url)} title={playbook.name}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen
              style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", border: "none" }} />
          </div>
          <VideoClipTag url={playbook.video_url} />
        </>) : (
          <div style={{ fontSize: 12, color: "var(--muted)" }}>No video added yet.</div>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6, gap: 6, flexWrap: "wrap" }}>
        <div style={{ fontSize: 12, color: "var(--muted)" }}>Plays in this playbook</div>
        {visiblePlays.length > 0 && (
          <div style={{ display: "flex", gap: 6 }}>
            <button onClick={() => onWatch(visiblePlays)} style={{ background: "var(--royal)", border: "none", color: "#fff", borderRadius: 6, padding: "3px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
              ▶ Play all
            </button>
            <button onClick={() => onPrint(visiblePlays)} style={{ background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 6, padding: "3px 9px", fontSize: 11, cursor: "pointer" }}>
              🖨️ Print / export
            </button>
          </div>
        )}
      </div>
      {plays.length > 1 && (
        <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
          Drag a play (or use ▲▼) to reorder. 👁 hides a play from players until you're ready. Pick a section to group plays under a heading.
        </div>
      )}
      {layoutError && <div style={{ fontSize: 12, color: "var(--danger-text)", marginBottom: 6 }}>{layoutError}</div>}
      {(() => {
        let n = 0;
        return groupBySection(plays).map((g, gi) => (
          <div key={`${g.section ?? ""}-${gi}`} style={{ marginBottom: 4 }}>
            {g.section && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "10px 0 2px" }}>
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: "var(--gold-text)" }}>{g.section}</span>
                <button onClick={() => renameSection(g.section!)} title="Rename this section" style={miniBtn}>✎</button>
                <button onClick={() => clearSection(g.section!)} title="Remove this heading (the plays stay)" style={miniBtn}>✕</button>
              </div>
            )}
            {g.plays.map((p) => {
              const i = plays.indexOf(p);
              n += 1;
              return (
                <div key={p.id}
                  draggable
                  onDragStart={() => setDragId(p.id)}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={(e) => { if (dragId && dragId !== p.id) e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); if (dragId) dropBefore(dragId, p.id); setDragId(null); }}
                  style={{ display: "flex", alignItems: "center", gap: 6, rowGap: 4, flexWrap: "wrap", padding: "6px 0", fontSize: 13, color: "var(--text)",
                    borderTop: "1px solid var(--border)", opacity: dragId === p.id ? 0.4 : 1 }}>
                  <span title="Drag to reorder" style={{ cursor: "grab", color: "var(--muted)", fontSize: 13, userSelect: "none" }}>⋮⋮</span>
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    <button onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" style={arrowBtn}>▲</button>
                    <button onClick={() => move(i, 1)} disabled={i === plays.length - 1} aria-label="Move down" style={arrowBtn}>▼</button>
                  </div>
                  <span style={{ width: 18, fontSize: 11, color: "var(--muted)", textAlign: "right" }}>{p.hidden ? "–" : n}</span>
                  {/* The name gets the room; on a phone the controls drop to a line of their own. */}
                  <div style={{ flex: "1 1 170px", minWidth: 0, opacity: p.hidden ? 0.5 : 1, overflowWrap: "anywhere" }}>
                    {onOpenPlay ? (
                      // Checking a play is the thing you most want to do while building
                      // a playbook, so the title opens it rather than being dead text.
                      <button onClick={() => onOpenPlay(p)} style={{ background: "none", border: "none", padding: 0, textAlign: "left", font: "inherit", fontSize: 13, color: "var(--text)", cursor: "pointer", textDecoration: p.hidden ? "line-through" : "underline", textDecorationColor: "var(--border)", textUnderlineOffset: 3 }}>
                        {p.title}
                      </button>
                    ) : (
                      <span style={{ textDecoration: p.hidden ? "line-through" : "none" }}>{p.title}</span>
                    )}
                    {p.hidden && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: "var(--gold-text)", border: "1px solid var(--gold)", borderRadius: 5, padding: "0 5px" }}>HIDDEN</span>}
                    {!p.hidden && shares.length > 0 && (() => {
                      // The team's time on this play, and who it's assigned to that hasn't opened it.
                      let secs = 0, notOpened = 0;
                      for (const s of shares) {
                        const t = viewTime.get(s.shared_with)?.byPlay.get(p.id);
                        secs += t?.seconds ?? 0;
                        if (!t || !t.opens) notOpened += 1;
                      }
                      return (
                        <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 1 }}>
                          {secs ? `team ${formatDuration(secs)} · ` : ""}
                          {notOpened === 0 ? "everyone's opened it" : `${notOpened} haven't opened it`}
                        </div>
                      );
                    })()}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
                  <select value={p.section ?? ""} onChange={(e) => pickSection(p.id, e.target.value)} title="Section"
                    style={{ maxWidth: 110, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--muted)", fontSize: 11, padding: "3px 4px", fontFamily: "inherit" }}>
                    <option value="">No section</option>
                    {sections.map((sec) => <option key={sec} value={sec}>{sec}</option>)}
                    <option value={NEW_SECTION}>+ New section…</option>
                  </select>
                  <button onClick={() => toggleHidden(p)} title={p.hidden ? "Hidden from players — tap to show" : "Visible to players — tap to hide"}
                    aria-label={p.hidden ? "Show to players" : "Hide from players"}
                    style={{ background: "none", border: "1px solid var(--border)", borderRadius: 6, padding: "2px 6px", fontSize: 13, cursor: "pointer", opacity: p.hidden ? 0.55 : 1 }}>
                    {p.hidden ? "🙈" : "👁"}
                  </button>
                  <button onClick={() => removePlay(p.id)} style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" }}>Remove</button>
                  </div>
                </div>
              );
            })}
          </div>
        ));
      })()}
      {plays.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)" }}>No plays added yet.</div>}

      <button onClick={() => { setShowAdd((v) => !v); setAddSearch(""); }} style={{ marginTop: 8, background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7, padding: "5px 10px", fontSize: 12, cursor: "pointer" }}>
        {showAdd ? "✕ Cancel" : "+ Add a play"}
      </button>
      {showAdd && (() => {
        const words = addSearch.toLowerCase().split(/\s+/).filter(Boolean);
        const shown = availablePlays.filter((p) => words.every((w) => (p.title ?? "").toLowerCase().includes(w)));
        return (
        <div style={{ marginTop: 6 }}>
          {availablePlays.length > 0 && (
            <div style={{ position: "relative", marginBottom: 6 }}>
              <input autoFocus value={addSearch} onChange={(e) => setAddSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setAddSearch(""); if (e.key === "Enter" && shown.length === 1) { addPlay(shown[0].id); setAddSearch(""); } }}
                placeholder={`Search ${availablePlays.length} play${availablePlays.length === 1 ? "" : "s"}…`}
                style={{ width: "100%", boxSizing: "border-box", padding: "7px 30px 7px 9px", fontSize: 13, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit" }} />
              {addSearch && (
                <button type="button" onClick={() => setAddSearch("")} title="Clear"
                  style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13 }}>✕</button>
              )}
            </div>
          )}
          {shown.map((p) => (
            <button key={p.id} onClick={() => addPlay(p.id)} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 8px", fontSize: 12, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", marginBottom: 4, cursor: "pointer" }}>
              {p.title}
            </button>
          ))}
          {availablePlays.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)" }}>No more of your plays to add.</div>}
          {availablePlays.length > 0 && shown.length === 0 && (
            <div style={{ fontSize: 12, color: "var(--muted)" }}>No plays match "{addSearch.trim()}".</div>
          )}
        </div>
        );
      })()}

      <div style={{ fontSize: 12, color: "var(--muted)", margin: "14px 0 6px" }}>Assigned to</div>
      {shares.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)" }}>Not assigned to anyone yet.</div>}
      {playbook.status !== "active" && shares.length > 0 && (
        // Assigning while it's a draft looks like a finished action, and the
        // only hint otherwise was buried in the Publish confirmation.
        <div style={{ fontSize: 11.5, color: "var(--gold-text)", marginBottom: 4 }}>
          {playbook.status === "draft"
            ? "They can't see it yet — publish to make it visible."
            : "They can't see it — this playbook is archived."}
        </div>
      )}
      {shares.length > 0 && (
        <div style={{ fontSize: 10.5, color: "var(--muted)", padding: "2px 0" }}>Time on these plays · tap a player for each play</div>
      )}
      {[...shares].sort((a: any, b: any) => (viewTime.get(b.shared_with)?.seconds ?? 0) - (viewTime.get(a.shared_with)?.seconds ?? 0)).map((s: any) => {
        const t = viewTime.get(s.shared_with);
        const open = timeOpenFor === s.shared_with;
        return (
          <div key={s.id} style={{ fontSize: 12, color: "var(--text)", padding: "3px 0", borderTop: "1px solid var(--border)" }}>
            <button type="button" onClick={() => setTimeOpenFor(open ? null : s.shared_with)}
              style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "0 10px", width: "100%", background: "none", border: "none", padding: 0, textAlign: "left", font: "inherit", fontSize: 12, color: "var(--text)", cursor: "pointer" }}>
              <span style={{ flex: "1 1 150px", minWidth: 0 }}>{open ? "▾" : "▸"} {s.profiles?.name ?? "Player"} <span style={{ color: "var(--muted)" }}>{s.viewed_at ? "· viewed" : "· not viewed yet"}</span></span>
              <span style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>
                {t?.seconds ? <b style={{ color: "var(--text)", fontWeight: 600 }}>{formatDuration(t.seconds)}</b> : "no time yet"}
                {t?.opens ? ` · ${t.opens} open${t.opens === 1 ? "" : "s"}` : ""}
                {t?.last ? ` · ${formatWhen(t.last)}` : ""}
              </span>
            </button>
            {open && (
              <div style={{ padding: "3px 0 4px 12px" }}>
                {plays.filter((p) => !p.hidden).map((p) => {
                  const pt = t?.byPlay.get(p.id);
                  return (
                    <div key={p.id} style={{ display: "flex", flexWrap: "wrap", gap: "0 10px", fontSize: 11.5, color: "var(--muted)", padding: "1px 0" }}>
                      <span style={{ flex: "1 1 140px", minWidth: 0, color: "var(--text)" }}>{p.title}</span>
                      <span style={{ whiteSpace: "nowrap" }}>{pt?.seconds ? formatDuration(pt.seconds) : "not opened"}{pt?.opens ? ` · ${pt.opens} open${pt.opens === 1 ? "" : "s"}` : ""}{pt?.last ? ` · ${formatWhen(pt.last)}` : ""}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <button onClick={() => setShowAssign((v) => !v)} style={{ marginTop: 8, background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7, padding: "5px 10px", fontSize: 12, cursor: "pointer" }}>
        {showAssign ? "✕ Cancel" : "Manage assignments"}
      </button>
      {showAssign && (
        <div style={{ marginTop: 6 }}>
          {/* Team rows tick and untick the checkboxes below rather than
              saving — this picker stages its changes behind Save. */}
          <RosterShareRows
            sharedWithIds={[...picked]}
            onAdd={(ids) => setPicked((prev) => { const next = new Set(prev); ids.forEach((id) => next.add(id)); return next; })}
            onRemove={(ids) => setPicked((prev) => { const next = new Set(prev); ids.forEach((id) => next.delete(id)); return next; })}
          />
          {(() => {
            // In season, a playbook goes to players on a team. Someone on no
            // roster (cut, moved on, still in tryouts) isn't offered -- unless
            // they already have it, so it can still be taken back.
            const inSeason = getSeasonMode() === "inseason";
            const onTeam = (r: typeof roster[number]) => !!r.home_roster_id || (r.extra_roster_ids ?? []).length > 0;
            const shown = inSeason ? roster.filter((r) => onTeam(r) || picked.has(r.id)) : roster;
            const hiddenCount = roster.length - shown.length;
            return (
              <>
                {shown.map((r) => (
                  <label key={r.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0", fontSize: 12, color: "var(--text)" }}>
                    <input type="checkbox" checked={picked.has(r.id)} onChange={() => togglePick(r.id)} />
                    {r.name}{r.jersey != null ? ` (#${r.jersey})` : ""}
                    {inSeason && !onTeam(r) && <span style={{ fontSize: 11, color: "var(--muted)" }}>· not on a team — untick to take it back</span>}
                  </label>
                ))}
                {hiddenCount > 0 && (
                  <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>
                    {hiddenCount} player{hiddenCount === 1 ? "" : "s"} not on a team {hiddenCount === 1 ? "isn't" : "aren't"} listed in season.
                  </div>
                )}
              </>
            );
          })()}
          <button onClick={saveAssignments} style={{ marginTop: 8, background: "var(--royal)", color: "#fff", border: "none", borderRadius: 7, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
            Save assignments
          </button>
        </div>
      )}
    </div>
  );
}
