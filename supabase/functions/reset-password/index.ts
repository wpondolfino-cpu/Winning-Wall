// supabase/functions/reset-password/index.ts
//
// Resets one account's password to a fresh temporary one and returns it,
// so the coach can pass it on. The player sets their own at next login.
//
// Who can call it (by program, since SQL 225):
//   * a platform admin -> any account
//   * a program's coaches -> its players, and parents linked to its players
//   * a program's head coaches -> also its assistant coaches
//   * anyone else, or anyone outside that program -> refused
//
// The previous version checked nothing, so anyone holding the app's public
// key could reset any account -- including the admin's -- to the shared
// password printed on the login page.
//
// Body: { player_id: string, request_id?: string }
// Returns: { success: true, temp_password: string }
//
// Deploy: supabase functions deploy reset-password
// (or paste into Supabase -> Edge Functions -> reset-password -> Code).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// The server key. Prefers the new secret key (Settings > API Keys >
// "Publishable and secret API keys"), falling back to the legacy
// service_role key while that's still switched on.
function serverKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    if (typeof keys?.default === "string" && keys.default) return keys.default;
  } catch { /* not set */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Readable aloud to a player: Word-Word-1234. 40 x 40 x 9000 combinations,
// only valid until they log in and set their own.
const WORDS = [
  "Maple", "Tiger", "River", "Eagle", "Cedar", "Falcon", "Harbor", "Summit", "Comet", "Canyon",
  "Meadow", "Rocket", "Timber", "Orbit", "Glacier", "Thunder", "Willow", "Anchor", "Bison", "Coral",
  "Delta", "Ember", "Forest", "Granite", "Hawk", "Island", "Jaguar", "Lantern", "Marble", "Nova",
  "Otter", "Pepper", "Quartz", "Raven", "Saddle", "Tundra", "Violet", "Walnut", "Yarrow", "Zephyr",
];
function tempPassword(): string {
  const r = new Uint32Array(3);
  crypto.getRandomValues(r);
  const a = WORDS[r[0] % WORDS.length];
  let b = WORDS[r[1] % WORDS.length];
  if (b === a) b = WORDS[(r[1] + 1) % WORDS.length];
  const n = 1000 + (r[2] % 9000);
  return `${a}-${b}-${n}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { player_id, request_id } = await req.json();
    if (!player_id) return reply({ error: "Missing player_id" }, 400);

    const admin = createClient(
      Deno.env.get("PROJECT_URL") ?? Deno.env.get("SUPABASE_URL")!,
      // The new secret key first; the hand-set SERVICE_ROLE_KEY secret is no
      // longer needed and can be deleted once legacy keys are switched off.
      (Deno.env.get("SUPABASE_SECRET_KEYS") ? serverKey() : (Deno.env.get("SERVICE_ROLE_KEY") ?? serverKey())),
    );

    // ── Who is calling? ────────────────────────────────────────
    // The app's public key is also a valid token, so a token existing
    // proves nothing; it has to belong to a signed-in user.
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user: caller } } = token ? await admin.auth.getUser(token) : { data: { user: null } };
    if (!caller) return reply({ error: "Sign in as a coach to reset passwords." }, 401);

    // ── May they reset this person? ────────────────────────────
    // Platform admins: anyone. Otherwise only people in a program where
    // the caller is on staff (SQL 225 scopes the request list the same way):
    //   players            -> any coach on that program's staff
    //   assistant coaches  -> that program's head coaches
    //   parents of a player in the program (parent portal) -> any coach
    // Head coaches and platform admins only by a platform admin.
    const isPlatform = async (id: string) =>
      !!(await admin.from("platform_admins").select("user_id").eq("user_id", id).maybeSingle()).data;
    const callerIsPlatform = await isPlatform(caller.id);

    const { data: target } = await admin.from("profiles").select("role").eq("id", player_id).maybeSingle();
    if (!target) return reply({ error: "That account doesn't exist." }, 404);

    if (!callerIsPlatform) {
      if (await isPlatform(player_id)) return reply({ error: "Only a platform admin can reset that account." }, 403);
      const [{ data: mine }, { data: theirs }, { data: families }] = await Promise.all([
        admin.from("program_members").select("program_id, role").eq("user_id", caller.id).eq("status", "active").in("role", ["head_coach", "coach"]),
        admin.from("program_members").select("program_id, role").eq("user_id", player_id),
        admin.from("family_links").select("program_id").eq("parent_id", player_id),
      ]);
      const staffRole = new Map(((mine ?? []) as any[]).map(m => [m.program_id, m.role]));
      const allowed =
        ((theirs ?? []) as any[]).some(t => {
          const r = staffRole.get(t.program_id);
          if (!r) return false;
          if (t.role === "player") return true;
          if (t.role === "coach") return r === "head_coach";
          return false;                                  // another head coach
        })
        || ((families ?? []) as any[]).some(f => staffRole.has(f.program_id));
      if (!allowed) {
        const sameProgram = ((theirs ?? []) as any[]).some(t => staffRole.has(t.program_id));
        return reply({ error: sameProgram
          ? "Only a head coach can reset a coach's password."
          : "You can only reset passwords for people in your program." }, 403);
      }
    }

    // ── Reset ──────────────────────────────────────────────────
    const temp = tempPassword();
    const { error: resetError } = await admin.auth.admin.updateUserById(player_id, { password: temp });
    if (resetError) throw resetError;

    // Prompted to set their own at next login.
    await admin.from("profiles").update({ must_change_password: true }).eq("id", player_id);

    if (request_id) {
      await admin.from("password_reset_requests").update({ status: "done" }).eq("id", request_id).eq("player_id", player_id);
    }

    return reply({ success: true, temp_password: temp });
  } catch (e: any) {
    return reply({ error: e?.message ?? "Reset failed" }, 500);
  }
});
