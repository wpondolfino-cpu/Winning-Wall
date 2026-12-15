// src/components/plays/PlayViewer.tsx
// Mobile-optimized viewer (player primary use). Browses "My plays",
// "Shared with me", and "My playbooks", then plays back a single play
// frame-by-frame. No drawing tools live here — see PlayEditor for that.

import { useState, useEffect, useRef, lazy, Suspense, Component, type ComponentType, type ReactNode, useMemo } from "react";
import { supabase } from "../../lib/supabase";
import { getProfile } from "../../lib/auth";
import PlayCanvas, { CANVAS_W, CANVAS_H } from "./PlayCanvas";
import PlayPrintView from "./PlayPrintView";
import PlaylistPlayer from "./PlaylistPlayer";
import StepNote from "./StepNote";
import { useIsMobile } from "../../hooks/useIsMobile";
import PlayerQuizList from "../quizzes/PlayerQuizList";
import PlayCategoryManagerModal from "./PlayCategoryManagerModal";
import RosterShareRows from "../shared/RosterShareRows";
import { PlayCategory, getPlayCategories } from "../../lib/playCategories";
import { getYouTubeId, youTubeEmbedUrl } from "../../lib/youtube";
import VideoClipTag from "../shared/VideoClipTag";
import {
  Play, RosterPlayer, getMyPlays, getPlaysSharedWithMe, getMyAssignedPlaybooks,
  getPlaybookPlays, getPlayShares, revokePlayShare, markPlayViewed, markPlaybookViewed,
  forkPlay, getRoster, Playbook, deletePlay, getStaff, sharePlay, PlayShareTarget,
  getMyForkOrigins, adoptSharedPlaybook, dismissPlayShare, dismissPlaybookShare, type ForkRecord,
  playToExportPayload, importPlayFromExportPayload, PLAY_EXPORT_SCHEMA_VERSION,
  stepButtonText, playCrop, groupBySection, type PlaybookPlay,
} from "../../lib/plays";
import { embedJsonInPdf, extractJsonFromPdf, drawSimpleCoverPage, svgElementToPngBytes } from "../../lib/pdfDataExport";
import NewInSharedLibrary from "../library/NewInSharedLibrary";
import AddToSharedLibrary from "../library/AddToSharedLibrary";
import MyFilmStudy from "../quizzes/MyFilmStudy";
import { usePlayViewTimer, getSharedPlayViewTime, totalsByPlayer, formatDuration, formatWhen } from "../../lib/playViewTime";

// Lazy-loaded: three.js is a large dependency, and most people watching a
// play never open the 3D view — this keeps it out of everyone's initial
// page load and only fetches it the first time "Watch in 3D" is clicked.
// Typed explicitly (rather than relying on lazy()'s inference through the
// dynamic import) since that inference wasn't resolving Play3DViewer's
// actual props correctly.
const Play3DViewer = lazy(() => import("./Play3DViewer")) as unknown as ComponentType<{
  play: Play;
  roster: Record<string, RosterPlayer>;
  onBack: () => void;
  selfOverride?: { playerId: string; avatarUrl: string | null } | null;
}>;

interface Props {
  currentUserRole?: "player" | "coach" | "admin";
  onEdit?: (play: Play) => void;
  onCreateNew?: () => void;
  /** Open straight into this play — used when arriving from a playbook. */
  initialPlay?: Play | null;
  /** Fired when the play we were sent to is closed, so the caller can put
   *  you back where you came from rather than the plays list. */
  onExitInitialPlay?: () => void;
}

type Tab = "mine" | "shared" | "playbooks" | "staff";

/** A play shared with me, with the share row and sharer's name attached. */
type SharedPlay = Play & { share_id: string; shared_by: string; shared_by_name: string | null; shared_by_role: string | null; dismissed_at: string | null };

// Catches any runtime error inside the 3D viewer and shows it directly,
// instead of an unexplained blank/wrong screen if something in there throws.
const STALE_CHUNK_RELOAD_KEY = "ww_3d_stale_chunk_reload";

function isStaleChunkError(message: string): boolean {
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(message || "");
}

class ThreeDErrorBoundary extends Component<{ children: ReactNode; onBack: () => void }, { error: Error | null }> {
  constructor(props: { children: ReactNode; onBack: () => void }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: any) {
    console.error("3D viewer crashed:", error, info);
    // A stale chunk means the page was open from before a newer deploy
    // replaced this file's build output — the fix is just a fresh page
    // load, not a real error. Reload once automatically; the sessionStorage
    // flag survives that reload, so if the same error comes right back
    // we know reloading didn't help and fall through to the real error
    // message instead of looping forever.
    if (isStaleChunkError(error.message) && !sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)) {
      sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, "1");
      window.location.reload();
    }
  }
  render() {
    if (this.state.error) {
      if (isStaleChunkError(this.state.error.message) && !sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)) {
        // componentDidCatch already kicked off the reload — this only shows
        // for the brief moment before the browser actually navigates.
        return (
          <div style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>
            Updating to the latest version…
          </div>
        );
      }
      return (
        <div style={{ padding: 20 }}>
          <button onClick={this.props.onBack} style={{ padding: "8px 14px", marginBottom: 12 }}>← Back to 2D</button>
          <p style={{ color: "#ff7b7b", fontSize: 13 }}>The 3D view hit an error: {this.state.error.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}


function filterPlays<T extends { title: string; tags: string[] }>(plays: T[], search: string): T[] {
  const q = search.trim().toLowerCase();
  if (!q) return plays;
  return plays.filter((p) => p.title.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q)));
}

export default function PlayViewer({ currentUserRole, onEdit, onCreateNew, initialPlay, onExitInitialPlay }: Props) {
  const [tab, setTab] = useState<Tab>("mine");
  // A player is given things; a coach is offered them. That difference is
  // what splits the tabs and what decides whether the take/decline
  // controls appear at all.
  const isPlayer = currentUserRole !== "coach" && currentUserRole !== "admin";
  const fromCoach = (p: SharedPlay) => p.shared_by_role === "coach" || p.shared_by_role === "admin";
  const [myPlays, setMyPlays] = useState<Play[]>([]);
  const [sharedPlays, setSharedPlays] = useState<SharedPlay[]>([]);
  // Originals I already have a copy of, keyed by the original's id.
  const [forkOrigins, setForkOrigins] = useState<Map<string, ForkRecord>>(new Map());
  const [adopting, setAdopting] = useState<string | null>(null);
  const [playbooks, setPlaybooks] = useState<(Playbook & { share_id: string; viewed_at: string | null; dismissed_at: string | null })[]>([]);
  const [openPlay, setOpenPlay] = useState<Play | null>(null);
  const [openIn3D, setOpenIn3D] = useState(false);
  const [sharePopupPlay, setSharePopupPlay] = useState<Play | null>(null);
  const [openShareId, setOpenShareId] = useState<string | null>(null);
  const [openPlaybook, setOpenPlaybook] = useState<{ pb: Playbook & { share_id: string }; plays: PlaybookPlay[] } | null>(null);
  // "Play all" for the open playbook.
  const [watchingPlaybook, setWatchingPlaybook] = useState(false);
  // A player's time on the play they have open (coaches see it, SQL 240).
  // Inside a playbook it's filed under that playbook.
  usePlayViewTimer(openPlay?.id ?? null, openPlay && openPlaybook ? openPlaybook.pb.id : null, isPlayer && !!openPlay && !watchingPlaybook);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [toast, setToast] = useState("");

  const [printPlays, setPrintPlays] = useState<{ plays: Play[]; playbookName?: string } | null>(null);
  const [exportingPlay, setExportingPlay] = useState<Play | null>(null);
  const [search, setSearch] = useState("");

  // Coach/admin only — a category-and-tag browse layout on top of "My
  // plays", same pattern as the Drill Library. Players keep the plain
  // title/tag search above untouched.
  const [playCategories, setPlayCategories] = useState<PlayCategory[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const isStaff = currentUserRole === "coach" || currentUserRole === "admin";
  const isHeadCoach = currentUserRole === "admin";
  const [staffPlays, setStaffPlays] = useState<(Play & { author: string })[]>([]);

  useEffect(() => { if (initialPlay) setOpenPlay(initialPlay); }, [initialPlay]);

  useEffect(() => {
    load();
    getRoster().then(setRoster).catch(console.error);
    getMyForkOrigins().then(setForkOrigins).catch(console.error);
    if (isStaff) getPlayCategories().then(setPlayCategories).catch(console.error);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function load() {
    const [mine, shared, pbs] = await Promise.all([getMyPlays(), getPlaysSharedWithMe(), getMyAssignedPlaybooks()]);
    setMyPlays(mine); setSharedPlays(shared); setPlaybooks(pbs);
    if (isHeadCoach) loadStaffPlays().catch(console.error);
  }

  /** Head coaches: every play the program's other coaches have drawn, view
   *  only (migration 197). Editing stays with whoever drew it. */
  async function loadStaffPlays() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase.from("plays").select("*").neq("created_by", user.id).order("updated_at", { ascending: false });
    // Drill diagrams (readable by the whole program) belong in the Drill Library.
    const rows = ((data ?? []) as Play[]).filter(p => p.kind !== "drill");
    const ids = [...new Set(rows.map((p: any) => p.created_by).filter(Boolean))] as string[];
    const { data: profs } = ids.length ? await supabase.from("profiles").select("id,name").in("id", ids) : { data: [] as any[] };
    const names = new Map(((profs ?? []) as any[]).map(p => [p.id, p.name as string]));
    setStaffPlays(rows.map((p: any) => ({ ...p, author: names.get(p.created_by) ?? "Another coach" })));
  }

  function showToast(msg: string) { setToast(msg); setTimeout(() => setToast(""), 3000); }

  async function openSharedPlay(p: Play & { share_id: string }) {
    setOpenPlay(p);
    setOpenShareId(p.share_id);
    markPlayViewed(p.share_id);
  }

  async function openPlaybookDetail(pb: Playbook & { share_id: string; viewed_at: string | null }) {
    const plays = await getPlaybookPlays(pb.id);
    setOpenPlaybook({ pb, plays });
    if (!pb.viewed_at) markPlaybookViewed(pb.share_id);
  }

  /** Take a copy of a shared play without a detour through the editor. */
  async function adoptPlay(p: Play) {
    setAdopting(p.id);
    try {
      await forkPlay(p);
      await load();
      setForkOrigins(await getMyForkOrigins());
      showToast(`Added “${p.title}” to My plays`);
    } catch (e: any) { showToast("Error: " + e.message); }
    finally { setAdopting(null); }
  }

  async function adoptPlaybook(pb: Playbook & { share_id: string }) {
    setAdopting(pb.id);
    try {
      const plays = await getPlaybookPlays(pb.id);
      const { copied, reused } = await adoptSharedPlaybook(pb.name, plays, pb.description ?? undefined, pb.video_url ?? undefined);
      await load();
      setForkOrigins(await getMyForkOrigins());
      showToast(reused
        ? `Added “${pb.name}” — ${copied} new, ${reused} you already had`
        : `Added “${pb.name}” to Playbooks`);
    } catch (e: any) { showToast("Error: " + e.message); }
    finally { setAdopting(null); }
  }

  async function setPlayDismissed(p: SharedPlay, dismissed: boolean) {
    try {
      await dismissPlayShare(p.share_id, dismissed);
      await load();
      showToast(dismissed ? `Set aside “${p.title}”` : `Restored “${p.title}”`);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  async function setPlaybookDismissed(pb: Playbook & { share_id: string }, dismissed: boolean) {
    try {
      await dismissPlaybookShare(pb.share_id, dismissed);
      await load();
      showToast(dismissed ? `Set aside “${pb.name}”` : `Restored “${pb.name}”`);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  /** A dismissed play comes back when the sharer edits the original —
   *  "you passed on this, but it's different now" is worth knowing. */
  function changedSinceDismissed(p: SharedPlay): boolean {
    return !!p.dismissed_at && p.updated_at > p.dismissed_at;
  }

  /** Null when I haven't copied this one; otherwise whether the sharer has
   *  touched the original since I did. */
  function adoptedState(p: Play): { updated: boolean } | null {
    const rec = forkOrigins.get(p.id);
    if (!rec) return null;
    return { updated: p.updated_at > rec.copiedAt };
  }

  async function handleFork(p: Play) {
    try {
      const copy = await forkPlay(p);
      showToast("Duplicated to My Plays");
      await load();
      onEdit?.(copy);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  async function handleExportReimportable(p: Play, stepPngs?: Uint8Array[]) {
    try {
      const cover = await drawSimpleCoverPage(
        p.title,
        "Winning Wall — re-importable play export",
        [
          `Tags: ${p.tags.join(", ") || "none"}`,
          `Category: ${p.category ?? "none"}`,
          "Import this exact file from the Plays screen to restore it as a real, editable play.",
        ],
        stepPngs
      );
      const withData = await embedJsonInPdf(cover, {
        dataType: "play",
        schemaVersion: PLAY_EXPORT_SCHEMA_VERSION,
        data: playToExportPayload(p),
      });
      const blob = new Blob([withData as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${p.title.replace(/[^a-z0-9]+/gi, "-")}.pdf`;
      a.click();
      showToast("Exported — this file can be imported back in later");
    } catch (e: any) {
      showToast("Export failed: " + e.message);
    }
  }

  // Mounts the hidden per-frame renderer; once it reports back with a
  // PNG for every step, finishes the export and unmounts itself.
  function triggerExport(p: Play) {
    showToast("Preparing export…");
    setExportingPlay(p);
  }

  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  async function handleImportFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;
    setImporting(true);
    console.log("[import] reading file:", file.name, file.size, "bytes");
    try {
      const payload = await extractJsonFromPdf(file);
      console.log("[import] extractJsonFromPdf returned:", payload);
      if (!payload) {
        showToast("This PDF doesn't contain play data — it may be from before this feature existed, or isn't from Winning Wall.");
        return;
      }
      if (payload.dataType !== "play") {
        showToast(`This file contains a ${payload.dataType.replace("_", " ")}, not a play.`);
        return;
      }
      const created = await importPlayFromExportPayload(payload.data);
      console.log("[import] created play:", created.id, created.title);
      showToast(`Imported "${created.title}"`);
      await load();
    } catch (err: any) {
      console.error("[import] failed:", err);
      showToast("Import failed: " + (err?.message ?? String(err)));
    } finally {
      setImporting(false);
    }
  }

  async function handleDeleteFromList(p: Play) {
    if (!window.confirm(`Delete "${p.title}"? This can't be undone.`)) return;
    try {
      await deletePlay(p.id);
      await load();
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  const rosterMap: Record<string, RosterPlayer> = Object.fromEntries(roster.map((r) => [r.id, r]));

  // Tags scoped to the active category so irrelevant tags don't show up
  // (e.g. a BLOB tag while browsing Sets) — mirrors Drill Library.
  const availableTagsInCategory = Array.from(new Set(
    myPlays.filter((p) => categoryFilter === "All" || p.category === categoryFilter).flatMap((p) => p.tags)
  ));

  const mineFiltered = filterPlays(myPlays, search).filter((p) => {
    if (!isStaff) return true;
    if (categoryFilter !== "All" && p.category !== categoryFilter) return false;
    if (tagFilter && !p.tags.includes(tagFilter)) return false;
    return true;
  });

  if (printPlays) {
    return <PlayPrintView plays={printPlays.plays} playbookName={printPlays.playbookName} roster={rosterMap} onBack={() => setPrintPlays(null)} />;
  }

  if (openPlay) {
    return (
      <>
        {exportingPlay && <HiddenFramesSnapshotter play={exportingPlay} onCaptured={(pngs) => { handleExportReimportable(exportingPlay, pngs); setExportingPlay(null); }} />}
        <PlayDetail
        play={openPlay}
        shareId={openShareId}
        rosterMap={rosterMap}
        canManageShares={myPlays.some((p) => p.id === openPlay.id)}
        startIn3D={openIn3D}
        onBack={() => {
          const cameFromCaller = !!initialPlay && openPlay.id === initialPlay.id;
          setOpenPlay(null); setOpenShareId(null); setOpenIn3D(false);
          if (cameFromCaller) onExitInitialPlay?.();
        }}
        onEdit={onEdit}
        onFork={handleFork}
        onPrint={() => setPrintPlays({ plays: [openPlay] })}
        onExport={() => triggerExport(openPlay)}
        onDeleted={async () => {
          try {
            await deletePlay(openPlay.id);
            await load();
            setOpenPlay(null);
            setOpenShareId(null);
          } catch (e: any) { showToast("Error: " + e.message); }
        }}
      />
      </>
    );
  }

  if (openPlaybook && watchingPlaybook) {
    return (
      <PlaylistPlayer
        title={openPlaybook.pb.name}
        plays={openPlaybook.plays.filter((p) => !p.hidden)}
        roster={rosterMap}
        trackPlaybookId={isPlayer ? openPlaybook.pb.id : undefined}
        onClose={() => setWatchingPlaybook(false)}
      />
    );
  }

  if (openPlaybook) {
    return (
      <div>
        <button onClick={() => setOpenPlaybook(null)} style={{ marginBottom: 10 }}>← Back</button>
        <h2 style={{ fontSize: 18, marginBottom: 4 }}>{openPlaybook.pb.name}</h2>
        {openPlaybook.pb.description && <p style={{ fontSize: 13, color: "var(--muted)", marginBottom: 12 }}>{openPlaybook.pb.description}</p>}
        {isPlayer && <p style={{ fontSize: 11.5, color: "var(--muted)", margin: "0 0 10px" }}>👀 Coaches can see how much time you spend on these plays.</p>}
        {/* Play quizzes built from this playbook, if any (players only see quizzes sent to them). */}
        <PlayerQuizList playbookId={openPlaybook.pb.id} />
        {getYouTubeId(openPlaybook.pb.video_url) && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>🎬 Walkthrough</div>
            <div style={{ position: "relative", paddingTop: "56.25%", background: "#000", borderRadius: 10, overflow: "hidden" }}>
              <iframe src={youTubeEmbedUrl(openPlaybook.pb.video_url)} title={openPlaybook.pb.name}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen
                style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", border: "none" }} />
            </div>
            <VideoClipTag url={openPlaybook.pb.video_url} />
          </div>
        )}
        {openPlaybook.plays.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <button onClick={() => setWatchingPlaybook(true)} className="coach-add-btn" style={{ padding: "6px 14px" }}>
              ▶ Play all
            </button>
            <button onClick={() => setPrintPlays({ plays: openPlaybook.plays, playbookName: openPlaybook.pb.name })} style={{ padding: "6px 12px" }}>
              🖨️ Print / export this playbook
            </button>
          </div>
        )}
        {groupBySection(openPlaybook.plays).map((g, gi) => (
          <div key={`${g.section ?? ""}-${gi}`}>
            {g.section && (
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: "var(--gold)", margin: "12px 0 6px" }}>{g.section}</div>
            )}
        {g.plays.map((p) => {
          const isAdded = !!adoptedState(p);
          return (
            <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--border)", borderRadius: 8, padding: "9px 11px", marginBottom: 6, background: isAdded ? "rgba(255,255,255,0.015)" : "transparent" }}>
              <button onClick={() => setOpenPlay(p)} style={{ flex: 1, textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: 13.5, color: isAdded ? "var(--muted)" : "var(--text)" }}>
                {isAdded && <span style={{ color: "#5de098", fontSize: 12, marginRight: 6 }}>✓</span>}
                {p.title}
                {isAdded && <span style={{ display: "block", fontSize: 11, color: "var(--muted)", marginTop: 2 }}>In my plays</span>}
              </button>
              {!isAdded && (
                <button onClick={() => adoptPlay(p)} disabled={adopting === p.id}
                  style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 600, border: "none", borderRadius: 6, padding: "6px 11px", background: "var(--gold)", color: "#1a1a1a", cursor: "pointer", fontFamily: "inherit", opacity: adopting === p.id ? 0.6 : 1 }}>
                  {adopting === p.id ? "Adding…" : "Add to my plays"}
                </button>
              )}
            </div>
          );
        })}
          </div>
        ))}
        {openPlaybook.plays.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>No plays in this playbook yet.</p>}
      </div>
    );
  }

  return (
    <div>
      {exportingPlay && <HiddenFramesSnapshotter play={exportingPlay} onCaptured={(pngs) => { handleExportReimportable(exportingPlay, pngs); setExportingPlay(null); }} />}
      {isPlayer && <MyFilmStudy compact />}
      <div style={{ display: "flex", background: "var(--surface2)", borderRadius: 12, padding: 5, marginBottom: 20, border: "1px solid var(--border)" }}>
        <button onClick={() => setTab("mine")} style={{ flex: 1, padding: "9px", borderRadius: 9, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: tab === "mine" ? "var(--royal)" : "transparent", color: tab === "mine" ? "#fff" : "var(--muted)", transition: "all .2s" }}>My plays</button>
        <button onClick={() => setTab("shared")} style={{ flex: 1, padding: "9px", borderRadius: 9, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: tab === "shared" ? "var(--royal)" : "transparent", color: tab === "shared" ? "#fff" : "var(--muted)", transition: "all .2s" }}>Shared with me</button>
        {isHeadCoach && (
          <button onClick={() => setTab("staff")} style={{ flex: 1, padding: "9px", borderRadius: 9, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: tab === "staff" ? "var(--royal)" : "transparent", color: tab === "staff" ? "#fff" : "var(--muted)", transition: "all .2s" }}>Staff plays</button>
        )}
        {currentUserRole !== "coach" && currentUserRole !== "admin" && (
          <button onClick={() => setTab("playbooks")} style={{ flex: 1, padding: "9px", borderRadius: 9, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: tab === "playbooks" ? "var(--royal)" : "transparent", color: tab === "playbooks" ? "#fff" : "var(--muted)", transition: "all .2s" }}>From Coach</button>
        )}
      </div>

      {tab === "mine" && isStaff && (
        <NewInSharedLibrary kinds={["play"]} onAdded={() => { load(); getPlayCategories().then(setPlayCategories).catch(console.error); }} />
      )}

      {tab === "mine" && isStaff && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
          {["All", ...playCategories.map((c) => c.name)].map((c) => (
            <button key={c} onClick={() => { setCategoryFilter(c); setTagFilter(null); }}
              style={{ padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 600, background: categoryFilter === c ? "var(--royal)" : "var(--surface2)", color: categoryFilter === c ? "#fff" : "var(--muted)" }}>
              {c}
            </button>
          ))}
          <button onClick={() => setShowCategoryManager(true)}
            style={{ padding: "5px 10px", borderRadius: 7, border: "1px dashed var(--border)", cursor: "pointer", fontFamily: "inherit", fontSize: 12, background: "transparent", color: "var(--muted)" }}>
            + category
          </button>
        </div>
      )}

      {tab === "mine" && isStaff && categoryFilter !== "All" && availableTagsInCategory.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10, paddingLeft: 8 }}>
          {availableTagsInCategory.map((t) => (
            <button key={t} onClick={() => setTagFilter((f) => (f === t ? null : t))}
              style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border)", cursor: "pointer", fontFamily: "inherit", fontSize: 11, fontWeight: 600, background: tagFilter === t ? "var(--gold)" : "transparent", color: tagFilter === t ? "#1a1a1a" : "var(--muted)" }}>
              🏷️ {t}
            </button>
          ))}
        </div>
      )}

      {(tab === "mine" || tab === "shared" || tab === "staff") && (
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by title or tag (inbounds, press break, BLOB...)"
          style={{ width: "100%", marginBottom: 10, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}
        />
      )}

      {tab === "mine" && (
        <>
          {onCreateNew && <button onClick={onCreateNew} className="coach-add-btn" style={{ width: "100%", justifyContent: "center", marginBottom: 10 }}>+ Draw a new play</button>}
          <input ref={importInputRef} type="file" accept="application/pdf" style={{ display: "none" }} onChange={handleImportFileChosen} />
          <button onClick={() => importInputRef.current?.click()} disabled={importing} style={{ width: "100%", justifyContent: "center", marginBottom: 10, padding: "10px 12px", opacity: importing ? 0.6 : 1 }}>
            {importing ? "Reading PDF…" : "📥 Import play from PDF"}
          </button>
          {mineFiltered.map((p) => (
            <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 6, border: "1px solid var(--border)", borderRadius: 8 }}>
              <button onClick={() => setOpenPlay(p)} style={{ flex: 1, textAlign: "left", padding: "10px 12px", background: "none", border: "none", color: "var(--text)", cursor: "pointer", fontFamily: "inherit", fontSize: 14 }}>
                {p.title}
                {p.tags.length > 0 && (
                  <span style={{ marginLeft: 8 }}>
                    {p.tags.map((tag) => (
                      <span
                        key={tag}
                        onClick={(e) => { e.stopPropagation(); setSearch(tag); }}
                        style={{ fontSize: 11, color: "var(--muted)", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 5, padding: "2px 6px", marginRight: 4, cursor: "pointer" }}
                      >
                        {tag}
                      </span>
                    ))}
                  </span>
                )}
              </button>
              <button title="Watch live" onClick={() => { setOpenPlay(p); setOpenIn3D(true); }} style={{ padding: "8px 10px", fontSize: 15, marginRight: 2 }}>🧊</button>
              <button title="Share" onClick={() => setSharePopupPlay(p)} style={{ padding: "8px 10px", fontSize: 15, marginRight: 2, display: "inline-flex", alignItems: "center" }}><ShareIcon /></button>
              <button title="Print / export" onClick={() => setPrintPlays({ plays: [p] })} style={{ padding: "8px 10px", fontSize: 15, marginRight: 2 }}>🖨️</button>
              <button title="Export (re-importable)" onClick={() => triggerExport(p)} style={{ padding: "8px 10px", fontSize: 15, marginRight: 2 }}>💾</button>
              <span style={{ width: 1, alignSelf: "stretch", background: "var(--border)", margin: "4px 4px" }} />
              {onEdit && <button title="Edit" onClick={() => onEdit(p)} style={{ padding: "8px 10px", fontSize: 15, marginRight: 2 }}>✏️</button>}
              <button title="Delete" onClick={() => handleDeleteFromList(p)} style={{ padding: "8px 10px", fontSize: 15, marginRight: 6 }}>🗑</button>
            </div>
          ))}
          {myPlays.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>No plays yet.</p>}
          {myPlays.length > 0 && mineFiltered.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>No plays match this filter.</p>}
        </>
      )}

      {tab === "staff" && isHeadCoach && (() => {
        const shown = filterPlays(staffPlays, search) as (Play & { author: string })[];
        const authors = [...new Set(shown.map(p => p.author))].sort();
        return (
          <>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 10px" }}>
              Every play your coaches have drawn, view only. To change one, open it and tap “Duplicate as my own”, or ask the coach who drew it.
            </p>
            {authors.map(a => (
              <div key={a} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>{a}</div>
                {shown.filter(p => p.author === a).map(p => (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 6, border: "1px solid var(--border)", borderRadius: 8 }}>
                    <button onClick={() => { setOpenShareId(null); setOpenPlay(p); }} style={{ flex: 1, textAlign: "left", padding: "10px 12px", background: "none", border: "none", color: "var(--text)", cursor: "pointer", fontFamily: "inherit", fontSize: 14 }}>
                      {p.title}
                      {(p as any).category && <span style={{ fontSize: 11, color: "var(--muted)", marginLeft: 8 }}>{(p as any).category}</span>}
                    </button>
                    <button title="Watch live" onClick={() => { setOpenShareId(null); setOpenPlay(p); setOpenIn3D(true); }} style={{ padding: "8px 10px", fontSize: 15, marginRight: 6 }}>🧊</button>
                  </div>
                ))}
              </div>
            ))}
            {staffPlays.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>Your other coaches haven't drawn any plays yet.</p>}
            {staffPlays.length > 0 && shown.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>No plays match this search.</p>}
          </>
        );
      })()}

      {tab === "shared" && isPlayer && (() => {
        // Anything from a coach lives under From Coach, so this tab is
        // teammates only — and it's read-only, because a copy is a
        // snapshot and would quietly go stale the moment the sharer
        // edits the original.
        const all: SharedPlay[] = filterPlays(sharedPlays, search);
        const shown = all.filter((p) => !fromCoach(p));
        return (
          <>
            {shown.map((p) => (
              <button key={p.share_id} onClick={() => openSharedPlay(p)}
                style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 12px", marginBottom: 6, border: "1px solid var(--border)", borderRadius: 8, background: "transparent", cursor: "pointer", fontFamily: "inherit" }}>
                <span style={{ display: "block", fontSize: 13.5, color: "var(--text)" }}>{p.title}</span>
                <span style={{ display: "block", fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                  {p.shared_by_name ? `from ${p.shared_by_name}` : "shared with you"}
                </span>
              </button>
            ))}
            {shown.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>Nothing from your teammates yet.</p>}
          </>
        );
      })()}

      {tab === "shared" && !isPlayer && (() => {
        const shown: SharedPlay[] = filterPlays(sharedPlays, search);
        // Anything already in My plays sinks below a divider rather than
        // vanishing — a row that disappears the instant you tap Add is a
        // row you can't get back if you tapped the wrong one.
        // Three groups. Dismissed sinks furthest, but comes back to the top
        // if the sharer has edited the original since you set it aside.
        const isSetAside = (p: SharedPlay) => !!p.dismissed_at && !changedSinceDismissed(p);
        const pending = shown.filter((p) => !adoptedState(p) && !isSetAside(p));
        const added = shown.filter((p) => adoptedState(p) && !isSetAside(p));
        const setAside = shown.filter(isSetAside);
        const row = (p: SharedPlay, isAdded: boolean) => {
          const state = adoptedState(p);
          return (
            <div key={p.share_id} style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--border)", borderRadius: 8, padding: "9px 11px", marginBottom: 6, background: isAdded ? "rgba(255,255,255,0.015)" : "transparent" }}>
              <button onClick={() => openSharedPlay(p)} style={{ flex: 1, textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13.5, color: isAdded ? "var(--muted)" : "var(--text)" }}>
                  {isAdded && <span style={{ color: "#5de098", fontSize: 12 }}>✓</span>}
                  {p.title}
                </span>
                <span style={{ display: "block", fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                  {isAdded && "In my plays · "}{p.shared_by_name ? `from ${p.shared_by_name}` : "shared with you"}
                </span>
                {state?.updated && (
                  <span style={{ display: "block", fontSize: 11, color: "var(--gold)", marginTop: 2 }}>
                    Updated since you added it
                  </span>
                )}
                {changedSinceDismissed(p) && (
                  <span style={{ display: "block", fontSize: 11, color: "var(--gold)", marginTop: 2 }}>
                    Changed since you set it aside
                  </span>
                )}
              </button>
              {!isAdded && !p.dismissed_at && (
                <button onClick={() => adoptPlay(p)} disabled={adopting === p.id}
                  style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 600, border: "none", borderRadius: 6, padding: "6px 11px", background: "var(--gold)", color: "#1a1a1a", cursor: "pointer", fontFamily: "inherit", opacity: adopting === p.id ? 0.6 : 1 }}>
                  {adopting === p.id ? "Adding…" : "Add to my plays"}
                </button>
              )}
              {!isAdded && (
                <button title={p.dismissed_at ? "Put it back" : "Set aside — the sharer isn't told"}
                  onClick={() => setPlayDismissed(p, !p.dismissed_at)}
                  style={{ flexShrink: 0, fontSize: 11.5, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                  {p.dismissed_at ? "Restore" : "Not for me"}
                </button>
              )}
            </div>
          );
        };
        return (
          <>
            {pending.map((p) => row(p, false))}
            {added.length > 0 && (
              <div style={{ fontSize: 11, color: "var(--muted)", margin: "14px 0 6px" }}>Already added</div>
            )}
            {added.map((p) => row(p, true))}
            {setAside.length > 0 && (
              <div style={{ fontSize: 11, color: "var(--muted)", margin: "14px 0 6px" }}>Set aside</div>
            )}
            {setAside.map((p) => row(p, false))}
            {sharedPlays.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>Nothing shared with you yet.</p>}
          </>
        );
      })()}

      {/* From Coach: everything the coach has given this player, plays and
          playbooks together, so there's one place to look. Read-only —
          these are assignments, and a copy would go stale the moment the
          coach edited the original. */}
      {tab === "playbooks" && (() => {
        const allShared: SharedPlay[] = filterPlays(sharedPlays, search);
        const coachPlays = allShared.filter(fromCoach);
        return (
        <>
          {playbooks.length > 0 && (
            <div style={{ fontSize: 11, color: "var(--muted)", margin: "0 0 6px" }}>Playbooks</div>
          )}
          {[...playbooks].sort((a, b) => Number(!!a.dismissed_at) - Number(!!b.dismissed_at)).map((pb) => (
            <div key={pb.share_id} style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--border)", borderRadius: 8, padding: "9px 11px", marginBottom: 6, background: pb.dismissed_at ? "rgba(255,255,255,0.015)" : "transparent" }}>
              <button onClick={() => openPlaybookDetail(pb)} style={{ flex: 1, textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: 13.5, color: pb.dismissed_at ? "var(--muted)" : "var(--text)" }}>
                {pb.name} {!pb.viewed_at && !pb.dismissed_at && <span style={{ fontSize: 11, color: "var(--gold)" }}>● new</span>}
                {pb.dismissed_at && <span style={{ display: "block", fontSize: 11, color: "var(--muted)", marginTop: 2 }}>Set aside</span>}
              </button>
              {!isPlayer && !pb.dismissed_at && (
                <button onClick={() => adoptPlaybook(pb)} disabled={adopting === pb.id}
                  style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 600, border: "none", borderRadius: 6, padding: "6px 11px", background: "var(--gold)", color: "#1a1a1a", cursor: "pointer", fontFamily: "inherit", opacity: adopting === pb.id ? 0.6 : 1 }}>
                  {adopting === pb.id ? "Adding…" : "Add to my playbooks"}
                </button>
              )}
              {!isPlayer && (
                <button title={pb.dismissed_at ? "Put it back" : "Set aside — the sharer isn't told"}
                  onClick={() => setPlaybookDismissed(pb, !pb.dismissed_at)}
                  style={{ flexShrink: 0, fontSize: 11.5, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                  {pb.dismissed_at ? "Restore" : "Not for me"}
                </button>
              )}
            </div>
          ))}
          {coachPlays.length > 0 && (
            <div style={{ fontSize: 11, color: "var(--muted)", margin: "14px 0 6px" }}>Plays</div>
          )}
          {coachPlays.map((p) => (
            <button key={p.share_id} onClick={() => openSharedPlay(p)}
              style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 12px", marginBottom: 6, border: "1px solid var(--border)", borderRadius: 8, background: "transparent", cursor: "pointer", fontFamily: "inherit" }}>
              <span style={{ display: "block", fontSize: 13.5, color: "var(--text)" }}>{p.title}</span>
              <span style={{ display: "block", fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                {p.shared_by_name ? `from ${p.shared_by_name}` : "from your coach"}
              </span>
            </button>
          ))}
          {playbooks.length === 0 && coachPlays.length === 0 && (
            <p style={{ fontSize: 13, color: "var(--muted)" }}>Nothing from your coach yet.</p>
          )}
        </>
        );
      })()}

      {toast && (
        <div style={{ position: "fixed", bottom: 20, left: 16, right: 16, zIndex: 500, background: "var(--surface)", border: "1px solid var(--gold)", borderRadius: 10, padding: "12px 16px", fontSize: 14, fontWeight: 600, color: "var(--gold)", boxShadow: "0 4px 16px rgba(0,0,0,0.4)" }}>
          {toast}
        </div>
      )}
      {sharePopupPlay && <SharePopup play={sharePopupPlay} onClose={() => setSharePopupPlay(null)} />}
      {showCategoryManager && (
        <PlayCategoryManagerModal
          onClose={() => setShowCategoryManager(false)}
          onChanged={() => getPlayCategories().then(setPlayCategories).catch(console.error)}
        />
      )}
    </div>
  );
}

// Renders every frame of a play off-screen (one <PlayCanvas> per step,
// same print-friendly color overrides PlayPrintView already uses), then
// snapshots each one in order once painted. This reuses the exact
// rendering PlayPrintView already proves works correctly, rather than
// only capturing whatever single frame happens to be on screen.
function HiddenFramesSnapshotter({ play, onCaptured }: { play: Play; onCaptured: (pngs: Uint8Array[]) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    // Two animation frames gives the browser a real paint cycle before
    // we start reading the SVGs back out.
    requestAnimationFrame(() => {
      requestAnimationFrame(async () => {
        if (cancelled || !containerRef.current) return;
        const svgs = Array.from(containerRef.current.querySelectorAll("svg"));
        console.log("[export] hidden frame renderer painted, svg count:", svgs.length);
        const pngs: Uint8Array[] = [];
        for (const svg of svgs) {
          try {
            pngs.push(await svgElementToPngBytes(svg as SVGSVGElement, CANVAS_W, CANVAS_H));
          } catch (err) {
            console.error("[export] a step's snapshot failed:", err);
          }
        }
        if (!cancelled) onCaptured(pngs);
      });
    });
    return () => { cancelled = true; };
  }, [play]);

  return (
    <div ref={containerRef} style={{ position: "fixed", top: 0, left: -99999, width: 900, pointerEvents: "none" }} aria-hidden="true">
      {play.data.frames.map((frame, i) => (
        <div key={i} style={{
          ["--text" as any]: "#111", ["--muted" as any]: "#555", ["--silver" as any]: "#555",
          ["--border" as any]: "rgba(0,0,0,0.15)", ["--surface" as any]: "#fff", ["--surface2" as any]: "#fff",
        }}>
          <PlayCanvas frame={frame} courtTemplate={play.court_template} edit={false} courtBg="#f3e4c8" />
        </div>
      ))}
    </div>
  );
}

function PlayDetail({ play, shareId, rosterMap, canManageShares, onBack, onEdit, onFork, onPrint, onExport, onDeleted, startIn3D }: {
  play: Play; shareId: string | null; rosterMap: Record<string, RosterPlayer>; canManageShares: boolean;
  onBack: () => void; onEdit?: (p: Play) => void; onFork: (p: Play) => void; onPrint: () => void; onExport: () => void; onDeleted: () => void;
  startIn3D?: boolean;
}) {
  const [frameIdx, setFrameIdx] = useState(0);
  const [playSignal, setPlaySignal] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [show3D, setShow3D] = useState(!!startIn3D);
  const [myAvatarUrl, setMyAvatarUrl] = useState<string | null>(null);
  const [selfPlayerId, setSelfPlayerId] = useState<string | null>(() => {
    try { return localStorage.getItem(`ww_self_${play.id}`); } catch { return null; }
  });

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) return;
      getProfile(data.user.id).then((p) => setMyAvatarUrl(p?.avatar_url ?? null));
    });
  }, []);

  function chooseSelf(playerId: string | null) {
    setSelfPlayerId(playerId);
    try {
      if (playerId) localStorage.setItem(`ww_self_${play.id}`, playerId);
      else localStorage.removeItem(`ww_self_${play.id}`);
    } catch { /* localStorage unavailable — the choice just won't persist across visits */ }
  }
  const selfOverride = selfPlayerId ? { playerId: selfPlayerId, avatarUrl: myAvatarUrl } : null;
  const [showSharePopup, setShowSharePopup] = useState(false);
  const frame = play.data.frames[frameIdx];
  // Phones: zoom to the part of the court the play uses. One crop for the
  // whole play, so the view doesn't jump between steps.
  const isMobile = useIsMobile();
  const crop = useMemo(() => (isMobile ? playCrop(play.data.frames) : null), [isMobile, play.data.frames]);

  function playAll() {
    // Simple sequential playback: play current beat, then auto-advance.
    setPlaySignal((s) => s + 1);
  }

  function handleAnimDone() {
    if (frameIdx < play.data.frames.length - 1) {
      setFrameIdx((i) => i + 1);
      setTimeout(() => setPlaySignal((s) => s + 1), 150 / speed);
    }
  }

  if (show3D) {
    return (
      <ThreeDErrorBoundary onBack={() => setShow3D(false)}>
        <Suspense fallback={<div style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>Loading 3D view…</div>}>
          <Play3DViewer play={play} roster={rosterMap} onBack={() => setShow3D(false)} selfOverride={selfOverride} />
        </Suspense>
      </ThreeDErrorBoundary>
    );
  }

  return (
    <div>
      <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>{play.title}</h2>
      {getYouTubeId(play.video_url) && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>🎬 Game film</div>
          <div style={{ position: "relative", paddingTop: "56.25%", background: "#000", borderRadius: 10, overflow: "hidden" }}>
            <iframe src={youTubeEmbedUrl(play.video_url)} title={play.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen
              style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", border: "none" }} />
          </div>
          <VideoClipTag url={play.video_url} />
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
        <button onClick={onBack} style={{ padding: "8px 10px", fontSize: 13, flexShrink: 0 }}>← Back</button>
        <button onClick={() => { setFrameIdx(0); playAll(); }} className="coach-add-btn" style={{ flex: 1, justifyContent: "center", padding: "8px 6px", fontSize: 13 }}>▶ Watch play</button>
        <button onClick={() => setShow3D(true)} className="coach-add-btn" style={{ flex: 1, justifyContent: "center", padding: "8px 6px", fontSize: 13 }}>🧊 Watch live</button>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>Speed</span>
        <select
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          style={{ padding: "5px 8px", fontSize: 12, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)", fontFamily: "inherit", outline: "none" }}
        >
          <option value={0.5}>0.5x</option>
          <option value={1}>1x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>
      </div>

      {/* Fit the court to the window's height on a laptop (same rule as the
          designer): the court is 10 wide for every 7 tall, so its width is
          capped at what keeps it and the controls on screen. On a phone the
          width is the limit, so nothing changes there. */}
      <div style={{ background: "var(--surface2)", borderRadius: 12, padding: 12, marginBottom: 10,
        maxWidth: "min(100%, max(420px, calc((100vh - 260px) * 600 / 420 + 24px)))", marginLeft: "auto", marginRight: "auto" }}>
        <PlayCanvas
          frame={frame}
          courtTemplate={play.court_template}
          roster={rosterMap}
          edit={false}
          playSignal={playSignal}
          onPlayDone={handleAnimDone}
          speed={speed}
          selfOverride={selfOverride}
          viewBox={crop}
        />
      </div>

      {play.data.frames.length > 1 && (
        <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
          {play.data.frames.map((f, i) => (
            <button key={i} onClick={() => setFrameIdx(i)} title={stepButtonText(f, i)}
              style={{ padding: "6px 10px", border: i === frameIdx ? "2px solid var(--gold)" : "1px solid var(--border)",
                maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {stepButtonText(f, i)}
            </button>
          ))}
        </div>
      )}

      <StepNote frame={frame} index={frameIdx} totalSteps={play.data.frames.length} />

      {(play.data.frames[0]?.players.length ?? 0) > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>🙋 Watch as yourself — pick which player is you (only changes what you see)</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button onClick={() => chooseSelf(null)} style={{ padding: "6px 10px", fontSize: 12, border: !selfPlayerId ? "2px solid var(--gold)" : "1px solid var(--border)" }}>None</button>
            {play.data.frames[0].players.map((p) => p.id && (
              <button key={p.id} onClick={() => chooseSelf(p.id!)} style={{ padding: "6px 10px", fontSize: 12, border: selfPlayerId === p.id ? "2px solid var(--gold)" : "1px solid var(--border)" }}>
                #{p.num}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button onClick={() => onFork(play)} style={{ padding: "8px 12px" }}>Duplicate as my own</button>
        <button onClick={onPrint} style={{ padding: "8px 12px" }}>🖨️ Print / export</button>
        <button onClick={onExport} style={{ padding: "8px 12px" }}>💾 Export (re-importable)</button>
        {onEdit && canManageShares && <button onClick={() => onEdit(play)} style={{ padding: "8px 12px" }}>Edit</button>}
        <AddToSharedLibrary kind="play" id={play.id} style={{ padding: "8px 12px", fontSize: 13 }} />
        {canManageShares && <button onClick={() => setShowSharePopup(true)} style={{ padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: 6 }}><ShareIcon /> Manage sharing</button>}
        {canManageShares && (
          <button
            onClick={() => { if (window.confirm(`Delete "${play.title}"? This can't be undone.`)) onDeleted(); }}
            style={{ padding: "8px 12px", color: "#ff7b7b" }}
          >
            🗑 Delete play
          </button>
        )}
      </div>

      {showSharePopup && <SharePopup play={play} onClose={() => setShowSharePopup(false)} />}
    </div>
  );
}

// A "person + plus" glyph, clearer than a chain-link for "share/add someone".
function ShareIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" style={{ flexShrink: 0 }}>
      <circle cx="10" cy="7" r="4" />
      <path d="M2 20c0-4 3.5-7 8-7s8 3 8 7" />
      <circle cx="19" cy="17" r="4.5" fill="var(--surface2)" stroke="currentColor" strokeWidth="1.6" />
      <path d="M19 14.7v4.6M16.7 17h4.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

// A Google-Docs-style share dialog — pick people to add, see who already has
// access, remove them — without navigating away from wherever you are.
function SharePopup({ play, onClose }: { play: Play; onClose: () => void }) {
  // Time each person has spent on this play, shared on its own (SQL 240).
  const [viewTime, setViewTime] = useState<ReturnType<typeof totalsByPlayer>>(new Map());
  const [shares, setShares] = useState<any[]>([]);
  const [targets, setTargets] = useState<PlayShareTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  useEffect(() => {
    getSharedPlayViewTime(play.id).then((rows) => setViewTime(totalsByPlayer(rows))).catch(() => undefined);
    Promise.all([getPlayShares(play.id), getStaff(), getRoster()]).then(([s, staff, roster]) => {
      setShares(s);
      setTargets([...staff, ...roster.map((r) => ({ id: r.id, name: r.name }))]);
      setLoading(false);
    }).catch(console.error);
  }, [play.id]);

  const [bulkBusy, setBulkBusy] = useState(false);

  async function handleAdd(targetId: string) {
    try {
      await sharePlay(play.id, targetId);
      setShares(await getPlayShares(play.id));
      setQuery("");
    } catch (e: any) { console.error(e); }
  }
  /** Share with a whole roster — one row per player, so everything
   *  downstream (viewed, dismissed, revoke) still works per person. */
  async function handleAddMany(ids: string[]) {
    setBulkBusy(true);
    try {
      for (const id of ids) await sharePlay(play.id, id);
      setShares(await getPlayShares(play.id));
    } catch (e: any) { console.error(e); }
    finally { setBulkBusy(false); }
  }
  async function handleRevokeMany(ids: string[]) {
    setBulkBusy(true);
    try {
      const toRevoke = shares.filter((s) => ids.includes(s.shared_with));
      for (const s of toRevoke) await revokePlayShare(s.id);
      setShares(await getPlayShares(play.id));
    } catch (e: any) { console.error(e); }
    finally { setBulkBusy(false); }
  }
  async function handleRevoke(shareId: string) {
    await revokePlayShare(shareId);
    setShares((sh) => sh.filter((x) => x.id !== shareId));
  }

  const q = query.trim().toLowerCase();
  const matches = q
    ? targets.filter((t) => !shares.some((s) => s.shared_with === t.id) && t.name.toLowerCase().includes(q))
    : [];

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 20 }}
      onClick={onClose}
    >
      <div
        style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: 20, width: "100%", maxWidth: 420, maxHeight: "80vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h3 style={{ fontSize: 16, margin: 0, display: "flex", alignItems: "center", gap: 8 }}><ShareIcon /> Share "{play.title}"</h3>
          <button onClick={onClose} style={{ padding: "4px 10px" }}>✕</button>
        </div>

        <RosterShareRows
          sharedWithIds={shares.map((s) => s.shared_with)}
          onAdd={handleAddMany}
          onRemove={handleRevokeMany}
          busy={bulkBusy}
        />

        <div style={{ position: "relative", marginBottom: 16 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a name to add someone…"
            style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}
          />
          {q && (
            <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, marginTop: 4, maxHeight: 200, overflowY: "auto", zIndex: 10 }}>
              {matches.map((t) => (
                <button key={t.id} onClick={() => handleAdd(t.id)} style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 10px", fontSize: 13 }}>
                  {t.name}
                </button>
              ))}
              {matches.length === 0 && <p style={{ fontSize: 12, color: "var(--muted)", padding: "8px 10px", margin: 0 }}>No matches.</p>}
            </div>
          )}
        </div>

        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8, fontWeight: 600 }}>People with access</div>
        {loading && <p style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</p>}
        {!loading && shares.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>Not shared with anyone yet.</p>}
        {shares.map((s) => (
          <div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 0", fontSize: 13, borderBottom: "1px solid var(--border)" }}>
            <span>{s.profiles?.name ?? "Someone"} <span style={{ color: "var(--muted)", fontSize: 11 }}>{s.viewed_at ? "· viewed" : "· not viewed yet"}
              {(() => { const t = viewTime.get(s.shared_with); return t && t.seconds ? ` · ${formatDuration(t.seconds)} over ${t.opens} open${t.opens === 1 ? "" : "s"} · ${formatWhen(t.last)}` : ""; })()}</span></span>
            <button onClick={() => handleRevoke(s.id)} style={{ fontSize: 12, padding: "4px 10px" }}>Remove</button>
          </div>
        ))}
      </div>
    </div>
  );
}
