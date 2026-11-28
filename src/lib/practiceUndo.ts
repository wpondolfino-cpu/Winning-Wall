// src/lib/practiceUndo.ts
// Undo for the practice designer.
//
// Every change in the designer saves straight away, so undo works from
// snapshots: after each change we read the practice's whole structure
// (blocks, team sections, drills, groups, group members, rotation groups).
// Undo writes the previous snapshot back: anything added since is deleted,
// anything deleted is put back with the same id, anything changed gets its
// old values. Attendance, the practice's date/time and the drill library
// itself aren't part of it.
import { supabase } from "./supabase";

type Row = Record<string, any>;

export interface PracticeSnapshot {
  blocks: Row[];
  segments: Row[];
  drills: Row[];
  groups: Row[];
  members: Row[];   // segment_drill_group_members (no id: group_id + player_id)
  rotations: Row[];
}

const byId = (a: Row, b: Row) => String(a.id).localeCompare(String(b.id));

async function rows(table: string, column: string, ids: string[]): Promise<Row[]> {
  if (!ids.length) return [];
  const out: Row[] = [];
  // Keep each request's address short.
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from(table).select("*").in(column, ids.slice(i, i + 150));
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as Row[]));
  }
  return out;
}

export async function snapshotPractice(practiceId: string): Promise<PracticeSnapshot> {
  const blocks = await rows("practice_blocks", "practice_id", [practiceId]);
  const blockIds = blocks.map(b => b.id);
  const [segments, rotations] = await Promise.all([
    rows("block_segments", "block_id", blockIds),
    rows("block_rotation_groups", "block_id", blockIds),
  ]);
  const drills = await rows("segment_drills", "segment_id", segments.map(s => s.id));
  const groups = await rows("segment_drill_groups", "segment_drill_id", drills.map(d => d.id));
  const members = await rows("segment_drill_group_members", "group_id", groups.map(g => g.id));
  return {
    blocks: blocks.sort(byId), segments: segments.sort(byId), drills: drills.sort(byId),
    groups: groups.sort(byId), rotations: rotations.sort(byId),
    members: members.sort((a, b) => `${a.group_id}${a.player_id}`.localeCompare(`${b.group_id}${b.player_id}`)),
  };
}

export function sameSnapshot(a: PracticeSnapshot | null, b: PracticeSnapshot | null): boolean {
  return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
}

/** Rows in `want` that are missing from `have` or different there. */
function changed(want: Row[], have: Row[]): Row[] {
  const cur = new Map(have.map(r => [r.id, JSON.stringify(r)]));
  return want.filter(r => cur.get(r.id) !== JSON.stringify(r));
}
/** Ids in `have` that aren't in `want`. */
function extra(want: Row[], have: Row[]): string[] {
  const keep = new Set(want.map(r => r.id));
  return have.filter(r => !keep.has(r.id)).map(r => r.id);
}

async function del(table: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 150) {
    const { error } = await supabase.from(table).delete().in("id", ids.slice(i, i + 150));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}
async function put(table: string, list: Row[]) {
  if (!list.length) return;
  const { error } = await supabase.from(table).upsert(list, { onConflict: "id" });
  if (error) throw new Error(`${table}: ${error.message}`);
}

/** Put the practice back the way it was in `snap`. */
export async function restorePractice(practiceId: string, snap: PracticeSnapshot): Promise<void> {
  const now = await snapshotPractice(practiceId);

  // 1. Take away what was added since (children go with their parents).
  await del("practice_blocks", extra(snap.blocks, now.blocks));
  await del("block_segments", extra(snap.segments, now.segments));
  await del("segment_drills", extra(snap.drills, now.drills));
  await del("segment_drill_groups", extra(snap.groups, now.groups));

  // 2. Put back what was removed or changed, parents first. Re-read so
  //    rows that went with a deleted parent count as missing.
  const mid = await snapshotPractice(practiceId);
  await put("practice_blocks", changed(snap.blocks, mid.blocks));
  await put("block_segments", changed(snap.segments, mid.segments));
  await put("segment_drills", changed(snap.drills, mid.drills));
  await put("segment_drill_groups", changed(snap.groups, mid.groups));

  // 3. Group members: for any group whose people differ, swap the list.
  const want = new Map<string, string[]>(), have = new Map<string, string[]>();
  snap.members.forEach(m => want.set(m.group_id, [...(want.get(m.group_id) ?? []), m.player_id]));
  mid.members.forEach(m => have.set(m.group_id, [...(have.get(m.group_id) ?? []), m.player_id]));
  for (const g of snap.groups) {
    const a = (want.get(g.id) ?? []).slice().sort().join(","), b = (have.get(g.id) ?? []).slice().sort().join(",");
    if (a === b) continue;
    const { error: dErr } = await supabase.from("segment_drill_group_members").delete().eq("group_id", g.id);
    if (dErr) throw new Error(`group members: ${dErr.message}`);
    const ins = snap.members.filter(m => m.group_id === g.id);
    if (ins.length) {
      const { error } = await supabase.from("segment_drill_group_members").insert(ins);
      if (error) throw new Error(`group members: ${error.message}`);
    }
  }

  // 4. Rotation groups: (block, group number) is unique, so for any block
  //    whose rotation differs, clear it and write the old one back.
  const rotKey = (list: Row[], blockId: string) => JSON.stringify(list.filter(r => r.block_id === blockId));
  for (const b of snap.blocks) {
    if (rotKey(snap.rotations, b.id) === rotKey(mid.rotations, b.id)) continue;
    const { error: dErr } = await supabase.from("block_rotation_groups").delete().eq("block_id", b.id);
    if (dErr) throw new Error(`rotation groups: ${dErr.message}`);
    const ins = snap.rotations.filter(r => r.block_id === b.id);
    if (ins.length) {
      const { error } = await supabase.from("block_rotation_groups").insert(ins);
      if (error) throw new Error(`rotation groups: ${error.message}`);
    }
  }
}
