// src/components/coach/TemplateInbox.tsx
// Top of Templates: templates other teams at your school sent ("New from
// Boys Basketball") with Add to templates / No thanks, and "Add from a
// code" for a template a coach at another school shared (SQL 237).
// A share link (…?tab=practices&templatecode=TPL-7K4Q) opens here with the
// code filled in. The same as the Drill Library's DrillInbox.

import { useEffect, useState } from "react";
import {
  addTemplateFromCode, getTemplateInbox, lookupTemplateCode, pickSentTemplate, summaryLine, tidyTemplateCode,
  type InboxTemplate, type TemplateCodeLookup,
} from "../../lib/templateSharing";

export function templateCodeFromUrl(): string {
  try { return tidyTemplateCode(new URLSearchParams(window.location.search).get("templatecode") ?? ""); }
  catch { return ""; }
}

export default function TemplateInbox({ onAdded }: { onAdded: () => void }) {
  const [items, setItems] = useState<InboxTemplate[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const linked = templateCodeFromUrl();
  const [codeOpen, setCodeOpen] = useState(!!linked);
  const [code, setCode] = useState(linked);
  const [found, setFound] = useState<TemplateCodeLookup | null>(null);

  const load = () => getTemplateInbox().then(setItems);
  useEffect(() => { load(); if (linked) check(linked); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function pick(it: InboxTemplate, add: boolean) {
    setBusy(it.id); setErr(null); setNote(null);
    try {
      await pickSentTemplate(it.id, add);
      setItems(list => list.filter(x => x.id !== it.id));
      if (add) { setNote(`Added "${it.title}" to your templates. It's your team's copy now; change it any way you like.`); onAdded(); }
    } catch (e: any) { setErr(e?.message ?? "Couldn't do that."); }
    finally { setBusy(null); }
  }

  async function check(raw: string) {
    const c = tidyTemplateCode(raw);
    setFound(null); setErr(null); setNote(null);
    if (!c) return;
    setBusy("code");
    setFound(await lookupTemplateCode(c));
    setBusy(null);
  }

  async function addCode() {
    setBusy("code"); setErr(null);
    try {
      const title = await addTemplateFromCode(tidyTemplateCode(code));
      setNote(`Added "${title}" to your templates. It's your team's copy now; change it any way you like.`);
      setFound(null); setCode(""); setCodeOpen(false); onAdded();
      // Don't offer the same link's code again on refresh.
      try { const u = new URL(window.location.href); u.searchParams.delete("templatecode"); window.history.replaceState(null, "", u.toString()); } catch { /* fine */ }
    } catch (e: any) { setErr(e?.message ?? "Couldn't add it."); }
    finally { setBusy(null); }
  }

  const btn = { height: 32, padding: "0 12px", borderRadius: 8, fontFamily: "inherit", fontSize: 12.5, fontWeight: 600, cursor: "pointer" } as const;
  const primary = { ...btn, border: 0, background: "var(--royal)", color: "#fff" };
  const quiet = { ...btn, background: "transparent", border: "1px solid var(--border)", color: "var(--muted)" };

  return (
    <div style={{ margin: "4px 0 10px", display: "flex", flexDirection: "column", gap: 8 }}>
      {items.length > 0 && (
        <div style={{ background: "rgba(26,63,168,0.10)", border: "1px solid rgba(147,180,255,0.30)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>📨 Templates sent to your team</div>
          {items.map(it => (
            <div key={it.id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: "var(--surface2)", borderRadius: 10, padding: "10px 12px" }}>
              <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>New from {it.from}</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>{it.title}</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>{summaryLine(it)}</div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => pick(it, true)} disabled={busy === it.id} style={primary}>{busy === it.id ? "…" : "Add to templates"}</button>
                <button onClick={() => pick(it, false)} disabled={busy === it.id} style={quiet}>No thanks</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {codeOpen ? (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>Add a template from a code</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>A coach at another school can share a template with a code like TPL-7K4Q.</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <input value={code} onChange={e => { setCode(e.target.value); setFound(null); }} onKeyDown={e => { if (e.key === "Enter") check(code); }}
              placeholder="TPL-7K4Q" autoCapitalize="characters"
              style={{ flex: "1 1 140px", height: 32, borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", padding: "0 10px", fontFamily: "inherit", fontSize: 14, letterSpacing: 1 }} />
            <button onClick={() => check(code)} disabled={busy === "code" || !tidyTemplateCode(code)} style={quiet}>Look it up</button>
            <button onClick={() => { setCodeOpen(false); setFound(null); setCode(""); }} style={quiet}>Cancel</button>
          </div>
          {found && !found.ok && <div style={{ fontSize: 12, color: "var(--danger-text, #f08)" }}>{found.why}</div>}
          {found && found.ok && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: "var(--surface2)", borderRadius: 10, padding: "10px 12px" }}>
              <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>From {found.from}</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>{found.title}</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>{summaryLine(found)}</div>
              </div>
              <button onClick={addCode} disabled={busy === "code"} style={primary}>{busy === "code" ? "…" : "Add to templates"}</button>
            </div>
          )}
        </div>
      ) : (
        <button onClick={() => setCodeOpen(true)} style={{ ...quiet, alignSelf: "flex-start" }}>🔑 Add from a code</button>
      )}

      {note && <div style={{ fontSize: 12, color: "var(--success-text)" }}>{note}</div>}
      {err && <div style={{ fontSize: 12, color: "var(--danger-text, #f08)" }}>{err}</div>}
    </div>
  );
}
