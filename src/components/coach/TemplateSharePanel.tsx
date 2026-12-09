// src/components/coach/TemplateSharePanel.tsx
// "Share" on a practice template (SQL 237): tick teams at your school, or
// get a share code for a coach at another school. They get their own copy
// -- blocks, minutes, drills and stations -- and yours never changes.
// The same panel as sending a drill (DrillDetailCard's SendPanel).

import { useEffect, useState, type CSSProperties } from "react";
import {
  getSendTargets, sendTemplate, getTemplateShareCode, getTemplateShareStatus, revokeTemplateShareCode,
  templateShareLink, type SendTarget,
} from "../../lib/templateSharing";

export default function TemplateSharePanel({ templateId, title, onClose }: { templateId: string; title: string; onClose: () => void }) {
  const [targets, setTargets] = useState<SendTarget[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sentTo, setSentTo] = useState<Set<string>>(new Set());
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    getSendTargets().then(setTargets);
    getTemplateShareStatus(templateId).then(s => {
      if (!s) return;
      setSentTo(new Set(s.sent_to ?? []));
      if (s.code && s.expires_at) setCode({ code: s.code, expires_at: s.expires_at });
    });
  }, [templateId]);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null); setNote(null);
    try { await fn(); } catch (e: any) { setErr(e?.message ?? "Couldn't do that."); }
    finally { setBusy(false); }
  }
  const send = () => run(async () => {
    const ids = [...picked];
    await sendTemplate(templateId, ids);
    const names = (targets ?? []).filter(t => picked.has(t.id)).map(t => t.name).join(" and ");
    setNote(`Sent to ${names}. Their coaches will see it at the top of their Templates.`);
    setSentTo(prev => new Set([...prev, ...ids]));
    setPicked(new Set());
  });
  const makeCode = () => run(async () => setCode(await getTemplateShareCode(templateId)));
  const stopCode = () => run(async () => {
    await revokeTemplateShareCode(templateId); setCode(null);
    setNote("Code turned off. Anyone who already added the template keeps their copy.");
  });
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setNote(`${what} copied.`); } catch { setNote(text); }
  };

  return (
    <div style={box}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 700, flex: 1 }}>Share "{title}"</div>
        <button onClick={onClose} style={{ ...smallBtn, padding: "2px 8px" }}>Close</button>
      </div>
      <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 10 }}>
        They get their own copy: blocks, minutes, drills and stations. Not your roster splits, groups, coaches or Coach notes.
        Changing yours later doesn't change theirs.
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>Teams at your school</div>
      {targets === null ? <div style={{ fontSize: 12, color: "var(--muted)" }}>Loading…</div>
        : targets.length === 0 ? <div style={{ fontSize: 12, color: "var(--muted)" }}>No other teams at your school are on Winning Wall yet.</div>
        : <>
          {targets.map(t => (
            <label key={t.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "3px 0", cursor: "pointer" }}>
              <input type="checkbox" checked={picked.has(t.id)}
                onChange={e => setPicked(prev => { const n = new Set(prev); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n; })} />
              {t.name}
              {sentTo.has(t.id) && <span style={{ fontSize: 11, color: "var(--muted)" }}>· sent ✓</span>}
            </label>
          ))}
          <button onClick={send} disabled={busy || picked.size === 0} style={{ ...smallBtn, marginTop: 6, opacity: picked.size ? 1 : 0.5 }}>Send</button>
        </>}
      <div style={{ borderTop: "1px solid var(--border)", margin: "12px 0 8px" }} />
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>A coach at another school</div>
      {code ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 20, fontWeight: 800, letterSpacing: 2 }}>{code.code}</span>
            <button onClick={() => copy(code.code, "Code")} style={smallBtn}>Copy code</button>
            <button onClick={() => copy(templateShareLink(code.code), "Link")} style={smallBtn}>Copy link</button>
          </div>
          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
            Good until {new Date(code.expires_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}. Anyone with the code can add a copy of this template until then.{" "}
            <button onClick={stopCode} disabled={busy} style={{ ...smallBtn, padding: "2px 8px" }}>Turn off now</button>
          </div>
        </div>
      ) : (
        <button onClick={makeCode} disabled={busy} style={smallBtn}>Get a share code</button>
      )}
      {note && <div style={{ fontSize: 12, color: "var(--success-text)", marginTop: 8, wordBreak: "break-all" }}>{note}</div>}
      {err && <div style={{ fontSize: 12, color: "var(--danger-text, #f08)", marginTop: 8 }}>{err}</div>}
    </div>
  );
}

const box: CSSProperties = { background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 12, marginTop: 6, width: "100%" };
const smallBtn: CSSProperties = {
  background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6,
  padding: "5px 10px", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
};
