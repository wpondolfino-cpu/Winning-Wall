// src/lib/templateSharing.ts
// Sending practice templates to other teams (SQL 237) -- the same way
// drills are shared (drillSharing.ts, SQL 218):
//
//   * Teams at the same school: picked from a list; their coaches see it at
//     the top of their Templates with Add to templates / No thanks.
//   * A coach at another school: a share code (TPL-7K4Q, good for 14 days)
//     they type into their Templates, or a link that fills it in.
//
// Adding makes the other team their own copy, made like a Shared Library
// template: blocks, minutes, drills and stations -- not your roster splits,
// groups, coaches or Coach notes. Until 237 is run, the lists come back empty.

import { supabase } from "./supabase";
import { getSendTargets, type SendTarget } from "./drillSharing";

export { getSendTargets, type SendTarget };

export interface TemplateSummary { title: string; blocks: number; minutes: number; drills: number; }
export interface InboxTemplate extends TemplateSummary { id: string; from: string; sent_at: string; }
export interface TemplateShareStatus { code: string | null; expires_at: string | null; sent_to: string[]; }
export type TemplateCodeLookup = ({ ok: true; from: string } & TemplateSummary) | { ok: false; why: string };

function fail(error: { message: string } | null, fallback: string): never {
  const msg = error?.message ?? fallback;
  throw new Error(/template_(send|share|code|inbox|pick)/.test(msg) && /function|schema/i.test(msg) ? "Run SQL 237 first, then try again." : msg);
}

/** "6 blocks · 1h 45m · 14 drills" */
export function summaryLine(s: TemplateSummary): string {
  const h = Math.floor(s.minutes / 60), m = s.minutes % 60;
  const time = h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
  return `${s.blocks} block${s.blocks === 1 ? "" : "s"} · ${time} · ${s.drills} drill${s.drills === 1 ? "" : "s"}`;
}

export async function sendTemplate(templateId: string, programIds: string[]): Promise<number> {
  const { data, error } = await supabase.rpc("template_send", { p_template: templateId, p_programs: programIds });
  if (error) fail(error, "Couldn't send it.");
  return (data ?? 0) as number;
}

/** The template's share code, making one if it doesn't have a live one. */
export async function getTemplateShareCode(templateId: string): Promise<{ code: string; expires_at: string }> {
  const { data, error } = await supabase.rpc("template_share_code", { p_template: templateId });
  if (error) fail(error, "Couldn't make a code.");
  return data as { code: string; expires_at: string };
}

/** The live code (if any) and the teams it's been sent to -- doesn't make a code. */
export async function getTemplateShareStatus(templateId: string): Promise<TemplateShareStatus | null> {
  const { data, error } = await supabase.rpc("template_share_status", { p_template: templateId });
  if (error) return null;
  return (data ?? null) as TemplateShareStatus | null;
}

export async function revokeTemplateShareCode(templateId: string): Promise<void> {
  const { error } = await supabase.rpc("template_share_revoke", { p_template: templateId });
  if (error) fail(error, "Couldn't turn the code off.");
}

/** The link to send with a code: opens Practices with the code filled in. */
export function templateShareLink(code: string): string {
  return `${window.location.origin}/?tab=practices&templatecode=${encodeURIComponent(code)}`;
}

/** Templates other teams at your school have sent, not yet answered. */
export async function getTemplateInbox(): Promise<InboxTemplate[]> {
  const { data, error } = await supabase.rpc("template_inbox");
  if (error) { console.warn("template_inbox:", error.message); return []; }
  return (data ?? []) as InboxTemplate[];
}

export async function pickSentTemplate(sendId: string, add: boolean): Promise<void> {
  const { error } = await supabase.rpc("template_pick", { p_send: sendId, p_add: add });
  if (error) fail(error, "Couldn't do that.");
}

export async function lookupTemplateCode(code: string): Promise<TemplateCodeLookup> {
  const { data, error } = await supabase.rpc("template_code_lookup", { p_code: code });
  if (error) return { ok: false, why: /function|schema/i.test(error.message) ? "Run SQL 237 first, then try again." : error.message };
  return data as TemplateCodeLookup;
}

export async function addTemplateFromCode(code: string): Promise<string> {
  const { data, error } = await supabase.rpc("template_code_add", { p_code: code });
  if (error) fail(error, "Couldn't add it.");
  return (data as { title: string }).title;
}

/** A code typed any which way ("tpl 7k4q", "7K4Q") made tidy. */
export function tidyTemplateCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const body = s.startsWith("TPL") ? s.slice(3) : s;
  return body ? `TPL-${body}` : "";
}
