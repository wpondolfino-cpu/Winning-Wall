// src/components/plays/PlaysHub.tsx
// Ties PlayViewer, PlayEditor and PlaybookManager together for a single
// nav tab: browse/watch by default, switch to the editor to draw a new
// play or edit an existing one you own, or switch to Playbooks to
// organise them.
//
// Playbooks used to be its own nav item sitting next to Plays with a
// near-identical icon. A playbook has no independent existence -- it's a
// collection of plays, and the only reason to open it is to organise
// plays drawn here -- so two top-level items were describing one body of
// content.

import type { Playbook } from "../../lib/plays";
import { useState } from "react";
import PlayViewer from "./PlayViewer";
import PlayEditor from "./PlayEditor";
import PlaybookManager from "../coach/PlaybookManager";
import FilmStudy from "./FilmStudy";
import { Play } from "../../lib/plays";

interface Props {
  currentUserRole: "player" | "coach" | "admin";
  /** Coaches: "Make quiz" on a playbook goes to the Quizzes page. */
  onMakeQuiz?: (playbook: Playbook, existingQuizId: string | null) => void;
}

export default function PlaysHub({ currentUserRole, onMakeQuiz }: Props) {
  const [editing, setEditing] = useState<Play | "new" | null>(null);
  const [tab, setTab] = useState<"plays" | "playbooks" | "film">("plays");
  // A play opened from inside a playbook. Held here rather than in either
  // child so that closing it can put you back in the playbook you were
  // building, still expanded.
  const [fromPlaybook, setFromPlaybook] = useState<{ play: Play; playbookId: string } | null>(null);
  const [lastPlaybookId, setLastPlaybookId] = useState<string | null>(null);

  // The editor takes the whole screen — showing tabs above a drawing
  // canvas would invite losing unsaved work to a stray tap.
  if (editing) {
    return (
      <PlayEditor
        existingPlay={editing === "new" ? undefined : editing}
        currentUserRole={currentUserRole}
        onSaved={() => setEditing(null)}
        onClose={() => setEditing(null)}
      />
    );
  }

  const canManage = currentUserRole === "coach" || currentUserRole === "admin";

  return (
    <div>
      {canManage && (
        <div style={{ display: "flex", gap: 4, marginBottom: 14, background: "var(--surface2)", borderRadius: 10, padding: 4, width: "fit-content" }}>
          {(["plays", "playbooks", "film"] as const).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              style={{
                padding: "7px 18px", borderRadius: 8, border: "none", cursor: "pointer",
                fontFamily: "inherit", fontSize: 13, fontWeight: 600,
                background: tab === t ? "var(--royal)" : "transparent",
                color: tab === t ? "#fff" : "var(--muted)",
              }}
            >
              {t === "plays" ? "🏀 Plays" : t === "playbooks" ? "📋 Playbooks" : "🎬 Film study"}
            </button>
          ))}
        </div>
      )}

      {tab === "film" && canManage ? (
        <FilmStudy />
      ) : tab === "playbooks" && canManage ? (
        fromPlaybook ? (
          <PlayViewer
            currentUserRole={currentUserRole}
            onCreateNew={() => setEditing("new")}
            onEdit={(p) => setEditing(p)}
            initialPlay={fromPlaybook.play}
            onExitInitialPlay={() => setFromPlaybook(null)}
          />
        ) : (
          <PlaybookManager
            initialExpandedId={lastPlaybookId}
            onOpenPlay={(play, playbookId) => { setLastPlaybookId(playbookId); setFromPlaybook({ play, playbookId }); }}
            onMakeQuiz={onMakeQuiz}
          />
        )
      ) : (
        <PlayViewer
          currentUserRole={currentUserRole}
          onCreateNew={() => setEditing("new")}
          onEdit={(p) => setEditing(p)}
        />
      )}
    </div>
  );
}
