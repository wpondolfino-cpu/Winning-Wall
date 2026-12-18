import { useEffect, useState, useRef, useCallback } from "react";
import type { ReactNode, ChangeEvent } from "react";
import { useAuth } from "./hooks/useAuth";
import { useWorkouts } from "./hooks/useWorkouts";
import { getMyScores, getAllScores, signOut, Score, Profile, getPlayerXp, getXpPerks, checkUnseenPerks, loadPeriodAnchor, supabase } from "./lib/supabase";
import { loadSeasonMode, effectiveModeFor } from "./lib/seasonMode";
import ProfileEditor from "./components/ProfileEditor";
import AvatarOnboardingPrompt from "./components/AvatarOnboardingPrompt";
import ProfilePage from "./components/ProfilePage";
import NotificationOptIn from "./components/NotificationOptIn";
import AnnouncementsBanner from "./components/AnnouncementsBanner";
import NotificationToggle from "./components/NotificationToggle";
import { ensurePushTag } from "./lib/onesignal";
import LoginPage from "./pages/LoginPage";
import WorkoutsPanel from "./components/WorkoutsPanel";
import CoachPanel from "./components/coach/CoachPanel";
import LeaderboardHub from "./components/LeaderboardHub";
import HallOfFame from "./components/HallOfFame";
import ProgressPanel from "./components/ProgressPanel";
import PlayersPanel from "./components/PlayersPanel";
import AdminPanel from "./components/AdminPanel";
import AdminSettings from "./components/AdminSettings";
import InstallPrompt from "./components/InstallPrompt";
import HeadCoachInvite from "./components/HeadCoachInvite";
import { readInviteToken } from "./lib/headCoachInvite";
import FamilyInvitePage from "./components/parent/FamilyInvitePage";
import ParentApp from "./components/parent/ParentApp";
import { readFamilyToken } from "./lib/family";
import ChangePassword from "./components/ChangePassword";
import ChallengesPanel from "./components/challenges/ChallengesPanel";
import PerkTutorial from "./components/PerkTutorial";
import LiftingPanel from "./components/lifting";
import AnnouncementPanel from "./components/coach/AnnouncementPanel";
import SendNotificationPanel from "./components/coach/SendNotificationPanel";
import NavReorderModal, { NavItemConfig, NavSection } from "./components/NavReorderModal";
import PracticeWeeksList from "./components/coach/PracticeWeeksList";
import DrillLibraryHub from "./components/coach/DrillLibraryHub";
import DrillLibrary from "./components/DrillLibrary";
import PlaysHub from "./components/plays/PlaysHub";
import GameStatsHub from "./components/game-stats/GameStatsHub";
import ScoutSheetsHub from "./components/scouting/ScoutSheetsHub";
import ScoutingPage from "./components/scouting/ScoutingPage";
import PageErrorBoundary from "./components/PageErrorBoundary";
import HelpButton from "./components/help/HelpButton";
import ProgramSwitcher from "./components/ProgramSwitcher";
import ViewAsBanner from "./components/ViewAsBanner";
import OfflineBar from "./components/OfflineBar";
import { useInSandbox } from "./lib/sandbox";
import { applyAppearance } from "./lib/theme";
import AppearancePicker from "./components/AppearancePicker";
import { currentViewAs } from "./lib/viewAs";
import { LiveBanner } from "./components/quizzes/LivePlayer";
import QuizzesPage, { QuizPrefill } from "./components/quizzes/QuizzesPage";
import PlayerQuizList from "./components/quizzes/PlayerQuizList";
import SchedulePage from "./components/schedule/SchedulePage";
import NavModeChangePopup from "./components/NavModeChangePopup";
import GameDaySheetsList from "./components/gameday/GameDaySheetsList";
import { confirmNavAway } from "./lib/navGuard";
import PlatformPage, { PlatformSection } from "./components/platform/PlatformPage";
import { loadFeaturesOff, tabsOff } from "./lib/features";
import { unreadMessages } from "./lib/messages";
import { staffUnread } from "./lib/staffMessages";
import CoachAnnouncements from "./components/messages/CoachAnnouncements";
import { warmForOffline } from "./lib/offlineWarmup";

type PlayerTab = "workouts" | "leaderboard" | "lifting" | "h2h" | "hof" | "profile" | "progress" | "library" | "plays" | "gamestats" | "scoutsheets" | "quizzes" | "schedule" | "practiceschedule" | "more";
// "playbooks" stays in these unions deliberately: a coach who reordered
// their nav has "playbooks" saved in nav_order, and resolveNavOrder reads
// those strings back. Dropping it from the type would break that read for
// anyone who customised their nav before Playbooks moved into Plays.
type CoachTab  = "schedule" | "workouts" | "leaderboard" | "players" | "hof" | "lifting" | "challenges" | "announcements" | "library" | "plays" | "playbooks" | "gamestats" | "scoutsheets" | "quizzes" | "gameday" | "practices" | "practicelibrary" | "settings" | "profile";
type AdminTab  = "platform" | "platform-schools" | "platform-trainers" | "platform-announcements" | "platform-messages" | "platform-library" | "platform-sandbox" | "schedule" | "workouts" | "leaderboard" | "players" | "hof" | "lifting" | "admin" | "settings" | "challenges" | "announcements" | "library" | "plays" | "playbooks" | "gamestats" | "scoutsheets" | "quizzes" | "gameday" | "practices" | "practicelibrary" | "profile";

// "Drill Library" and "Practice Drills" both sounded like a place drills
// live, so which held what was a guess. They're genuinely different things:
// a player drill is scored and ranks on a leaderboard, a team drill has a
// duration and group size and goes into a practice. The labels now say who
// each is for rather than describing the container.
const COACH_NAV_CONFIG: NavItemConfig[] = [
  { key: "workouts",      icon: "➕", label: "Manage Workouts",   section: "offseason" },
  { key: "leaderboard",   icon: "🏆", label: "Leaderboard",       section: "offseason" },
  { key: "lifting",       icon: "💪", label: "Lifting Programs",  section: "offseason" },
  { key: "challenges",    icon: "⚔️", label: "Challenges",        section: "offseason" },
  { key: "hof",           icon: "👑", label: "Hall of Fame",      section: "offseason" },
  { key: "plays",         icon: "🏀", label: "Plays",             section: "inseason" },
  { key: "schedule",      icon: "📆", label: "Schedule",          section: "always" },
  { key: "practices",     icon: "🗓️", label: "Practices",         section: "inseason" },
  // One Drill Library (team drills, player drills, categories & tags).
  // It took over this key so saved sidebar orders keep its spot; the old
  // "library" (Player Drills) item folded into it.
  { key: "practicelibrary", icon: "📚", label: "Drill Library",   section: "always" },
  { key: "gamestats",     icon: "📊", label: "Analytics",         section: "inseason" },
  // Calendar (who scouts which game) + Scout Sheets, as two tabs.
  { key: "scoutsheets",   icon: "🔎", label: "Scouting",          section: "inseason" },
  { key: "quizzes",       icon: "📝", label: "Quizzes",           section: "inseason" },
  { key: "gameday",       icon: "📋", label: "Game Day",          section: "inseason" },
  { key: "players",       icon: "👥", label: "Players & Coaches", section: "always" },
  { key: "announcements", icon: "📢", label: "Announcements",     section: "always" },
  { key: "settings",      icon: "⚙️", label: "Settings",          section: "always" },
  { key: "profile",       icon: "👤", label: "My Profile",        section: "always" },
];
// The default order is A–Z within each group (In-season, Offseason and the
// always-shown items). Anyone who has rearranged their sidebar keeps their
// own order; this only decides where things start.
const byLabel = (a: NavItemConfig, b: NavItemConfig) => a.label.localeCompare(b.label);
const COACH_NAV_DEFAULT_ORDER = [...COACH_NAV_CONFIG].sort(byLabel).map(i => i.key);

const ADMIN_NAV_CONFIG: NavItemConfig[] = [
  { key: "workouts",      icon: "➕", label: "Manage Workouts",   section: "offseason" },
  { key: "leaderboard",   icon: "🏆", label: "Leaderboard",       section: "offseason" },
  { key: "lifting",       icon: "💪", label: "Lifting Programs",  section: "offseason" },
  { key: "challenges",    icon: "⚔️", label: "Challenges",        section: "offseason" },
  { key: "hof",           icon: "👑", label: "Hall of Fame",      section: "offseason" },
  { key: "admin",         icon: "👑", label: "Admin",             section: "offseason" },
  { key: "plays",         icon: "🏀", label: "Plays",             section: "inseason" },
  { key: "schedule",      icon: "📆", label: "Schedule",          section: "always" },
  { key: "practices",     icon: "🗓️", label: "Practices",         section: "inseason" },
  // One Drill Library (team drills, player drills, categories & tags).
  // It took over this key so saved sidebar orders keep its spot; the old
  // "library" (Player Drills) item folded into it.
  { key: "practicelibrary", icon: "📚", label: "Drill Library",   section: "always" },
  { key: "gamestats",     icon: "📊", label: "Analytics",         section: "inseason" },
  // Calendar (who scouts which game) + Scout Sheets, as two tabs.
  { key: "scoutsheets",   icon: "🔎", label: "Scouting",          section: "inseason" },
  { key: "quizzes",       icon: "📝", label: "Quizzes",           section: "inseason" },
  { key: "gameday",       icon: "📋", label: "Game Day",          section: "inseason" },
  { key: "players",       icon: "👥", label: "Players & Coaches", section: "always" },
  { key: "announcements", icon: "📢", label: "Announcements",     section: "always" },
  { key: "settings",      icon: "⚙️", label: "Settings",          section: "always" },
  { key: "profile",       icon: "👤", label: "My Profile",        section: "always" },
];
const ADMIN_NAV_DEFAULT_ORDER = [...ADMIN_NAV_CONFIG].sort(byLabel).map(i => i.key);

// ── Tab ↔ address bar ─────────────────────────────────────────
// The app has no router: the open tab is just a value in state, so the
// browser never saw a page change and Back jumped straight out of the
// app. The open tab is now mirrored into ?tab= and every tab change adds
// a history entry, so Back/Forward move between tabs and a refresh
// reopens the same tab (at its main page -- only the tab is recorded).
//
// ?tab= rather than #tab: Supabase puts invite/reset tokens in the hash,
// and useAuth reads the hash to find them.
//
// Each role only accepts its own tabs, so a player opening a coach link
// just lands on their default page. "playbooks" is left out on purpose:
// it survives in the tab unions for saved nav orders but renders nothing.
const PLAYER_URL_TABS = new Set<string>([
  "schedule", "workouts", "leaderboard", "h2h", "plays", "gamestats",
  "scoutsheets", "quizzes", "lifting", "progress", "hof", "profile", "library", "more",
]);
// "library" (the old Player Drills page) stays a valid address so old
// links land on the Drill Library's Player drills tab.
const COACH_URL_TABS = new Set<string>([...COACH_NAV_DEFAULT_ORDER, "library"]);
// "platform" is the platform admin's page (reached from the program
// switcher, not the nav); the page itself is only rendered for them.
const PLATFORM_TABS = ["platform", "platform-schools", "platform-trainers", "platform-announcements", "platform-messages", "platform-library", "platform-sandbox"];
const ADMIN_URL_TABS = new Set<string>([...ADMIN_NAV_DEFAULT_ORDER, ...PLATFORM_TABS, "library"]);

function urlTabsForRole(role: string | undefined): Set<string> | null {
  if (role === "player") return PLAYER_URL_TABS;
  if (role === "coach") return COACH_URL_TABS;
  if (role === "admin") return ADMIN_URL_TABS;
  return null;
}

function readTabFromUrl(): string | null {
  try { return new URLSearchParams(window.location.search).get("tab"); }
  catch { return null; }
}

function initialTabFromUrl<T extends string>(valid: Set<string>, fallback: T): T {
  const t = readTabFromUrl();
  return t && valid.has(t) ? (t as T) : fallback;
}

/**
 * The page a user lands on when the app opens without a tab in the
 * address. Coaches/admins choose theirs (profiles.nav_home, falling back
 * to Manage Workouts if unset or no longer a real tab). Players' is set
 * by season mode: Schedule in-season, Workouts offseason.
 */
function homeTabFor(profile: Profile | null | undefined): string {
  if (!profile) return "workouts";
  if (profile.role === "player") {
    return effectiveModeFor(profile) === "inseason" ? "schedule" : "workouts";
  }
  const chosen = (profile as any).nav_home as string | null | undefined;
  const valid = urlTabsForRole(profile.role);
  return chosen && valid?.has(chosen) ? chosen : "workouts";
}

export default function App() {
  const { user, profile, authState, linkNotice, clearLinkNotice } = useAuth();
  const { workouts, refresh: refreshWorkouts } = useWorkouts();
  // The platform admin's sandbox (migration 198): gold bar on every page.
  const inSandbox = useInSandbox(user?.id);
  // Light / dark: the account's choice. While viewing as someone else, your
  // own choice stays (it's already on this device from before you went in).
  useEffect(() => {
    if (!profile || currentViewAs(user?.id)) return;
    applyAppearance((profile as any).appearance ?? "dark");
  }, [profile, user?.id]);
  const [myScores, setMyScores]     = useState<Score[]>([]);
  const [allScores, setAllScores]   = useState<Score[]>([]);
  const [playerTab, setPlayerTab]   = useState<PlayerTab>(() => initialTabFromUrl<PlayerTab>(PLAYER_URL_TABS, "workouts"));
  const swipeTabs: PlayerTab[]        = ["workouts", "leaderboard", "h2h", "lifting", "more"];
  const touchStartX                   = useRef(0);
  const pullStartY                    = useRef(0);
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing]   = useState(false);

  const [newPerkCount, setNewPerkCount] = useState(0);
  const [perkToast, setPerkToast]       = useState("");

  function handleSwipeStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0].clientX;
    pullStartY.current  = e.touches[0].clientY;
  }
  function handleSwipeMove(e: React.TouchEvent) {
    if (refreshing) return;
    const dy = e.touches[0].clientY - pullStartY.current;
    const dx = Math.abs(touchStartX.current - e.touches[0].clientX);
    if (dy > 0 && dx < 30 && (e.currentTarget as HTMLElement).scrollTop === 0) {
      setPullDistance(Math.min(dy * 0.4, 70));
    }
  }

  async function handleSwipeEnd(e: React.TouchEvent) {
    const diffX = touchStartX.current - e.changedTouches[0].clientX;
    const diffY = e.changedTouches[0].clientY - pullStartY.current;
    if (diffY > 60 && Math.abs(diffX) < 30 && pullDistance > 40) {
      setPullDistance(0); setRefreshing(true);
      await loadMyScores();
      setTimeout(() => setRefreshing(false), 600);
      return;
    }
    setPullDistance(0);
    if (Math.abs(diffX) < 60) return;
    const idx = swipeTabs.indexOf(playerTab);
    if (idx === -1) return;
    if (diffX > 0 && idx < swipeTabs.length - 1) setPlayerTab(swipeTabs[idx + 1]);
    if (diffX < 0 && idx > 0) setPlayerTab(swipeTabs[idx - 1]);
  }

  const [coachTab, setCoachTab]     = useState<CoachTab>(() => initialTabFromUrl<CoachTab>(COACH_URL_TABS, "workouts"));
  const [adminTab, setAdminTab]     = useState<AdminTab>(() => initialTabFromUrl<AdminTab>(ADMIN_URL_TABS, "workouts"));
  // Pages hidden because their feature group is switched off for this
  // program (Platform page). Loaded once per program; switching programs
  // reloads the app.
  const [offTabs, setOffTabs] = useState<Set<string>>(new Set());
  // Unread messages with Winning Wall: for the platform admin, from every
  // program's head coaches; for a head coach, replies in their program.
  const [msgUnread, setMsgUnread] = useState(0);
  const refreshMsgUnread = () => { unreadMessages().then(setMsgUnread).catch(() => {}); };
  // Unread staff messages (migration 203): head coaches and assistants.
  const [staffUnreadCount, setStaffUnreadCount] = useState(0);
  const refreshStaffUnread = () => { staffUnread().then(setStaffUnreadCount).catch(() => {}); };
  useEffect(() => {
    const role = (profile as any)?.role;
    if (role !== "admin" && role !== "coach") return;
    refreshStaffUnread();
    const t = setInterval(refreshStaffUnread, 120000);
    return () => clearInterval(t);
  }, [(profile as any)?.role, (profile as any)?.active_program_id]);
  useEffect(() => {
    if ((profile as any)?.role !== "admin") return;
    refreshMsgUnread();
    const t = setInterval(refreshMsgUnread, 120000);
    return () => clearInterval(t);
  }, [(profile as any)?.role, (profile as any)?.active_program_id]);
  useEffect(() => {
    const pid = (profile as any)?.active_program_id as string | null | undefined;
    loadFeaturesOff(pid).then(off => setOffTabs(tabsOff(off))).catch(() => setOffTabs(new Set()));
  }, [(profile as any)?.active_program_id]);
  // A playbook's "Make quiz" / "Open quiz" hands off to the Quizzes page.
  const [quizPrefill, setQuizPrefill] = useState<QuizPrefill | null>(null);
  // Set when a Schedule row routes to another tab, so that tab can open
  // the specific practice or game rather than just its list. Cleared by
  // any sidebar/bottom-bar click and by Back/Forward -- it used to never
  // be cleared, so Practices kept reopening the last practice opened from
  // Schedule instead of showing the list.
  const [scheduleTarget, setScheduleTarget] = useState<{ practiceId?: string; gameId?: string; sheetId?: string; view?: string } | null>(null);
  // Bumped by every sidebar/bottom-bar click. It keys the panel area, so
  // clicking the tab you're already in remounts it at its main page
  // (e.g. out of an open practice and back to the practice list).
  const [navNonce, setNavNonce] = useState(0);
  const [coachNavOrder, setCoachNavOrder] = useState<string[]>(COACH_NAV_DEFAULT_ORDER);
  const [adminNavOrder, setAdminNavOrder] = useState<string[]>(ADMIN_NAV_DEFAULT_ORDER);
  const [navSections, setNavSections] = useState<Record<string, NavSection>>({});
  const [navExpanded, setNavExpanded] = useState<{ inseason: boolean; offseason: boolean }>({ inseason: true, offseason: true });
  const [showReorderModal, setShowReorderModal] = useState(false);
  const [deepLinkWorkoutId, setDeepLinkWorkoutId] = useState<string | null>(null);
  // Set when a drill was opened from Player Drills, so closing it without
  // logging goes back there instead of leaving the player on Workouts.
  const [returnToLibrary, setReturnToLibrary] = useState(false);
  // The "score logged" message, shown above whichever page the player is on.
  const [logToast, setLogToast] = useState("");
  const logToastTimer = useRef<number | undefined>(undefined);
  function showLogToast(msg: string) {
    setLogToast(msg);
    window.clearTimeout(logToastTimer.current);
    logToastTimer.current = window.setTimeout(() => setLogToast(""), 3500);
  }
  const [challengePrefillWorkoutId, setChallengePrefillWorkoutId] = useState<string | null>(null);
  const [pendingChallenges, setPendingChallenges] = useState(0);
  const [pendingApprovals, setPendingApprovals]   = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [playerXp, setPlayerXp]       = useState(0);
  const [xpPerks, setXpPerks]         = useState<any[]>([]);
  const [xpEnabled, setXpEnabled]     = useState(true);
  const [localProfile, setLocalProfile] = useState<Profile | null>(null);

  // Leaving for any other page cancels the return trip.
  useEffect(() => { if (playerTab !== "workouts" && playerTab !== "library") setReturnToLibrary(false); }, [playerTab]);

  useEffect(() => { loadPeriodAnchor().catch(console.error); }, []);
  // A player's landing page depends on season mode, which loads after the
  // app starts -- landing waits for this so an in-season player doesn't
  // open on Workouts just because the mode hadn't arrived yet.
  const [seasonModeReady, setSeasonModeReady] = useState(false);
  useEffect(() => {
    loadSeasonMode()
      .catch(console.error)
      .finally(() => setSeasonModeReady(true));
  }, []);
  // Coach/admin home page (profiles.nav_home). Null = Manage Workouts.
  const [navHome, setNavHome] = useState<string | null>(null);
  const [navHomeSaved, setNavHomeSaved] = useState(false);

  // Reset XP/perks state the instant the logged-in user changes, so a newly
  // created account can never briefly inherit stale XP/perk data left over
  // from a previous session in the same tab (which could otherwise cause
  // PerkTutorial to fire incorrectly before the new account's real data loads).
  useEffect(() => {
    setPlayerXp(0);
    setXpPerks([]);
  }, [user?.id]);

  useEffect(() => {
    if (!profile) return;
    const saved = (profile as any).nav_order as string[] | null;
    const savedSections = (profile as any).nav_sections as Record<string, NavSection> | null;
    const savedExpanded = (profile as any).nav_expanded as { inseason: boolean; offseason: boolean } | null;
    setNavSections(savedSections ?? {});
    setNavHome(((profile as any).nav_home as string | null) ?? null);
    setNavExpanded(savedExpanded ?? { inseason: true, offseason: true });
    if (profile.role === "coach") {
      const validKeys = new Set(COACH_NAV_DEFAULT_ORDER);
      const merged = saved
        ? [...new Set(saved.filter(k => validKeys.has(k))), ...COACH_NAV_DEFAULT_ORDER.filter(k => !saved.includes(k))]
        : COACH_NAV_DEFAULT_ORDER;
      setCoachNavOrder(merged);
    } else if (profile.role === "admin") {
      const validKeys = new Set(ADMIN_NAV_DEFAULT_ORDER);
      const merged = saved
        ? [...new Set(saved.filter(k => validKeys.has(k))), ...ADMIN_NAV_DEFAULT_ORDER.filter(k => !saved.includes(k))]
        : ADMIN_NAV_DEFAULT_ORDER;
      setAdminNavOrder(merged);
    }
  }, [profile]);

  // Resolves an item's section: per-user override if one was ever saved
  // (from dragging across zones in NavReorderModal), else its config default.
  function resolveSection(item: NavItemConfig): NavSection {
    return navSections[item.key] ?? item.section;
  }

  async function toggleNavExpanded(section: "inseason" | "offseason") {
    const next = { ...navExpanded, [section]: !navExpanded[section] };
    setNavExpanded(next);
    if (user) await supabase.from("profiles").update({ nav_expanded: next }).eq("id", user.id);
  }

  function renderGroupedNav(navOrder: string[], navConfig: NavItemConfig[], activeKey: string, onSelect: (key: string) => void) {
    const grouped: Record<NavSection, NavItemConfig[]> = { inseason: [], offseason: [], always: [] };
    navOrder.forEach(key => {
      if (offTabs.has(key)) return;   // feature switched off for this program
      const item = navConfig.find(i => i.key === key);
      if (item) grouped[resolveSection(item)].push(item);
    });
    const renderItem = (item: NavItemConfig) => (
      <div key={item.key} className={`nav-item ${activeKey === item.key ? "active" : ""}`}
        onClick={() => {
          if (!navigateFromNav(() => onSelect(item.key))) return;
          if (item.key === "players") setPendingApprovals(0);
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}>
        <span className="nav-icon">{item.icon}</span> {item.label}
        {item.key === "announcements" && msgUnread + staffUnreadCount > 0 && <span aria-label={`${msgUnread + staffUnreadCount} unread messages`} style={{ marginLeft: 6, background: "#ff3c3c", color: "#fff", borderRadius: "50%", width: 18, height: 18, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700 }}>{msgUnread + staffUnreadCount}</span>}
        {item.key === "players" && pendingApprovals > 0 && <span style={{ marginLeft: 6, background: "#ff3c3c", color: "#fff", borderRadius: "50%", width: 18, height: 18, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700 }}>{pendingApprovals}</span>}
      </div>
    );
    const sectionHeader = (label: string, section: "inseason" | "offseason") => (
      <div onClick={() => toggleNavExpanded(section)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 14px", fontSize: 11, fontWeight: 700, letterSpacing: 0.5, color: "var(--muted)", cursor: "pointer", userSelect: "none" }}>
        {label} <span style={{ fontSize: 10 }}>{navExpanded[section] ? "▲" : "▼"}</span>
      </div>
    );
    return (
      <>
        {grouped.inseason.length > 0 && (
          <>
            {sectionHeader("IN-SEASON", "inseason")}
            {navExpanded.inseason && grouped.inseason.map(renderItem)}
          </>
        )}
        {grouped.offseason.length > 0 && (
          <>
            {sectionHeader("OFFSEASON", "offseason")}
            {navExpanded.offseason && grouped.offseason.map(renderItem)}
          </>
        )}
        {grouped.always.length > 0 && <div style={{ height: 1, background: "var(--border)", margin: "8px 4px" }} />}
        {grouped.always.map(renderItem)}
      </>
    );
  }

  useEffect(() => {
    if (user && profile?.role === "player") loadMyScores();
    if (user && (profile?.role === "coach" || profile?.role === "admin")) loadAllScores();
  }, [user, profile]);

  // Self-heal push subscriptions: if this device already granted browser
  // notification permission but never got fully opted in on OneSignal's
  // backend (e.g. from earlier testing), fix it silently on load.
  useEffect(() => {
    // Never register this device to a test account (View as), or your own
    // notifications would stop arriving here.
    if (profile?.is_test || currentViewAs(user?.id)) return;
    if (user && (profile?.role === "player" || profile?.role === "coach" || profile?.role === "admin" || profile?.role === "parent")) ensurePushTag(user.id);
  }, [user, profile]);

  // Save plays, practices and game-day sheets on this device while there's a
  // connection, so they open in a gym with no wifi (offlineWarmup.ts). A few
  // seconds after opening, then every 15 minutes and whenever wifi returns.
  useEffect(() => {
    if (!user || !profile?.role || currentViewAs(user.id)) return;
    const role = profile.role;
    const run = () => { void warmForOffline(role); };
    const first = window.setTimeout(run, 4000);
    const every = window.setInterval(run, 15 * 60 * 1000);
    window.addEventListener("online", run);
    return () => { window.clearTimeout(first); window.clearInterval(every); window.removeEventListener("online", run); };
  }, [user?.id, profile?.role]);

  // "Last seen": opening the app counts as checking in (migration 153).
  // Written at most once a day, so it costs nothing noticeable.
  useEffect(() => {
    if (!user || !profile) return;
    const today = new Date().toDateString();
    if (profile.last_seen_at && new Date(profile.last_seen_at).toDateString() === today) return;
    supabase.from("profiles").update({ last_seen_at: new Date().toISOString() }).eq("id", user.id)
      .then(({ error }) => { if (error) console.error("Couldn't record last seen:", error); });
  }, [user?.id, profile?.id]);

  const checkNewPerks = useCallback(async () => {
    if (!user || profile?.role !== "player") return;
    try {
      const [xp, perks] = await Promise.all([getPlayerXp(user.id), getXpPerks()]);
      setPlayerXp(xp); setXpPerks(perks); // keep PerkTutorial's props live as XP actually changes
      const unseen = await checkUnseenPerks(user.id, xp, perks);
      if (unseen.length > 0) {
        setNewPerkCount(unseen.length);
        const PERK_NAMES: Record<string, string> = {
          challenges_unlocked: "⚔️ Challenges Unlocked",
          team_eligible:       "👥 Team Eligible",
          streak_shield:       "🛡️ Streak Shield",
          team_bonus:          "⚡ Team Boost",
          score_boost:         "💪 Score Boost",
        };
        const name = PERK_NAMES[unseen[0]] ?? "New Perk";
        setPerkToast(`🎁 ${name} — check your Profile!`);
        setTimeout(() => setPerkToast(""), 4000);
      } else {
        setNewPerkCount(0);
      }
    } catch (e) { console.error("checkNewPerks error:", e); }
  }, [user, profile]);

  useEffect(() => {
    if (!user) return;
    async function checkPendingApprovals() {
      const { supabase: sb } = await import("./lib/supabase");
      const { count: pendingCount } = await sb.from("profiles").select("id", { count: "exact", head: true }).in("role", ["pending_player", "pending_coach"]);
      const { count: resetCount } = await sb.from("password_reset_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
      setPendingApprovals((pendingCount ?? 0) + (resetCount ?? 0));
    }
    checkPendingApprovals();
    const approvalInterval = setInterval(checkPendingApprovals, 60000);
    return () => clearInterval(approvalInterval);
  }, [user]);

  useEffect(() => {
    if (!user || profile?.role !== "player") return;
    async function checkChallenges() {
      const { supabase: sb } = await import("./lib/supabase");
      const { count } = await sb.from("challenges").select("id", { count: "exact", head: true }).eq("opponent_id", user!.id).eq("status", "pending").eq("opponent_seen", false);
      const { data: newTeam } = await sb.from("team_competitions").select("id,created_at").eq("is_active", true).gte("created_at", new Date(Date.now() - 86400000).toISOString()).single();
      const dismissedTeamId = localStorage.getItem("dismissed_team_notif");
      const teamNotif = (newTeam && newTeam.id !== dismissedTeamId) ? 1 : 0;
      setPendingChallenges((count ?? 0) + teamNotif);
    }
    checkChallenges();
    const interval = setInterval(checkChallenges, 30000);
    if (user && profile?.role === "player") {
      (async () => {
        const [xp, perks] = await Promise.all([getPlayerXp(user.id), getXpPerks()]);
        setPlayerXp(xp); setXpPerks(perks);
        const xpEnabledPerk = perks.find((p: any) => p.perk_key === "_xp_enabled");
        setXpEnabled(xpEnabledPerk?.xp_required !== 0);
        checkNewPerks();
      })();
    }
    return () => clearInterval(interval);
  }, [user, profile]);

  async function loadMyScores() {
    if (!user) return;
    setMyScores(await getMyScores(user.id));
    checkNewPerks();
  }
  async function loadAllScores() { setAllScores(await getAllScores()); }
  function handleProfileUpdated(updates: Partial<Profile>) {
    // Only ever merge into THIS account's profile. A leftover edit from
    // whoever was signed in before must never be the base.
    setLocalProfile(prev => ({ ...(prev && prev.id === profile?.id ? prev : profile!), ...updates }));
  }

  // Local edits belong to one account. Signing out and in as someone else
  // in the same tab used to keep the previous account's edited profile on
  // screen -- so every account showed the same name and avatar, and edits
  // were sent against the wrong account's id.
  useEffect(() => { setLocalProfile(null); }, [user?.id]);

  // ── Browser history sync (see the note above PLAYER_URL_TABS) ──
  const activeRole = profile?.role;
  const currentTab: string | null =
    activeRole === "player" ? playerTab :
    activeRole === "coach"  ? coachTab  :
    activeRole === "admin"  ? adminTab  : null;
  const currentTabRef = useRef<string | null>(currentTab);
  currentTabRef.current = currentTab;

  // Every page shares one scrolling container (.main-content), and nothing
  // used to reset it, so a new page opened wherever the last one was left
  // -- at the bottom, if you'd scrolled down. New page, back to the top.
  // window too, for any layout where the body is what scrolls.
  const mainContentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mainContentRef.current) mainContentRef.current.scrollTop = 0;
    window.scrollTo(0, 0);
  }, [currentTab]);
  const activeRoleRef = useRef(activeRole);
  activeRoleRef.current = activeRole;
  const lastSyncedTabRef = useRef<string | null>(null);
  // Position of the current entry among this app's history entries. Kept
  // in each entry's state so a cancelled Back can be undone exactly.
  const historyIdxRef = useRef(0);
  const changeFromPopRef = useRef(false);
  // Landing: once per sign-in, pick the opening tab -- the one in the
  // address if it's valid for this role, otherwise the user's home page.
  const landingDoneRef = useRef(false);
  // The tab we were on when landing redirected. While we're still on it,
  // the redirect hasn't rendered yet, so don't record it in history.
  const landingFromRef = useRef<string | null>(null);

  useEffect(() => {
    if (!currentTab) {
      lastSyncedTabRef.current = null;
      landingDoneRef.current = false;
      landingFromRef.current = null;
      return;
    }
    if (!landingDoneRef.current) {
      if (activeRole === "player" && !seasonModeReady) return;
      landingDoneRef.current = true;
      const valid = urlTabsForRole(activeRole);
      const urlTab = readTabFromUrl();
      const landing = urlTab && valid?.has(urlTab) ? urlTab : homeTabFor(profile);
      if (landing !== currentTab) {
        landingFromRef.current = currentTab;
        if (activeRole === "player") setPlayerTab(landing as PlayerTab);
        else if (activeRole === "coach") setCoachTab(landing as CoachTab);
        else if (activeRole === "admin") setAdminTab(landing as AdminTab);
        return;
      }
    }
    if (landingFromRef.current !== null) {
      if (currentTab === landingFromRef.current) return;
      landingFromRef.current = null;
    }
    const url = new URL(window.location.href);
    url.searchParams.set("tab", currentTab);
    if (lastSyncedTabRef.current === null) {
      // First sync after sign-in or a refresh: replace, don't add, so
      // Back from the first screen still leaves the app normally. A
      // refreshed entry keeps its old position.
      const existingIdx = window.history.state?.wwIdx;
      historyIdxRef.current = typeof existingIdx === "number" ? existingIdx : 0;
      window.history.replaceState({ wwTab: currentTab, wwIdx: historyIdxRef.current }, "", url);
    } else if (changeFromPopRef.current) {
      // Back/Forward already moved the browser to this entry.
    } else if (lastSyncedTabRef.current !== currentTab) {
      historyIdxRef.current += 1;
      window.history.pushState({ wwTab: currentTab, wwIdx: historyIdxRef.current }, "", url);
    }
    changeFromPopRef.current = false;
    lastSyncedTabRef.current = currentTab;
    // profile is read only on the landing pass, which is keyed by
    // currentTab/seasonModeReady; re-running on every profile change
    // would do nothing but repeat the no-op sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab, seasonModeReady]);

  useEffect(() => {
    function onPopState(e: PopStateEvent) {
      const role = activeRoleRef.current;
      const valid = urlTabsForRole(role);
      if (!valid) return;
      const state = e.state as { wwTab?: unknown; wwIdx?: unknown } | null;
      const target = typeof state?.wwTab === "string" ? state.wwTab : readTabFromUrl();
      const targetIdx = typeof state?.wwIdx === "number" ? state.wwIdx : null;
      if (!target || !valid.has(target) || target === currentTabRef.current) {
        if (targetIdx !== null) historyIdxRef.current = targetIdx;
        return;
      }
      if (!confirmNavAway()) {
        // The browser has already moved; step back to the entry for the
        // screen we're staying on so the address bar still matches it.
        if (targetIdx !== null) {
          const delta = historyIdxRef.current - targetIdx;
          if (delta !== 0) window.history.go(delta);
        }
        return;
      }
      if (targetIdx !== null) historyIdxRef.current = targetIdx;
      changeFromPopRef.current = true;
      setScheduleTarget(null);
      if (role === "player") setPlayerTab(target as PlayerTab);
      else if (role === "coach") setCoachTab(target as CoachTab);
      else if (role === "admin") setAdminTab(target as AdminTab);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  async function saveNavHome(key: string) {
    if (!user) return;
    const previous = navHome;
    const value = key === "workouts" ? null : key;
    setNavHome(value);
    setNavHomeSaved(false);
    const { error } = await supabase.from("profiles").update({ nav_home: value }).eq("id", user.id);
    if (error) {
      setNavHome(previous);
      alert(`Couldn't save your home page: ${error.message}`);
      return;
    }
    setNavHomeSaved(true);
    setTimeout(() => setNavHomeSaved(false), 2000);
  }

  function renderHomePagePicker(navOrder: string[], navConfig: NavItemConfig[]) {
    const options = navOrder
      .map(k => navConfig.find(i => i.key === k))
      .filter((i): i is NavItemConfig => !!i);
    const current = navHome && options.some(o => o.key === navHome) ? navHome : "workouts";
    return (
      <div style={{ marginBottom: 20 }}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>🏠 Home page</div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <select
            value={current}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => saveNavHome(e.target.value)}
            style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontSize: 13, fontFamily: "inherit", minWidth: 200 }}
          >
            {options.map(o => (
              <option key={o.key} value={o.key}>{o.icon} {o.label}</option>
            ))}
          </select>
          {navHomeSaved && <span style={{ fontSize: 12, color: "var(--muted)" }}>✓ Saved</span>}
        </div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>
          Where the app opens when you launch it or sign in. Refreshing keeps you on the page you're on.
        </div>
      </div>
    );
  }

  /**
   * Every sidebar / bottom-bar click goes through here: checks nothing
   * unsaved is about to be lost, forgets any Schedule deep link, and
   * remounts the panel area so even the current tab opens at its main page.
   * Returns false if the user chose to stay.
   */
  function navigateFromNav(apply: () => void): boolean {
    if (!confirmNavAway()) return false;
    // A tap made before landing resolved (season mode still loading) wins.
    landingDoneRef.current = true;
    setScheduleTarget(null);
    setNavNonce((n: number) => n + 1);
    apply();
    return true;
  }

  if (authState === "loading") {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#0a0c14", flexDirection: "column", gap: 16 }}>
        <img src="/logo.png" alt="Bombardiers" style={{ height: 80, objectFit: "contain", opacity: 0.8 }} />
        <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>
      </div>
    );
  }
  // A note about a sign-in link just opened ("you're now signed in as…", "that link expired"), over whatever screen shows.
  const notice = linkNotice ? (
    <div role="status" style={{ position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 3000, width: "min(560px, calc(100vw - 24px))",
      background: "#1c2742", border: "1px solid rgba(147,180,255,0.45)", color: "#eef2ff", borderRadius: 12, padding: "12px 14px",
      display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: 1.45, boxShadow: "0 8px 24px rgba(0,0,0,0.35)" }}>
      <span style={{ flex: 1 }}>{linkNotice}</span>
      <button onClick={clearLinkNotice} aria-label="Dismiss" style={{ background: "transparent", border: 0, color: "inherit", fontSize: 16, cursor: "pointer", lineHeight: 1 }}>✕</button>
    </div>
  ) : null;
  const withNotice = (el: ReactNode) => <>{notice}{el}</>;

  // A head-coach invite link (?invite=…) shows its own welcome page, signed in or not.
  const inviteToken = readInviteToken();
  if (inviteToken) return withNotice(<HeadCoachInvite token={inviteToken} userEmail={user?.email ?? null} userName={profile?.name ?? null} />);
  // A family link (?family=…, SQL 222): a parent joins to follow a player.
  const familyToken = readFamilyToken();
  if (familyToken) return withNotice(<FamilyInvitePage token={familyToken} userEmail={user?.email ?? null} userName={profile?.name ?? null} userRole={profile?.role ?? null} />);

  if (authState === "invite") return withNotice(<ChangePassword title="Welcome to Winning Wall! 🦅" subtitle="Your account is ready. Please create your own personal password before continuing." onComplete={() => window.location.reload()} />);
  if (authState === "recovery") return withNotice(<ChangePassword title="Reset Your Password" subtitle="Enter your new password below." onComplete={() => window.location.reload()} />);
  if (!user || !profile) return withNotice(<LoginPage />);
  if (profile.must_change_password === true) return withNotice(<ChangePassword title="Welcome to Winning Wall! 🦅" subtitle="Your account was set up by a coach. Please create your own personal password before continuing." onComplete={() => window.location.reload()} />);

  // Parents get their own small app: their child's schedule, announcements
  // for families, and reporting an absence. Nothing else.
  if (profile.role === "parent") return withNotice(<ParentApp parentId={profile.id} parentName={profile.name} isTest={!!profile.is_test} />);

  if (profile.role === "pending_player" || profile.role === "pending_coach") {
    const isCoachRequest = profile.role === "pending_coach";
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#0a0c14", flexDirection: "column", gap: 20, padding: 24 }}>
        <img src="/logo.png" alt="Winning Wall" style={{ height: 80, objectFit: "contain", opacity: 0.9 }} />
        <div style={{ textAlign: "center", maxWidth: 400 }}>
          <div style={{ fontSize: 32 }}>⏳</div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 28, color: "#f0c040", letterSpacing: 1, marginTop: 10 }}>Awaiting Approval</div>
          <div style={{ fontSize: 14, color: "var(--muted)", marginTop: 12, lineHeight: 1.7 }}>
            Your {isCoachRequest ? "coach" : "player"} account is pending approval{isCoachRequest ? " from an admin" : " from a coach or admin"}. You'll be able to log in once approved. Check back soon!
          </div>
          <button onClick={signOut} style={{ marginTop: 24, background: "var(--surface2)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 24px", fontSize: 14, fontFamily: "inherit", cursor: "pointer" }}>Sign Out</button>
        </div>
      </div>
    );
  }

  // A local copy only counts if it's this account's.
  const ownLocalProfile = localProfile && localProfile.id === profile.id ? localProfile : null;
  if (profile.role === "player" && !(ownLocalProfile ?? profile).avatar_prompt_seen) {
    return <AvatarOnboardingPrompt profile={ownLocalProfile ?? profile} onDone={handleProfileUpdated} />;
  }

  const isPlayer = profile.role === "player";
  const isCoach  = profile.role === "coach";
  const isAdmin  = profile.role === "admin";
  // The platform admin on a Platform page gets the platform sidebar
  // instead of the program's (no in-season / offseason pages there).
  const inPlatform = isAdmin && PLATFORM_TABS.includes(adminTab) && !!(ownLocalProfile ?? profile).is_platform_admin;
  // The gold sandbox bar belongs on the sandbox's own pages, not on the
  // Platform pages (which aren't inside any program).
  const sandboxBar = inSandbox && !inPlatform;
  const roleLabel      = inPlatform ? "Platform Admin" : isAdmin ? ((ownLocalProfile ?? profile).admin_label ?? "Head Coach") : isCoach ? "🏀 Coach" : "⚡ Player";
  const displayProfile = ownLocalProfile ?? profile;
  const effectiveMode = effectiveModeFor(displayProfile);

  // Bottom nav always stays 4 feature tabs + More in both modes — just
  // swapping which 4 playerTab values populate those slots.
  // ── Player navigation — ONE source of truth ──────────────────
  //
  // The bottom bar and the sidebar used to be independent: the bar came
  // from a config with "More" correctly filtering it, while the sidebar
  // was a hardcoded flat list of every tab that ignored season mode
  // entirely. That's why Plays showed up in both places at once, and it
  // meant every nav change had to be made twice.
  //
  // Both now derive from PLAYER_NAV. `bar` lists the keys in the bottom
  // bar for that mode; everything else falls through to More, and the
  // sidebar renders the bar first then the rest, in the same order.
  type BottomTabConfig = { key: PlayerTab; label: string; icon: ReactNode };
  type SidebarItem = { key: PlayerTab; label: string; emoji: string };

  const PLAYER_NAV: Record<"offseason" | "inseason", { bar: PlayerTab[] }> = {
    // Offseason has few games, so Workouts stays in the bar and Schedule
    // sits alongside it rather than replacing it.
    offseason: { bar: ["schedule", "leaderboard", "workouts", "h2h"] },
    // In-season, Analytics drops to More: Schedule opens any single game's
    // report directly, and Analytics is only needed for season aggregates.
    // Scout drops too, since a scout sheet is now reached from the game it
    // belongs to rather than from a flat list.
    inseason: { bar: ["schedule", "leaderboard", "plays"] },
  };

  const PLAYER_TAB_META: Record<string, { label: string; emoji: string; icon?: ReactNode }> = {
    schedule:    { label: "Schedule",    emoji: "🗓️", icon: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/></> },
    workouts:    { label: "Workouts",    emoji: "🏋️", icon: <><circle cx="12" cy="12" r="10"/><path d="M4.93 4.93c4.25 4.25 4.25 9.9 0 14.14"/><path d="M19.07 4.93c-4.25 4.25-4.25 9.9 0 14.14"/><line x1="2" y1="12" x2="22" y2="12"/></> },
    leaderboard: { label: "Leaderboard", emoji: "🏆", icon: <><path d="M6 9H4.5a2.5 2.5 0 010-5H6"/><path d="M18 9h1.5a2.5 2.5 0 000-5H18"/><path d="M4 22h16"/><path d="M10 22v-4"/><path d="M14 22v-4"/><path d="M6 4h12v9a6 6 0 01-12 0V4z"/></> },
    h2h:         { label: "Challenges",  emoji: "⚔️", icon: <><path d="M14.5 10c-.83 0-1.5-.67-1.5-1.5v-5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5z"/><path d="M20.5 10H19V8.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/><path d="M9.5 14c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5S8 21.33 8 20.5v-5c0-.83.67-1.5 1.5-1.5z"/><path d="M3.5 14H5v1.5c0 .83-.67 1.5-1.5 1.5S2 16.33 2 15.5 2.67 14 3.5 14z"/><path d="M14 14.5V19a2 2 0 01-2 2H6a2 2 0 01-2-2v-5"/><path d="M10 9.5V5a2 2 0 012-2h6a2 2 0 012 2v5"/></> },
    lifting:     { label: "Lifting",     emoji: "💪", icon: <><path d="M6.5 6.5h11"/><path d="M6.5 17.5h11"/><path d="M3 9.5v5"/><path d="M21 9.5v5"/><path d="M2 11h2"/><path d="M20 11h2"/><rect x="5" y="8" width="14" height="8" rx="1"/></> },
    plays:       { label: "Plays",       emoji: "🏀", icon: <><rect x="3" y="4" width="18" height="14" rx="2"/><circle cx="12" cy="11" r="2.5"/><path d="M3 8h18"/></> },
    gamestats:   { label: "Analytics",   emoji: "📊", icon: <><line x1="4" y1="20" x2="20" y2="20"/><rect x="6" y="12" width="3" height="8"/><rect x="14" y="8" width="3" height="12"/><rect x="10" y="15" width="3" height="5"/></> },
    scoutsheets: { label: "Scout",       emoji: "🔎", icon: <><circle cx="10" cy="10" r="6.5"/><line x1="15" y1="15" x2="20.5" y2="20.5"/></> },
    quizzes:     { label: "Quizzes",     emoji: "📝" },
    library:     { label: "Player Drills", emoji: "📚" },
    progress:    { label: "My Progress", emoji: "📈" },
    hof:         { label: "Hall of Fame", emoji: "👑" },
    profile:     { label: "My Profile",  emoji: "👤" },
  };

  // Order the sidebar and More both follow. Anything not in the bar for
  // the current mode lands in More, in this order.
  // A–Z by the name shown, with My Profile kept last.
  const PLAYER_TAB_ORDER: PlayerTab[] = ([
    "schedule", "workouts", "library", "leaderboard", "h2h", "plays",
    "gamestats", "scoutsheets", "quizzes", "lifting", "progress", "hof",
  ] as PlayerTab[]).sort((a, b) => PLAYER_TAB_META[a].label.localeCompare(PLAYER_TAB_META[b].label))
    .concat(["profile"] as PlayerTab[]);

  const barKeys = PLAYER_NAV[effectiveMode === "inseason" ? "inseason" : "offseason"].bar.filter(k => !offTabs.has(k));
  const bottomTabs: BottomTabConfig[] = barKeys.map(k => ({
    key: k,
    label: PLAYER_TAB_META[k].label,
    icon: PLAYER_TAB_META[k].icon,
  }));
  const bottomTabKeys = bottomTabs.map(t => t.key);
  const sidebarItems: SidebarItem[] = PLAYER_TAB_ORDER
    .filter(k => !offTabs.has(k))
    .map(k => ({ key: k, label: PLAYER_TAB_META[k].label, emoji: PLAYER_TAB_META[k].emoji }));
  const moreGroupTabs: PlayerTab[] = (PLAYER_TAB_ORDER.filter(k => !bottomTabKeys.includes(k) && !offTabs.has(k)) as PlayerTab[])
    .concat(["more"] as PlayerTab[]);


  return (
    <div id="app-screen" className={`screen active${isPlayer ? " has-bottom-tabs" : ""}${currentViewAs(user.id) || sandboxBar ? " viewing-as" : ""}`}>
      <ViewAsBanner userId={user.id} inSandbox={sandboxBar} />
      <OfflineBar />
      {notice}
      {/* Header */}
      <div className="app-header">
        <img src="/logo.png" alt="Open menu" onClick={() => setSidebarOpen(o => !o)} style={{ height: 36, objectFit: "contain", flexShrink: 0, cursor: "pointer" }} />
        <div className="header-logo">Winning <span>Wall</span></div>
        <div className="header-role">{roleLabel}</div>
        <div className="header-user">{displayProfile.name}</div>
        <ProgramSwitcher userId={user.id} onOpenPlatform={isAdmin && displayProfile.is_platform_admin ? (page) => { if (navigateFromNav(() => setAdminTab(page ? `platform-${page}` as AdminTab : "platform"))) window.scrollTo(0, 0); } : undefined} />
        {/* Help for the page (or the screen inside it) that's showing. */}
        <HelpButton pageKey={isPlayer ? playerTab : isCoach ? coachTab : adminTab}
          audience={isPlayer ? "player" : "coach"} isAdmin={isAdmin} />
      </div>

      {sidebarOpen && <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />}
      <div className="app-body">
        {/* Sidebar */}
        <div className={`sidebar${sidebarOpen ? "" : " sidebar-collapsed"}`}>
          {isPlayer && (
            <>
              {/* Rendered from PLAYER_TAB_ORDER rather than hardcoded, so the
                  sidebar and the bottom bar can't disagree about what exists. */}
              {sidebarItems.map(item => (
                <div
                  key={item.key}
                  className={`nav-item ${playerTab === item.key ? "active" : ""}`}
                  onClick={() => {
                    if (!navigateFromNav(() => setPlayerTab(item.key))) return;
                    if (item.key === "profile") setNewPerkCount(0);
                    if (item.key === "h2h") setPendingChallenges(0);
                    if (window.innerWidth < 768) setSidebarOpen(false);
                  }}
                  style={item.key === "h2h" ? { position: "relative" } : undefined}
                >
                  <span className="nav-icon">{item.emoji}</span> {item.label}
                  {item.key === "h2h" && pendingChallenges > 0 && (
                    <span style={{ position: "absolute", top: 6, right: 8, background: "#e53935", color: "#fff", borderRadius: "50%", width: 18, height: 18, fontSize: 11, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 1 }}>{pendingChallenges}</span>
                  )}
                </div>
              ))}
              <div style={{ height: 1, background: "var(--border)", margin: "8px 4px" }} />
              <div className="nav-item" onClick={signOut} style={{ color: "var(--muted)" }}><span className="nav-icon">🚪</span> Sign Out</div>
            </>
          )}
          {isCoach && (
            <>
              {renderGroupedNav(coachNavOrder, COACH_NAV_CONFIG, coachTab, (key) => setCoachTab(key as CoachTab))}
              <div style={{ height: 1, background: "var(--border)", margin: "8px 4px" }} />
              <div className="nav-item" onClick={signOut} style={{ color: "var(--muted)" }}><span className="nav-icon">🚪</span> Sign Out</div>
            </>
          )}
          {inPlatform && (
            <>
              <div style={{ padding: "10px 14px 6px", fontSize: 11, fontWeight: 700, letterSpacing: 1, color: "var(--gold-text)" }}>PLATFORM</div>
              {([["platform", "🏠", "Home"], ["platform-schools", "🏫", "Schools"], ["platform-trainers", "🏋️", "Trainers"],
                 ["platform-announcements", "📢", "Announcements"], ["platform-messages", "💬", "Messages"],
                 ["platform-library", "📚", "Shared Library"], ["platform-sandbox", "🧪", "Sandbox"]] as [AdminTab, string, string][]).map(([key, icon, text]) => (
                <div key={key} className={`nav-item ${adminTab === key ? "active" : ""}`}
                  onClick={() => { if (!navigateFromNav(() => setAdminTab(key))) return; if (window.innerWidth < 768) setSidebarOpen(false); }}>
                  <span className="nav-icon">{icon}</span> {text}
                  {key === "platform-messages" && msgUnread > 0 && <span aria-label={`${msgUnread} unread`} style={{ marginLeft: 6, background: "#ff3c3c", color: "#fff", borderRadius: "50%", width: 18, height: 18, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700 }}>{msgUnread}</span>}
                </div>
              ))}
              <div style={{ height: 1, background: "var(--border)", margin: "8px 4px" }} />
              <div className="nav-item" onClick={() => { if (!navigateFromNav(() => setAdminTab(homeTabFor(displayProfile) as AdminTab))) return; if (window.innerWidth < 768) setSidebarOpen(false); }}>
                <span className="nav-icon">↩️</span> Back to program
              </div>
              <div className="nav-item" onClick={signOut} style={{ color: "var(--muted)" }}><span className="nav-icon">🚪</span> Sign Out</div>
            </>
          )}
          {isAdmin && !inPlatform && (
            <>
              {renderGroupedNav(adminNavOrder, ADMIN_NAV_CONFIG, adminTab, (key) => setAdminTab(key as AdminTab))}
              <div style={{ height: 1, background: "var(--border)", margin: "8px 4px" }} />
              <div className="nav-item" onClick={signOut} style={{ color: "var(--muted)" }}><span className="nav-icon">🚪</span> Sign Out</div>
            </>
          )}
        </div>

        {/* Main Content */}
        <div className="main-content" ref={mainContentRef}
          onTouchStart={isPlayer ? handleSwipeStart : undefined}
          onTouchMove={isPlayer ? handleSwipeMove : undefined}
          onTouchEnd={isPlayer ? handleSwipeEnd : undefined}
        >
          {isPlayer && (pullDistance > 0 || refreshing) && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: refreshing ? 48 : pullDistance, transition: refreshing ? "none" : "height 0.1s", overflow: "hidden", color: "var(--muted)", fontSize: 13, gap: 8 }}>
              {refreshing ? <><span style={{ display: "inline-block", animation: "spin 0.8s linear infinite" }}>🔄</span> Refreshing…</> : pullDistance > 40 ? "↑ Release to refresh" : "↓ Pull to refresh"}
            </div>
          )}

          {(isPlayer || isCoach || isAdmin) && !displayProfile.is_test && !currentViewAs(user.id) && <NotificationOptIn playerId={user.id} />}

          {/* Coach announcements on every player page; keyed by tab so it
              refreshes as they move around. */}
          {isPlayer && <AnnouncementsBanner key={playerTab} playerId={user.id} />}
          {isPlayer && logToast && (
            <div role="status" style={{
              position: "fixed", left: "50%", bottom: "calc(88px + env(safe-area-inset-bottom, 0px))", transform: "translateX(-50%)",
              zIndex: 1000, maxWidth: "min(92vw, 420px)", width: "max-content",
              background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)",
              borderRadius: 12, padding: "12px 16px", fontSize: 14, fontWeight: 600, textAlign: "center",
              boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
            }}>{logToast}</div>
          )}


          {/* Keyed by navNonce so a nav click always remounts the open tab
              at its main page -- see navigateFromNav. */}
          {/* Players: "Live now — Join" while a live team quiz is running. */}
          {isPlayer && <LiveBanner />}
          {/* One page crashing shows an error card instead of blanking the app. */}
          <PageErrorBoundary key={`${isPlayer ? playerTab : isCoach ? coachTab : adminTab}-${navNonce}`}>
          {offTabs.has(isPlayer ? playerTab : isCoach ? coachTab : adminTab) ? (
            <div className="panel active" style={{ textAlign: "center", padding: "60px 20px", color: "var(--muted)", fontSize: 14 }}>
              This part of the app isn't turned on for your program.
            </div>
          ) : (<>
          {inPlatform && (
            <PlatformPage page={(adminTab === "platform" ? "home" : adminTab.replace("platform-", "")) as PlatformSection}
              onGoTo={(p) => navigateFromNav(() => setAdminTab((p === "home" ? "platform" : `platform-${p}`) as AdminTab))}
              onMessagesRead={refreshMsgUnread} />
          )}
          {/* Player panels */}
          {isPlayer && playerTab === "workouts" && <WorkoutsPanel workouts={workouts} myScores={myScores} playerId={user.id} onScoreLogged={loadMyScores} onDismiss={() => { if (returnToLibrary) { setReturnToLibrary(false); setPlayerTab("library"); } }} onLogged={(msg) => { showLogToast(msg); if (returnToLibrary) { setReturnToLibrary(false); setPlayerTab("library"); } }} openWorkoutId={deepLinkWorkoutId} onDeepLinkHandled={() => setDeepLinkWorkoutId(null)} canChallengeFromLibrary={!xpEnabled || (xpPerks.length > 0 && playerXp >= (xpPerks.find((p: any) => p.perk_key === "challenges_unlocked")?.xp_required ?? 150))} onChallengeDrill={(id) => { setChallengePrefillWorkoutId(id); setPlayerTab("h2h"); }} />}
          {isPlayer && playerTab === "leaderboard" && <LeaderboardHub currentUserId={user.id} profile={displayProfile} />}
          {isPlayer && playerTab === "lifting" && <LiftingPanel playerId={user.id} playerName={displayProfile.name} avatarUrl={displayProfile.avatar_url} />}
          {isPlayer && playerTab === "progress" && <ProgressPanel profile={displayProfile} myScores={myScores} workouts={workouts} />}
          {isPlayer && playerTab === "hof" && <HallOfFame onViewWorkout={(id) => { setPlayerTab("workouts"); setDeepLinkWorkoutId(id); }} />}
          {isPlayer && playerTab === "plays" && <PlaysHub currentUserRole="player" />}
          {isPlayer && playerTab === "gamestats" && <GameStatsHub currentUserRole="player" userId={user.id} initialGameId={scheduleTarget?.gameId ?? null} initialView={scheduleTarget?.view ?? null} key={scheduleTarget?.gameId ?? "hub"} />}
          {isPlayer && playerTab === "scoutsheets" && <ScoutSheetsHub canManage={false} initialGameId={scheduleTarget?.gameId ?? null} key={scheduleTarget?.gameId ?? "list"} />}
          {isPlayer && playerTab === "quizzes" && (
            <div className="panel active">
              <div className="section-title">Quizzes</div>
              <PlayerQuizList />
            </div>
          )}
          {/* Schedule supersedes PracticeSchedulePlayerView — it shows the
              same practices plus games and events. The old key still routes
              here so a saved tab value doesn't dead-end. */}
          {isPlayer && (playerTab === "schedule" || playerTab === "practiceschedule") && <SchedulePage role="player" homeRosterId={displayProfile.home_roster_id} extraRosterIds={displayProfile.extra_roster_ids ?? []} onOpenTab={(t, payload) => { setScheduleTarget(payload ?? null); setPlayerTab(t as any); }} />}
          {isPlayer && playerTab === "library" && <DrillLibrary canManage={false} onPractice={(id) => { setReturnToLibrary(true); setPlayerTab("workouts"); setDeepLinkWorkoutId(id); }} canChallenge={!xpEnabled || (xpPerks.length > 0 && playerXp >= (xpPerks.find((p: any) => p.perk_key === "challenges_unlocked")?.xp_required ?? 150))} onChallenge={(id) => { setChallengePrefillWorkoutId(id); setPlayerTab("h2h"); }} />}
          {isPlayer && playerTab === "profile" && <ProfilePage profile={displayProfile} onUpdated={handleProfileUpdated} myScores={allScores.filter((s: any) => s.player_id === user?.id)} workouts={workouts} xpEnabled={xpEnabled} />}
          {isPlayer && playerTab === "h2h" && xpEnabled && xpPerks.length > 0 && playerXp < (xpPerks.find((p: any) => p.perk_key === "challenges_unlocked")?.xp_required ?? 150) ? (
            <div className="panel active" style={{ textAlign: "center", padding: "60px 20px" }}>
              <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 22, color: "var(--muted)", letterSpacing: 1, marginBottom: 12 }}>Challenges Locked</div>
              <div style={{ fontSize: 14, color: "var(--muted)", lineHeight: 1.7 }}>
                Earn <strong style={{ color: "var(--gold-text)" }}>{(xpPerks.find((p: any) => p.perk_key === "challenges_unlocked")?.xp_required ?? 150) - playerXp} more XP</strong> to unlock head-to-head challenges.<br/>Log workouts to earn XP!
              </div>
            </div>
          ) : isPlayer && playerTab === "h2h" && (
            <ChallengesPanel
              currentUserId={user.id}
              currentUserName={displayProfile.name}
              workouts={workouts}
              myScores={myScores}
              onScoreLogged={loadMyScores}
              canManage={false}
              prefillWorkoutId={challengePrefillWorkoutId}
              onPrefillHandled={() => setChallengePrefillWorkoutId(null)}
            />
          )}
          {isPlayer && playerTab === "more" && (
            <div className="panel active">
              <div className="section-title">More</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                {/* Built from the same list as the sidebar: everything not in
                    the bottom bar for this season mode. It used to be a
                    hardcoded five, so Lifting, Analytics and Scout were
                    missing on phones (and in-season, Workouts too). */}
                {moreGroupTabs.filter(k => k !== "more").map(k => (
                  <div key={k} onClick={() => { setPlayerTab(k); if (k === "profile") setNewPerkCount(0); }} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", background: "var(--surface2)", borderRadius: 12, cursor: "pointer", border: "1px solid var(--border)" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}><span style={{ fontSize: 20 }}>{PLAYER_TAB_META[k]?.emoji}</span><span style={{ fontSize: 14, color: "var(--text)", fontWeight: 500 }}>{PLAYER_TAB_META[k]?.label}</span></div>
                    <span style={{ color: "var(--muted)" }}>›</span>
                  </div>
                ))}
                <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
                <div onClick={signOut} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", background: "var(--surface2)", borderRadius: 12, cursor: "pointer", border: "1px solid var(--border)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}><span style={{ fontSize: 20 }}>🚪</span><span style={{ fontSize: 14, color: "var(--danger-text)", fontWeight: 500 }}>Sign Out</span></div>
                  <span style={{ color: "var(--muted)" }}>›</span>
                </div>
              </div>
            </div>
          )}

          {/* Coach panels */}
          {isCoach && coachTab === "workouts" && <CoachPanel workouts={workouts} onPublished={refreshWorkouts} coachId={user.id} coachName={displayProfile.name} isAdmin={false} openWorkoutId={deepLinkWorkoutId} onDeepLinkHandled={() => setDeepLinkWorkoutId(null)} />}
          {isCoach && (coachTab === "library" || coachTab === "practicelibrary") && (
            <DrillLibraryHub initialTab={coachTab === "library" ? "player" : undefined}
              showTeam={!offTabs.has("drills_team")} showPlayer={!offTabs.has("library")}
              onPlayerDrillsChanged={refreshWorkouts} onChallenge={() => setCoachTab("challenges")} />
          )}
          {isCoach && coachTab === "plays" && <PlaysHub currentUserRole="coach"
            onMakeQuiz={(pb, quizId) => { setQuizPrefill({ playbookId: pb.id, name: pb.name, quizId }); setCoachTab("quizzes"); }} />}
          {isCoach && coachTab === "schedule" && <SchedulePage role="coach" onOpenTab={(t, payload) => { setScheduleTarget(payload ?? null); setCoachTab(t as CoachTab); }} />}
          {isCoach && coachTab === "practices" && <PracticeWeeksList initialPracticeId={scheduleTarget?.practiceId ?? null} key={scheduleTarget?.practiceId ?? "list"} />}
          {isCoach && coachTab === "gamestats" && <GameStatsHub currentUserRole="coach" userId={user.id} initialGameId={scheduleTarget?.gameId ?? null} initialView={scheduleTarget?.view ?? null} key={scheduleTarget?.gameId ?? "hub"} />}
          {isCoach && coachTab === "scoutsheets" && <ScoutingPage initialGameId={scheduleTarget?.gameId ?? null} key={scheduleTarget?.gameId ?? "page"} />}
          {isCoach && coachTab === "quizzes" && <QuizzesPage prefill={quizPrefill} onPrefillUsed={() => setQuizPrefill(null)} />}
          {isCoach && coachTab === "gameday" && <GameDaySheetsList initialSheetId={scheduleTarget?.sheetId ?? null} key={scheduleTarget?.sheetId ?? "list"} />}
          {isCoach && coachTab === "leaderboard" && <LeaderboardHub canManage={true} profile={displayProfile} />}
          {isCoach && coachTab === "announcements" && (
            <CoachAnnouncements coachId={user.id} coachName={displayProfile.name} programId={(displayProfile as any).active_program_id ?? null}
              unread={0} onMessagesRead={() => {}} isHeadCoach={false} staffUnread={staffUnreadCount} onStaffRead={refreshStaffUnread} />
          )}
          {isCoach && coachTab === "lifting" && <LiftingPanel playerId={user.id} playerName={displayProfile.name} avatarUrl={displayProfile.avatar_url} isCoach={true} />}
          {isCoach && coachTab === "hof" && <HallOfFame canDelete={true} onViewWorkout={(id) => { setCoachTab("workouts"); setDeepLinkWorkoutId(id); }} />}
          {isCoach && coachTab === "challenges" && (
            <ChallengesPanel currentUserId={user.id} currentUserName={displayProfile.name} workouts={workouts} myScores={myScores} onScoreLogged={loadMyScores} canManage={true} />
          )}
          {isCoach && coachTab === "players" && <PlayersPanel allScores={allScores} workouts={workouts} />}
          {isCoach && coachTab === "settings" && (
            <div className="panel active">
              <div className="section-title">Settings</div>
              <div className="section-sub" style={{ marginBottom: 20 }}>Customize your home page and sidebar</div>
              {renderHomePagePicker(coachNavOrder, COACH_NAV_CONFIG)}
              <button onClick={() => setShowReorderModal(true)} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 10, padding: "10px 18px", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                🔀 Customize Sidebar
              </button>
            </div>
          )}
          {isCoach && coachTab === "profile" && (
            <div className="panel active">
              <div className="section-title">My Profile</div>
              <div className="section-sub" style={{ marginBottom: 20 }}>Update your name and profile picture</div>
              <NotificationToggle playerId={user.id} />
              <AppearancePicker initial={(displayProfile as any).appearance} />
              <ProfileEditor profile={displayProfile} onUpdated={handleProfileUpdated} />
            </div>
          )}

          {/* Admin panels */}
          {isAdmin && adminTab === "workouts" && <CoachPanel workouts={workouts} onPublished={refreshWorkouts} coachId={user.id} coachName={displayProfile.name} isAdmin={true} openWorkoutId={deepLinkWorkoutId} onDeepLinkHandled={() => setDeepLinkWorkoutId(null)} />}
          {isAdmin && (adminTab === "library" || adminTab === "practicelibrary") && (
            <DrillLibraryHub initialTab={adminTab === "library" ? "player" : undefined}
              showTeam={!offTabs.has("drills_team")} showPlayer={!offTabs.has("library")}
              onPlayerDrillsChanged={refreshWorkouts} onChallenge={() => setAdminTab("challenges")} />
          )}
          {isAdmin && adminTab === "plays" && <PlaysHub currentUserRole="admin"
            onMakeQuiz={(pb, quizId) => { setQuizPrefill({ playbookId: pb.id, name: pb.name, quizId }); setAdminTab("quizzes"); }} />}
          {isAdmin && adminTab === "gamestats" && <GameStatsHub currentUserRole="admin" userId={user.id} initialGameId={scheduleTarget?.gameId ?? null} initialView={scheduleTarget?.view ?? null} key={scheduleTarget?.gameId ?? "hub"} />}
          {isAdmin && adminTab === "scoutsheets" && <ScoutingPage initialGameId={scheduleTarget?.gameId ?? null} key={scheduleTarget?.gameId ?? "page"} />}
          {isAdmin && adminTab === "quizzes" && <QuizzesPage prefill={quizPrefill} onPrefillUsed={() => setQuizPrefill(null)} />}
          {isAdmin && adminTab === "gameday" && <GameDaySheetsList initialSheetId={scheduleTarget?.sheetId ?? null} key={scheduleTarget?.sheetId ?? "list"} />}
          {isAdmin && adminTab === "schedule" && <SchedulePage role="admin" onOpenTab={(t, payload) => { setScheduleTarget(payload ?? null); setAdminTab(t as AdminTab); }} />}
          {isAdmin && adminTab === "practices" && <PracticeWeeksList initialPracticeId={scheduleTarget?.practiceId ?? null} key={scheduleTarget?.practiceId ?? "list"} />}
          {isAdmin && adminTab === "leaderboard" && <LeaderboardHub canManage={true} profile={displayProfile} />}
          {/* Head coaches also get their inbox with Winning Wall here; the
              platform admin uses Platform › Messages instead. */}
          {isAdmin && adminTab === "announcements" && (displayProfile.is_platform_admin
            ? (<><AnnouncementPanel isAdmin={true} coachId={user.id} coachName={displayProfile.name} /><SendNotificationPanel /></>)
            : <CoachAnnouncements coachId={user.id} coachName={displayProfile.name} programId={(displayProfile as any).active_program_id ?? null} unread={msgUnread} onMessagesRead={refreshMsgUnread}
                staffUnread={staffUnreadCount} onStaffRead={refreshStaffUnread} />)}
          {isAdmin && adminTab === "lifting" && <LiftingPanel playerId={user.id} playerName={displayProfile.name} avatarUrl={displayProfile.avatar_url} isAdmin={true} />}
          {isAdmin && adminTab === "hof" && <HallOfFame canDelete={true} onViewWorkout={(id) => { setAdminTab("workouts"); setDeepLinkWorkoutId(id); }} />}
          {isAdmin && adminTab === "challenges" && (
            <ChallengesPanel currentUserId={user.id} currentUserName={displayProfile.name} workouts={workouts} myScores={myScores} onScoreLogged={loadMyScores} canManage={true} />
          )}
          {isAdmin && adminTab === "players" && <PlayersPanel allScores={allScores} workouts={workouts} />}
          {isAdmin && adminTab === "admin" && <AdminPanel />}
          {isAdmin && adminTab === "settings" && (
            <div className="panel active">
              <div className="section-title">Settings</div>
              <div className="section-sub" style={{ marginBottom: 20 }}>Configure your Winning Wall platform</div>
              {renderHomePagePicker(adminNavOrder, ADMIN_NAV_CONFIG)}
              <button onClick={() => setShowReorderModal(true)} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 10, padding: "10px 18px", fontSize: 13, fontWeight: 700, cursor: "pointer", marginBottom: 20 }}>
                🔀 Customize Sidebar
              </button>
              <AdminSettings />
            </div>
          )}
          {isAdmin && adminTab === "profile" && (
            <div className="panel active">
              <div className="section-title">My Profile</div>
              <div className="section-sub" style={{ marginBottom: 20 }}>Update your name and profile picture</div>
              <NotificationToggle playerId={user.id} />
              <AppearancePicker initial={(displayProfile as any).appearance} />
              <ProfileEditor profile={displayProfile} onUpdated={handleProfileUpdated} />
            </div>
          )}
          </>)}
          </PageErrorBoundary>
        </div>
      </div>

      {/* Bottom Tab Bar */}
      {isPlayer && (
        <nav className="bottom-tab-bar" aria-label="Main navigation">
          {bottomTabs.map(tab => (
            <button key={tab.key} className={`bottom-tab${playerTab === tab.key ? " active" : ""}`}
              onClick={() => { if (navigateFromNav(() => setPlayerTab(tab.key)) && tab.key === "h2h") setPendingChallenges(0); }}
              style={tab.key === "h2h" ? { position: "relative" } : undefined}>
              <svg className="bottom-tab-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {tab.icon}
              </svg>
              <span>{tab.label}</span>
              {tab.key === "h2h" && pendingChallenges > 0 && <span className="tab-badge">{pendingChallenges}</span>}
            </button>
          ))}
          <button className={`bottom-tab${moreGroupTabs.includes(playerTab) ? " active" : ""}`} onClick={() => { setPlayerTab("more"); setNewPerkCount(0); }} style={{ position: "relative" }}>
            <svg className="bottom-tab-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/>
            </svg>
            <span>More</span>
            {newPerkCount > 0 && <span className="tab-badge">{newPerkCount}</span>}
          </button>
        </nav>
      )}

      {isPlayer && <NavModeChangePopup playerId={user.id} effectiveMode={effectiveMode} />}

      {isPlayer && perkToast && (
        <div className="toast show" style={{ background: "rgba(26,63,168,0.95)", border: "1px solid rgba(147,180,255,0.4)", color: "var(--info-text)", fontWeight: 600 }}>
          {perkToast}
        </div>
      )}

      {isPlayer && user && (
        <PerkTutorial playerId={user.id} currentXp={playerXp} perks={xpPerks} onTutorialSeen={() => checkNewPerks()} />
      )}

      {showReorderModal && (isCoach || isAdmin) && user && (
        <NavReorderModal
          userId={user.id}
          items={(isAdmin ? adminNavOrder : coachNavOrder)
            .map(k => (isAdmin ? ADMIN_NAV_CONFIG : COACH_NAV_CONFIG).find(i => i.key === k))
            .filter((i): i is NavItemConfig => !!i)
            .map(i => ({ ...i, section: resolveSection(i) }))}
          onSaved={(newOrder, newSections) => {
            if (isAdmin) setAdminNavOrder(newOrder); else setCoachNavOrder(newOrder);
            setNavSections(newSections);
          }}
          onClose={() => setShowReorderModal(false)}
        />
      )}

      <InstallPrompt />
    </div>
  );
}
