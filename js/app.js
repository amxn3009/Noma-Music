import { Bfstm } from './bfstm.js';
import { Kawarp } from 'https://cdn.jsdelivr.net/npm/@kawarp/core@1.3.1/+esm';
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://wzllacffejidrxyaebhc.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_m-5kLd5u8UOezLAMxanf4g_-zwRZMYO"; // from Project Settings → API

const supabase =
  SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_ANON_KEY.includes("PASTE_")
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

/** Bump this every time you deploy so Settings shows you’re on the build you think. */
const APP_VERSION = '28.12.26, added cut + paste songs, fixed bugs, added 2 settings for no dupes and queue paste pos.';

let LIBRARY = [];
/** Movies / shows / standalone songs (merged into LIBRARY with .kind). */
let OTHER_RAW = { movies: [], shows: [], songs: [] };
let otherViewTab = "movies"; // "movies" | "shows" | "songs"
let otherLocalQuery = "";

const DEV_DURATION_TOOL = false; // true only when scanningf

const state = {
  currentGame: null,
  currentPlaylist: null,
  playingPlaylistId: null, // which playlist “owns” current playback
  queue: [],
  queueIndex: -1,
  playing: false,
  shuffle: false,
  loopMode: "off", // "off" | "one" | "count"
  loopsRemaining: 0, // countdown for "count" mode (shown on badge)
  duration: 0,
  currentTime: 0,
};

const SETTINGS_KEY = "noma-settings-v1";
const DEFAULT_SETTINGS = {
  loopTimes: 2,       // 1-99
  loopStepPlus: 1,    // 1-20 — loops added by loop menu "+"
  loopStepMinus: 1,   // 1-20 — loops removed by loop menu "−"
  transitionSec: 10,   // 0 | 5 | 10
  volume: 0.5,          // 0-1
  normalizeVolume: true, // quieter tracks boosted toward same level
  queueLoop: true,      // after last track: restart queue vs stop
  queueNoDupes: false,  // when true: move existing instead of duplicating
  queuePastePos: "after", // "after" | "before" for cut/paste
  showTooltips: true,
  bgMode: "kawarp", // "kawarp" | "css" — switch later in settings
  autoCollapseAlbum: true, // collapse album header when scrolling down
    quickAddEnabled: false,
    quickAddPlaylistId: "favorites",
    lyricsAutoOpen: true, // false = only open via mic button
    letterWave: true,     // Rich lyrics per-letter float
    // Device-only (not cloud-synced): render rich lyrics as standard (low-end)
    richAsStandard: false,
};

const LIBRARY_KEY = "noma-library-v1";
const FAVORITES_ID = "favorites";

const DEFAULT_LIBRARY = {
  version: 1,
  playlists: [
    {
      id: FAVORITES_ID,
      name: "Lieblingssongs",
      type: "favorites",
      pinned: true,
      pinLocked: true,
      coverMode: "auto",
      coverSrc: null,
      tracks: [],
      createdAt: 0,
      updatedAt: 0,
      lastPlayedAt: 0,
    },
  ],
  libraryAlbums: [],
};

let userLib = structuredClone
  ? structuredClone(DEFAULT_LIBRARY)
  : JSON.parse(JSON.stringify(DEFAULT_LIBRARY));

const libPrefs = {
  filter: "playlists", // playlists | games | media | all
  sort: "recent", // recent | added | az
  dir: "desc",
  view: "grid", // grid | list
  query: "",
};

function loadUserLibrary() {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    if (!raw) {
      saveUserLibrary();
      return;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.playlists)) {
      saveUserLibrary();
      return;
    }
    userLib.version = 1;
    userLib.playlists = parsed.playlists;
    userLib.libraryAlbums = Array.isArray(parsed.libraryAlbums)
      ? parsed.libraryAlbums
      : [];
    userLib.libraryAlbums = (userLib.libraryAlbums || []).filter((gid) =>
    LIBRARY.some((g) => g.id === gid)
    );
    // Ensure favorites exists
    if (!userLib.playlists.some((p) => p.id === FAVORITES_ID)) {
      userLib.playlists.unshift({ ...DEFAULT_LIBRARY.playlists[0] });
    }
  } catch (_) {
    saveUserLibrary();
  }
}

function saveUserLibrary() {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(userLib));
  } catch (_) {}
  if (typeof scheduleCloudSync === "function") scheduleCloudSync();
}

/* ═══════════════ Supabase auth + cloud sync ═══════════════ */
const PROFILE_KEY = "noma-profile-v1";
const SYNC_META_KEY = "noma-sync-meta-v1";

const DEFAULT_PROFILE = { displayName: "" };

function loadProfile() {
  try {
    return { ...DEFAULT_PROFILE, ...(JSON.parse(localStorage.getItem(PROFILE_KEY) || "{}") || {}) };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}
function saveProfile(patch) {
  const next = { ...loadProfile(), ...patch };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

function loadSyncMeta() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_META_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function saveSyncMeta(patch) {
  const next = { ...loadSyncMeta(), ...patch };
  try {
    localStorage.setItem(SYNC_META_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

function getDeviceId() {
  let id = loadSyncMeta().deviceId;
  if (!id) {
    id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    saveSyncMeta({ deviceId: id });
  }
  return id;
}

/** Settings blob for cloud — never includes volume */
function settingsForSync() {
  const s = { ...(typeof settings !== "undefined" ? settings : {}) };
  delete s.volume;
  delete s.richAsStandard; // per-device / low-end; never push to cloud
  return s;
}

/** Apply remote settings but keep local volume */
function applySyncedSettings(remoteSettings) {
  if (!remoteSettings || typeof remoteSettings !== "object") return;
  const localVol =
    typeof settings !== "undefined" && typeof settings.volume === "number"
      ? settings.volume
      : undefined;
  const localRichAsStd =
    typeof settings !== "undefined" ? !!settings.richAsStandard : false;
  Object.assign(settings, remoteSettings);
  if (localVol !== undefined) settings.volume = localVol;
  settings.richAsStandard = localRichAsStd;
  if (typeof saveSettings === "function") saveSettings();
  else {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {}
  }
  if (typeof syncSettingsForm === "function") syncSettingsForm();
}

function mergeListenStats(local, remote) {
  const cleared = { ...(local?.cleared || {}) };
  for (const [k, v] of Object.entries(remote?.cleared || {})) {
    cleared[k] = Math.max(Number(cleared[k]) || 0, Number(v) || 0);
  }
  const removed = { ...(local?.removed || {}) };
  for (const [k, v] of Object.entries(remote?.removed || {})) {
    if (!removed[k] || (Number(v.sec) || 0) > (Number(removed[k].sec) || 0)) removed[k] = v;
  }
  const out = {
    totalSec: Math.max(Number(local?.totalSec) || 0, Number(remote?.totalSec) || 0),
    weeks: { ...(local?.weeks || {}) },
    tracks: {},
    games: {},
    playlists: {},
    cleared,
    removed,
  };
  for (const [k, v] of Object.entries(remote?.weeks || {})) {
    out.weeks[k] = Math.max(Number(out.weeks[k]) || 0, Number(v) || 0);
  }
  for (const bucket of ["tracks", "games", "playlists"]) {
    for (const side of [local, remote]) {
      for (const [k, v] of Object.entries(side?.[bucket] || {})) {
        const r = v && typeof v === "object" ? v : { sec: Number(v) || 0, plays: 0 };
        // skip data from before the last delete
        if ((r.gen || 0) < (cleared[`${bucket}|${k}`] || 0)) continue;
        const cur = out[bucket][k] || { sec: 0, plays: 0 };
        out[bucket][k] = {
          ...cur,
          ...r,
          sec: Math.max(Number(cur.sec) || 0, Number(r.sec) || 0),
          plays: Math.max(Number(cur.plays) || 0, Number(r.plays) || 0),
          gameId: r.gameId || cur.gameId,
        };
      }
    }
  }
  return out;
}

function applySyncedLibrary(remoteLib) {
  if (!remoteLib || !Array.isArray(remoteLib.playlists)) return;
  userLib.version = remoteLib.version || 1;
  userLib.playlists = remoteLib.playlists;
  userLib.libraryAlbums = Array.isArray(remoteLib.libraryAlbums)
    ? remoteLib.libraryAlbums
    : [];
  if (!userLib.playlists.some((p) => p.id === FAVORITES_ID)) {
    userLib.playlists.unshift({ ...DEFAULT_LIBRARY.playlists[0] });
  }
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(userLib));
  } catch {}
  if (typeof renderLibrary === "function") renderLibrary({ animate: false });
  if (remoteLib.listenStats && typeof remoteLib.listenStats === "object") {
    // merging with an empty cloud blob keeps local data, so always merge
    const merged = mergeListenStats(loadListenStats(), remoteLib.listenStats);
    try {
      localStorage.setItem(LISTEN_STATS_KEY, JSON.stringify(merged));
    } catch {}
  }
}

function applySyncedProfile(remoteProfile) {
  if (!remoteProfile || typeof remoteProfile !== "object") return;
  const local = loadProfile();
  const remoteName =
    remoteProfile.displayName != null ? String(remoteProfile.displayName).trim() : "";
  const localName = (local.displayName || "").trim();
  const next = {
    ...local,
    ...remoteProfile,
    // keep local name if remote is empty
    displayName: remoteName || localName || "",
  };
  saveProfile(next);
  const input = $("#profile-display-name");
  if (input) input.value = next.displayName || "";
  if (typeof updateProfileAvatar === "function") {
    updateProfileAvatar(next.displayName || "");
  }
}

function formatSyncTime(ts) {
  if (!ts) return "—";
  const d = typeof ts === "number" ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function setProfileSyncUI({ status, hint, last } = {}) {
  const st = $("#profile-sync-status");
  const hi = $("#profile-sync-hint");
  const la = $("#profile-sync-last");
  if (st && status != null) st.textContent = status;
  if (hi && hint != null) hi.textContent = hint;
  if (la && last != null) la.textContent = last;
}

async function getAuthUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data?.user || null;
}

function updateAuthPanels(user) {
  const guest = $("#profile-auth-guest");
  const authed = $("#profile-auth-user");
  if (!guest || !authed) return;
  if (user) {
    guest.classList.add("hidden");
    authed.classList.remove("hidden");
    const em = $("#profile-user-email");
    if (em) em.textContent = user.email || user.id;
  } else {
    guest.classList.remove("hidden");
    authed.classList.add("hidden");
    setProfileSyncUI({
      status: "Lokal",
      hint: "Melde dich an, um Bibliothek & Einstellungen zu syncen",
      last: "—",
    });
  }
}

/** Push local → cloud */
async function pushCloudSync() {
  if (!supabase) throw new Error("Supabase nicht konfiguriert");
  const user = await getAuthUser();
  if (!user) throw new Error("Nicht angemeldet");

  const { data: cloud, error: readError } = await supabase
    .from("user_sync")
    .select("library")
    .eq("user_id", user.id)
    .maybeSingle();
  if (readError) throw readError;
  if (cloud?.library?.listenStats) {
    const merged = mergeListenStats(loadListenStats(), cloud.library.listenStats);
    try {
      localStorage.setItem(LISTEN_STATS_KEY, JSON.stringify(merged));
    } catch {}
  }

  const row = {
    user_id: user.id,
    library: {
      version: userLib.version || 1,
      playlists: userLib.playlists,
      libraryAlbums: userLib.libraryAlbums || [],
      listenStats: loadListenStats(),
    },
    settings: settingsForSync(),
    profile: loadProfile(),
    device_id: getDeviceId(),
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase.from("user_sync").upsert(row, {
    onConflict: "user_id",
  });
  if (error) throw error;

  saveSyncMeta({ lastPushAt: Date.now(), lastCloudUpdatedAt: row.updated_at });
  return row.updated_at;
}

/** Pull cloud → local (keeps volume) */
async function pullCloudSync() {
  if (!supabase) throw new Error("Supabase nicht konfiguriert");
  const user = await getAuthUser();
  if (!user) throw new Error("Nicht angemeldet");

  const { data, error } = await supabase
    .from("user_sync")
    .select("library, settings, profile, updated_at, device_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  applySyncedLibrary(data.library);
  applySyncedSettings(data.settings);
  applySyncedProfile(data.profile);

  saveSyncMeta({
    lastPullAt: Date.now(),
    lastCloudUpdatedAt: data.updated_at,
  });
  return data;
}

/**
 * Smart sync:
 * - no cloud row → push
 * - cloud newer than last local pull/push → pull
 * - else → push local
 */
async function syncNow() {
  if (!supabase) {
    showToast?.("Supabase nicht konfiguriert");
    return;
  }
  const user = await getAuthUser();
  if (!user) {
    showToast?.("Bitte zuerst anmelden");
    return;
  }

  setProfileSyncUI({ status: "Sync…", hint: "Bitte warten" });
  const btn = $("#profile-sync-now");
  btn?.classList.add("is-busy");
  btn && (btn.disabled = true);

  try {
    const { data, error } = await supabase
      .from("user_sync")
      .select("updated_at")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;

    // Manual "Sync now": keep bidirectional smart sync
    const meta = loadSyncMeta();
    const cloudUpdated = data?.updated_at ? new Date(data.updated_at).getTime() : 0;
    const localMark = Math.max(meta.lastPushAt || 0, meta.lastPullAt || 0, meta.localDirtyAt || 0);

    if (!data) {
      await pushCloudSync();
      setProfileSyncUI({
        status: "Hochgeladen",
        hint: "Erster Cloud-Stand angelegt",
        last: formatSyncTime(Date.now()),
      });
      showToast?.("Cloud-Sync: hochgeladen");
    } else if (cloudUpdated > localMark + 500) {
      await pullCloudSync();
      setProfileSyncUI({
        status: "Aktualisiert",
        hint: "Cloud → Gerät",
        last: formatSyncTime(Date.now()),
      });
      showToast?.("Cloud-Sync: heruntergeladen");
    } else {
      await pushCloudSync();
      setProfileSyncUI({
        status: "Gespeichert",
        hint: "Gerät → Cloud",
        last: formatSyncTime(Date.now()),
      });
      showToast?.("Cloud-Sync: gespeichert");
    }
    saveSyncMeta({ localDirtyAt: 0 });

    if (
      typeof syncProfileForm === "function" &&
      !$("#profile-view")?.classList.contains("hidden")
    ) {
      syncProfileForm();
    }
  } catch (err) {
    console.warn("[Noma sync]", err);
    setProfileSyncUI({
      status: "Fehler",
      hint: err?.message || "Sync fehlgeschlagen",
    });
    showToast?.("Sync fehlgeschlagen");
    // refresh profile UI if that screen is open
    if (
      typeof syncProfileForm === "function" &&
      !$("#profile-view")?.classList.contains("hidden")
    ) {
      syncProfileForm();
    }
  } finally {
    btn?.classList.remove("is-busy");
    if (btn) btn.disabled = false;
  }
}

/** Login / session restore: prefer cloud → device if a row exists. */
async function syncOnLogin() {
  if (!supabase) return;
  const user = await getAuthUser();
  if (!user) return;

  setProfileSyncUI({ status: "Sync…", hint: "Cloud laden…" });
  try {
    const { data, error } = await supabase
      .from("user_sync")
      .select("updated_at")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;

    if (data) {
      await pullCloudSync();
      setProfileSyncUI({
        status: "Aktualisiert",
        hint: "Cloud → Gerät",
        last: formatSyncTime(Date.now()),
      });
      showToast?.("Cloud-Sync: heruntergeladen");
    } else {
      // Account exists but never synced → seed cloud from this device
      await pushCloudSync();
      setProfileSyncUI({
        status: "Hochgeladen",
        hint: "Erster Cloud-Stand angelegt",
        last: formatSyncTime(Date.now()),
      });
      showToast?.("Cloud-Sync: hochgeladen");
    }
    saveSyncMeta({ localDirtyAt: 0 });

    if (
      typeof syncProfileForm === "function" &&
      !$("#profile-view")?.classList.contains("hidden")
    ) {
      syncProfileForm();
    }
  } catch (err) {
    console.warn("[Noma sync login]", err);
    setProfileSyncUI({
      status: "Fehler",
      hint: err?.message || "Sync fehlgeschlagen",
    });
  }
}

/** Register: always push local → cloud. */
async function syncOnRegister() {
  if (!supabase) return;
  const user = await getAuthUser();
  if (!user) return;

  setProfileSyncUI({ status: "Sync…", hint: "Cloud anlegen…" });
  try {
    await pushCloudSync();
    setProfileSyncUI({
      status: "Hochgeladen",
      hint: "Konto + lokaler Stand in der Cloud",
      last: formatSyncTime(Date.now()),
    });
    showToast?.("Cloud-Sync: hochgeladen");
    saveSyncMeta({ localDirtyAt: 0 });

    if (
      typeof syncProfileForm === "function" &&
      !$("#profile-view")?.classList.contains("hidden")
    ) {
      syncProfileForm();
    }
  } catch (err) {
    console.warn("[Noma sync register]", err);
    setProfileSyncUI({
      status: "Fehler",
      hint: err?.message || "Sync fehlgeschlagen",
    });
  }
}

let _syncDebounce = null;

/** Push right away (sleep-timer / lock wake). Debounced path still used for normal edits. */
async function flushCloudSyncNow() {
  if (!supabase) return;
  saveSyncMeta({ localDirtyAt: Date.now() });
  clearTimeout(_syncDebounce);
  _syncDebounce = null;
  try {
    const user = await getAuthUser();
    if (!user) return;
    await pushCloudSync();
    saveSyncMeta({ localDirtyAt: 0 });
    setProfileSyncUI({
      status: "Gespeichert",
      hint: "Automatisch synchronisiert",
      last: formatSyncTime(Date.now()),
    });
    if (
      typeof syncProfileForm === "function" &&
      !$("#profile-view")?.classList.contains("hidden")
    ) {
      syncProfileForm();
    }
  } catch (e) {
    console.warn("[Noma auto-sync]", e);
    // keep localDirtyAt so wake / next open can retry
  }
}

function scheduleCloudSync() {
  if (!supabase) return;
  saveSyncMeta({ localDirtyAt: Date.now() });
  clearTimeout(_syncDebounce);
  _syncDebounce = setTimeout(() => {
    void flushCloudSyncNow();
  }, 2000);
}

let pendingAuthSync = null; // "login" | "register" | null — only set by explicit auth UI

async function initCloudAuth() {
  if (!supabase) return;

  const { data } = await supabase.auth.getSession();
  updateAuthPanels(data?.session?.user || null);

  // Returning session: always prefer cloud → device
  if (data?.session?.user) {
    try {
      await syncOnLogin();
    } catch {}
  }

  supabase.auth.onAuthStateChange(async (event, session) => {
    updateAuthPanels(session?.user || null);
    // Only real sign-in / register — not every token refresh / iOS wake
    if (event === "SIGNED_IN" && session?.user) {
      const mode = pendingAuthSync;
      pendingAuthSync = null;
      // Ignore opportunistic SIGNED_IN when we didn't just log in (wake / refresh)
      if (mode !== "login" && mode !== "register") {
        // Still retry a dirty push if sleep-timer couldn't sync while locked
        try {
          const meta = loadSyncMeta?.() || {};
          if (meta.localDirtyAt && typeof flushCloudSyncNow === "function") {
            void flushCloudSyncNow();
          }
        } catch (_) {}
        return;
      }
      try {
        if (mode === "register") await syncOnRegister();
        else await syncOnLogin();
      } catch {}
    }
  });
}

function bindProfileAuth() {
    $("#profile-password-toggle")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const input = $("#profile-password");
    const btn = $("#profile-password-toggle");
    if (!input || !btn) return;

    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.setAttribute("aria-pressed", show ? "true" : "false");
    btn.title = show ? "Passwort verbergen" : "Passwort anzeigen";
    btn.setAttribute("aria-label", show ? "Passwort verbergen" : "Passwort anzeigen");
    btn.querySelector(".pw-eye")?.classList.toggle("hidden", show);
    btn.querySelector(".pw-eye-off")?.classList.toggle("hidden", !show);
  });

  $("#profile-signin-btn")?.addEventListener("click", async () => {
    const email = ($("#profile-email")?.value || "").trim();
    const password = $("#profile-password")?.value || "";
    const errEl = $("#profile-auth-error");
    if (errEl) errEl.textContent = "";
    if (!email || password.length < 6) {
      if (errEl) errEl.textContent = "E-Mail und Passwort (min. 6) nötig.";
      return;
    }
    pendingAuthSync = "login";
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      if (errEl) errEl.textContent = error.message;
      return;
    }
    showToast?.("Angemeldet");
    if ($("#profile-password")) $("#profile-password").value = "";
    // SIGNED_IN → syncOnLogin (pull if cloud has data)
  });

  $("#profile-signup-btn")?.addEventListener("click", async () => {
    const email = ($("#profile-email")?.value || "").trim();
    const password = $("#profile-password")?.value || "";
    const errEl = $("#profile-auth-error");
    if (errEl) errEl.textContent = "";
    if (!email || password.length < 6) {
      if (errEl) errEl.textContent = "E-Mail und Passwort (min. 6) nötig.";
      return;
    }
    pendingAuthSync = "register";
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) {
      if (errEl) errEl.textContent = error.message;
      return;
    }
    // If confirm-email is ON, session may be null — push happens on first real login
    if (!data.session) {
      if (errEl) errEl.textContent = "Konto erstellt – bitte E-Mail bestätigen, dann anmelden.";
      showToast?.("Bitte E-Mail bestätigen");
      return;
    }
    showToast?.("Konto erstellt");
    if ($("#profile-password")) $("#profile-password").value = "";
    // SIGNED_IN → syncOnRegister (push local → cloud)
  });

  $("#profile-signout-btn")?.addEventListener("click", async () => {
    await supabase.auth.signOut();
    showToast?.("Abgemeldet");
    setProfileSyncUI({ status: "Lokal", hint: "Nicht angemeldet", last: "—" });
    // repaint stats/covers (handles missing cloud playlists cleanly)
    if (typeof syncProfileForm === "function") syncProfileForm();
    updateAuthPanels?.(null);
  });

  $("#profile-sync-now")?.addEventListener("click", () => syncNow());
  // Most-listened song row → full list
  const openListenList = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openListenTracksMenu();
  };
  $("#profile-top-track-row")?.addEventListener("click", openListenList);
  $("#profile-top-game-row")?.addEventListener("click", () => openListenGamesMenu());
  $("#profile-top-pl-row")?.addEventListener("click", () => openListenPlaylistsMenu());
  $("#profile-top-track-row")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") openListenList(e);
  });
  $("#profile-top-game-row")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openListenGamesMenu();
    }
  });
  $("#profile-top-pl-row")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openListenPlaylistsMenu();
    }
  });

  // Context menu on profile time-stat rows (right-click / long-press)
  function openProfileTopCtx(kind, x, y) {
    const ls = loadListenStats();
    if (kind === "track") {
      let top = null;
      let best = 0;
      for (const [key, v] of Object.entries(ls.tracks || {})) {
        if ((v.sec || 0) > best) {
          best = v.sec || 0;
          top = key;
        }
      }
      if (!top || best < 1) return;
      const [gid, tid] = top.split("::");
      const game = LIBRARY.find((g) => g.id === gid);
      const track = game?.tracks?.find((t) => t.id === tid);
      if (game && track) showContextMenu(x, y, { game, track, fromQueue: false, fromProfile: true });
      return;
    }
    if (kind === "game") {
      let topId = null;
      let best = 0;
      for (const [gid, v] of Object.entries(ls.games || {})) {
        if ((v.sec || 0) > best) {
          best = v.sec || 0;
          topId = gid;
        }
      }
      if (!topId || best < 1) return;
      const game = LIBRARY.find((g) => g.id === topId);
      if (game) sshowContextMenu(x, y, { album: true, game, fromProfile: true });
      return;
    }
    if (kind === "playlist") {
      let topId = null;
      let best = 0;
      for (const [pid, v] of Object.entries(ls.playlists || {})) {
        if ((v.sec || 0) > best) {
          best = v.sec || 0;
          topId = pid;
        }
      }
      if (!topId || best < 1) return;
      const pl = getPlaylist(topId);
      if (pl) showContextMenu(x, y, { playlist: pl, fromProfile: true });
    }
  }

  function bindProfileRowCtx(el, kind) {
    if (!el) return;
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openProfileTopCtx(kind, e.clientX, e.clientY);
    });
    let lpTimer = null;
    let lpMoved = false;
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse") return;
        lpMoved = false;
        const x = e.clientX;
        const y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          openProfileTopCtx(kind, x, y);
        }, 480);
      },
      { passive: true }
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      },
      { passive: true }
    );
    const cancelLp = () => {
      clearTimeout(lpTimer);
      lpTimer = null;
    };
    el.addEventListener("pointerup", cancelLp);
    el.addEventListener("pointercancel", cancelLp);
  }

  bindProfileRowCtx($("#profile-top-track-row"), "track");
  bindProfileRowCtx($("#profile-top-game-row"), "game");
  bindProfileRowCtx($("#profile-top-pl-row"), "playlist");
  $("#listen-tracks-close")?.addEventListener("click", () => closeListenTracksMenu());
  $("#listen-tracks-overlay")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeListenTracksMenu();
  });
}

let LYRICS_DB = {}; // key → { lines: [{ tSec, text }] }
let lyricsUserScrollUntil = 0;
let lyricsActiveIndex = -1;
let lyricsPrevActiveKey = "";

let lyricsPreferOpen = false; // user turned lyrics on at least once this session / last state
let lastLyricsTrackKey = "";

function parseLyricTime(str) {
  // min:sec:ms  e.g. "1:02:050" → 62.05
  const m = String(str || "").trim().match(/^(\d+):(\d{1,2}):(\d{1,3})$/);
  if (!m) return 0;
  const min = Number(m[1]);
  const sec = Number(m[2]);
  const ms = Number(m[3].padEnd(3, "0").slice(0, 3));
  return min * 60 + sec + ms / 1000;
}

function trackLyricsKey(item) {
  if (!item) return "";
  const g = item.gameId || item.game?.id || state.currentGame?.id || "";
  const t = item.track?.id || item.trackId || item.id || "";
  return g && t ? `${g}:${t}` : "";
}

function getLyricsForQueueItem(item) {
  const key = trackLyricsKey(item);
  return key ? LYRICS_DB[key] || null : null;
}

function currentTrackHasLyrics() {
  const item = state.queue[state.queueIndex];
  const data = getLyricsForQueueItem(item);
  return !!(data && data.lines && data.lines.length);
}

function toSec(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return parseLyricTime(v);
}

function normalizeWords(words) {
  if (!Array.isArray(words)) return undefined;
  return words.map((w) => {
    const out = {
      tSec: toSec(w.t),
      teSec: toSec(w.te != null ? w.te : w.end),
      text: String(w.text ?? ""),
    };
    if (Array.isArray(w.chars) && w.chars.length) {
      out.chars = w.chars.map((c) => ({
        tSec: toSec(c.t),
        teSec: toSec(c.te != null ? c.te : c.end),
        text: String(c.text ?? ""),
      }));
    }
    return out;
  });
}

// Background vocals: a pause inside them doesn't start a second row
// (only parts marked "own" in the lyrics editor stay separate)
function mergeLyricBg(row) {
  const auto = (row.bg || []).filter((p) => !p.own && p.words && p.words.length);
  if (auto.length < 2) return;
  const first = auto[0];
  first.words = auto.flatMap((p) => p.words).sort((a, b) => a.tSec - b.tSec);
  first.text = first.words.map((w) => w.text.trim()).filter(Boolean).join(" ");
  first.tSec = Math.min(...first.words.map((w) => w.tSec));
  first.teSec = Math.max(...first.words.map((w) => w.teSec));
  row.bg = row.bg.filter((p) => p === first || !auto.includes(p));
}

// A line stays lit from its first sound to its last, background vocals included
function fitLyricLine(row) {
  const parts = [...(row.words || []), ...(row.bg || []).flatMap((p) => [p, ...(p.words || [])])];
  for (const u of parts) {
    if (u.tSec < row.tSec) row.tSec = u.tSec;
    if (row.teSec != null && u.teSec > row.teSec) row.teSec = u.teSec;
  }
}

async function loadLyricsDb() {
  try {
    const res = await fetch("Assets/lyrics.json", { cache: "no-cache" });
    if (!res.ok) return;
    const raw = await res.json();
    const out = {};
    for (const [key, val] of Object.entries(raw || {})) {
      const lines = (val.lines || [])
        .map((ln) => {
          const row = {
            tSec: typeof ln.t === "number" ? ln.t : parseLyricTime(ln.t),
            text: String(ln.text || ""),
          };
          if (ln.te != null || ln.end != null) {
            row.teSec = toSec(ln.te != null ? ln.te : ln.end);
          }
          if (ln.align) row.align = String(ln.align);
          const words = normalizeWords(ln.words);
          if (words && words.length) row.words = words;
          if (Array.isArray(ln.bg) && ln.bg.length) {
            row.bg = ln.bg.map((b) => ({
              tSec: toSec(b.t),
              teSec: toSec(b.te != null ? b.te : b.end),
              text: String(b.text || ""),
              words: normalizeWords(b.words),
              own: !!b.own,
            }));
            mergeLyricBg(row);
          }
          fitLyricLine(row);
          return row;
        })
        .filter((ln) => ln.text || (ln.words && ln.words.length))
        .sort((a, b) => a.tSec - b.tSec);
      if (lines.length) {
        const rich = val.mode === "rich" || lines.some((l) => l.words && l.words.length);
        out[key] = { lines, rich: !!rich };
      }
    }
    LYRICS_DB = out;
  } catch (e) {
    console.warn("[Noma lyrics]", e);
  }
}

function uid() {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getPlaylist(id) {
  return userLib.playlists.find((p) => p.id === id) || null;
}

function playlistCoverSrc(pl) {
  if (!pl) return PLACEHOLDER;
  if (pl.id === FAVORITES_ID) {
    return "Assets/PlaylistCovers/FavSongsCover.png";
  }
  if (pl.coverMode === "preset" || pl.coverMode === "game") {
    if (pl.coverSrc) return pl.coverSrc;
  }
  // auto: mosaic only if >3 distinct games, else first track's game cover
  const covers = [];
  const seen = new Set();
  for (const ref of pl.tracks || []) {
    if (seen.has(ref.gameId)) continue;
    const g = LIBRARY.find((x) => x.id === ref.gameId);
    if (g?.cover) {
      covers.push(g.cover);
      seen.add(ref.gameId);
    }
  }
  if (!covers.length) return PLACEHOLDER;
  if (covers.length > 3) return covers.slice(0, 4); // mosaic array
  return covers[0]; // single cover
}

/** Apply cover to an <img> OR mosaic container */
function applyCoverToEl(el, pl) {
  if (!el) return;
  const src = playlistCoverSrc(pl);
  if (Array.isArray(src)) {
    if (el.tagName === "IMG") {
      // replace img with mosaic div of same size
      const mosaic = document.createElement("div");
      // keep game-cover-lg / size classes AND force pl-cover-mosaic
      const base = String(el.className || "")
        .replace(/\bpl-card-cover\b/g, "")
        .trim();
      mosaic.className = [base, "pl-cover-mosaic"].filter(Boolean).join(" ");
      if (el.id) mosaic.id = el.id;
      mosaic.innerHTML = src
        .map((u) => `<img src="${escapeHtml(u)}" alt="" draggable="false">`)
        .join("");
      el.replaceWith(mosaic);
      return mosaic;
    }
    el.classList.add("pl-cover-mosaic");
    el.innerHTML = src
      .map((u) => `<img src="${escapeHtml(u)}" alt="" draggable="false">`)
      .join("");
    if (el.tagName === "IMG") el.removeAttribute("src");
    return el;
  }
  // single url
  if (el.tagName === "IMG") {
    el.src = src || PLACEHOLDER;
    return el;
  }
  // was mosaic div → back to img if needed
  if (el.classList.contains("pl-cover-mosaic") && el.id === "game-cover") {
    const img = document.createElement("img");
    img.id = "game-cover";
    img.className = "game-cover-lg";
    img.alt = "";
    img.src = src || PLACEHOLDER;
    el.replaceWith(img);
    return img;
  }
  return el;
}

/** Blurred cover hero behind game/playlist detail (supports mosaic). */
function setDetailHeroBg(src) {
  const hero = document.getElementById("detail-hero-bg");
  const media = document.getElementById("detail-hero-media");
  if (!hero || !media) return;

  if (!src) {
    hero.classList.remove("is-on");
    media.classList.remove("is-mosaic");
    media.style.backgroundImage = "";
    media.innerHTML = "";
    return;
  }

  media.classList.remove("is-mosaic");
  media.innerHTML = "";

  if (Array.isArray(src)) {
    const cells = src.slice(0, 4);
    while (cells.length < 4) cells.push(cells[cells.length - 1] || PLACEHOLDER);
    media.classList.add("is-mosaic");
    media.style.backgroundImage = "";
    media.innerHTML = cells
      .map((u) => `<img src="${escapeHtml(u || PLACEHOLDER)}" alt="" draggable="false">`)
      .join("");
  } else {
    media.style.backgroundImage = `url("${String(src || PLACEHOLDER).replace(/"/g, "%22")}")`;
  }
  hero.classList.add("is-on");
}

function clearDetailHeroBg() {
  setDetailHeroBg(null);
}

function playlistCoverHtml(pl, className = "pl-card-cover") {
  const src = playlistCoverSrc(pl);
  if (Array.isArray(src)) {
    return `<div class="pl-cover-mosaic ${className === "pl-card-cover" ? "" : className}">${src
      .map((u) => `<img src="${escapeHtml(u)}" alt="" draggable="false">`)
      .join("")}</div>`;
  }
  return `<img class="${className}" src="${escapeHtml(src || PLACEHOLDER)}" alt="" draggable="false">`;
}

const MAX_PLAYLISTS = 100;
const MAX_TRACKS_PER_PLAYLIST = 1000;

function createPlaylist(name = "Neue Playlist") {
  const count = (userLib.playlists || []).length;
  if (count >= MAX_PLAYLISTS) {
    showToast?.(`Maximal ${MAX_PLAYLISTS} Playlists`);
    return null;
  }
  const now = Date.now();
  const pl = {
    id: uid(),
    name,
    type: "user",
    pinned: false,
    pinLocked: false,
    coverMode: "auto",
    coverSrc: null,
    tracks: [],
    createdAt: now,
    updatedAt: now,
    lastPlayedAt: 0,
  };
  userLib.playlists.push(pl);
  saveUserLibrary();
  return pl;
}

function sanitizeFilename(name) {
  return String(name || "playlist")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "playlist";
}

/** Download a portable playlist JSON file */
function exportPlaylistToFile(pl) {
  if (!pl) return;
  const payload = {
    format: "noma-playlist-v1",
    exportedAt: Date.now(),
    playlist: {
      name: pl.name,
      coverMode: pl.coverMode || "auto",
      coverSrc: pl.coverSrc ?? null,
      useTrackLoops: !!pl.useTrackLoops,
      shuffleAnchorStart: pl.shuffleAnchorStart || null,
      shuffleAnchorEnd: pl.shuffleAnchorEnd || null,
      tracks: (pl.tracks || []).map((t) => {
        const entry = {
          gameId: t.gameId,
          trackId: t.trackId,
        };
        // Preserve ×-loop amounts (0 is valid = play once)
        if (t.loops !== undefined && t.loops !== null && t.loops !== "") {
          const n = Math.min(99, Math.max(0, Math.floor(Number(t.loops))));
          if (Number.isFinite(n)) entry.loops = n;
        }
        // Preserve link groups
        if (t.linkId) entry.linkId = String(t.linkId);
        return entry;
      }),
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${sanitizeFilename(pl.name)}.noma.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast?.(`„${pl.name}“ exportiert`);
}

/** Import from a noma-playlist-v1 (or loose) JSON file → new playlist */
async function importPlaylistFromFile(file) {
  if (!file) return null;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast?.("Ungültige Datei");
    return null;
  }

  const src =
    data?.format === "noma-playlist-v1" && data.playlist
      ? data.playlist
      : data?.tracks
        ? data
        : null;
  if (!src || !Array.isArray(src.tracks)) {
    showToast?.("Keine gültige Noma-Playlist");
    return null;
  }

  const name = (src.name || file.name.replace(/\.noma\.json$/i, "").replace(/\.json$/i, "") || "Import").slice(0, 80);
  const pl = createPlaylist(name);
  if (!pl) return null;

  // optional cover
  if (src.coverMode) pl.coverMode = src.coverMode;
  if (src.coverSrc != null) pl.coverSrc = src.coverSrc;

  // ×-loop mode for the whole playlist
  if (src.useTrackLoops != null) {
    pl.useTrackLoops = !!src.useTrackLoops;
  }
  if (src.shuffleAnchorStart) pl.shuffleAnchorStart = src.shuffleAnchorStart;
  if (src.shuffleAnchorEnd) pl.shuffleAnchorEnd = src.shuffleAnchorEnd;

  let kept = 0;
  let skipped = 0;
  for (const t of src.tracks) {
    const gameId = t.gameId;
    const trackId = t.trackId || t.id;
    if (!gameId || !trackId) {
      skipped++;
      continue;
    }
    const game = LIBRARY.find((g) => g.id === gameId);
    const track = game?.tracks?.find((x) => x.id === trackId);
    if (!game || !track) {
      skipped++;
      continue;
    }
    const ref = { gameId, trackId };
    // Restore per-track × loops (0 allowed)
    if (t.loops !== undefined && t.loops !== null && t.loops !== "") {
      const n = Math.min(99, Math.max(0, Math.floor(Number(t.loops))));
      if (Number.isFinite(n)) ref.loops = n;
    }
    // Restore link groups
    if (t.linkId) ref.linkId = String(t.linkId);
    pl.tracks.push(ref);
    kept++;
  }
  refreshPlaylistShuffleAnchors(pl);
  pl.updatedAt = Date.now();
  saveUserLibrary();
  renderLibrary?.({ animate: true });

  const skipMsg = skipped ? ` · ${skipped} übersprungen` : "";
  showToast?.(`„${pl.name}“ importiert (${kept} Songs${skipMsg})`);
  return pl;
}

function closeLibCreatePanel() {
  const panel = $("#lib-create-panel");
  const btn = $("#lib-create-btn");
  if (!panel || panel.classList.contains("hidden") || panel.classList.contains("is-closing")) {
    return;
  }
  panel.classList.add("is-closing");
  panel.setAttribute("aria-hidden", "true");
  btn?.setAttribute("aria-expanded", "false");
  const done = () => {
    panel.classList.add("hidden");
    panel.classList.remove("is-closing");
    panel.removeEventListener("animationend", done);
  };
  panel.addEventListener("animationend", done);
  // fallback if animation missing / reduced-motion
  setTimeout(done, 220);
}

function positionLibCreatePanel() {
  const panel = $("#lib-create-panel");
  const btn = $("#lib-create-btn");
  if (!panel || !btn || panel.classList.contains("hidden")) return;

  // fixed so nothing in the library header can clip it
  panel.style.position = "fixed";
  panel.style.right = "auto";

  const r = btn.getBoundingClientRect();
  const pad = 8;
  const prev = panel.style.visibility;
  panel.style.visibility = "hidden";
  panel.classList.remove("hidden");
  const pw = panel.offsetWidth || 220;
  const ph = panel.offsetHeight || 120;
  panel.style.visibility = prev || "";

  let left = r.left;
  let top = r.bottom + 6;

  if (left + pw > window.innerWidth - pad) {
    left = Math.max(pad, window.innerWidth - pw - pad);
  }
  if (left < pad) left = pad;

  // flip above if not enough room below
  if (top + ph > window.innerHeight - pad && r.top > ph + pad) {
    top = r.top - ph - 6;
  }

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}


function toggleLibCreatePanel() {
  const panel = $("#lib-create-panel");
  const btn = $("#lib-create-btn");
  if (!panel) return;
  const willOpen = panel.classList.contains("hidden");
  $("#lib-sort-panel")?.classList.add("hidden");
  if (willOpen) {
    panel.classList.remove("is-closing");
    panel.classList.remove("hidden");
    panel.setAttribute("aria-hidden", "false");
    btn?.setAttribute("aria-expanded", "true");
    positionLibCreatePanel();
  } else {
    closeLibCreatePanel();
  }
}

window.addEventListener("resize", () => positionLibCreatePanel(), { passive: true });
document.addEventListener(
  "scroll",
  () => {
    if (!$("#lib-create-panel")?.classList.contains("hidden")) positionLibCreatePanel();
  },
  { passive: true, capture: true }
);

function togglePinPlaylist(id) {
  const pl = getPlaylist(id);
  if (!pl || pl.pinLocked) return;
  pl.pinned = !pl.pinned;
  pl.updatedAt = Date.now();
  saveUserLibrary();
}

function isAlbumInLibrary(gameId) {
  return userLib.libraryAlbums.includes(gameId);
}

function toggleAlbumInLibrary(gameId) {
  const i = userLib.libraryAlbums.indexOf(gameId);
  if (i >= 0) userLib.libraryAlbums.splice(i, 1);
  else userLib.libraryAlbums.push(gameId);
  saveUserLibrary();
  return isAlbumInLibrary(gameId);
}

function isTrackInPlaylist(plId, gameId, trackId) {
  const pl = getPlaylist(plId);
  if (!pl) return false;
  return (pl.tracks || []).some((t) => t.gameId === gameId && t.trackId === trackId);
}

function isInFavorites(gameId, trackId) {
  return isTrackInPlaylist(FAVORITES_ID, gameId, trackId);
}


function setTrackInPlaylist(plId, gameId, trackId, on) {
  const pl = getPlaylist(plId);
  if (!pl) return false;
  const idx = (pl.tracks || []).findIndex(
    (t) => t.gameId === gameId && t.trackId === trackId
  );
  if (on && idx < 0) {
    if ((pl.tracks || []).length >= MAX_TRACKS_PER_PLAYLIST) {
      showToast?.(`Maximal ${MAX_TRACKS_PER_PLAYLIST} Titel pro Playlist`);
      return false;
    }
    pl.tracks.push({ gameId, trackId });
  }
  if (!on && idx >= 0) pl.tracks.splice(idx, 1);
  pl.updatedAt = Date.now();
  saveUserLibrary();

  // If this is the playlist currently driving playback, mirror into queue
  if (on && state.playingPlaylistId === plId) {
    insertIntoPlayingPlaylistQueue(plId, gameId, trackId);
  } else if (!on && state.playingPlaylistId === plId) {
    resyncQueueAfterPlaylistChange(plId);
  }
  return true;
}

/** Insert a newly-added playlist track into the live queue at playlist order. */
function insertIntoPlayingPlaylistQueue(plId, gameId, trackId) {
  if (state.playingPlaylistId !== plId) return;
  if (state.queueIndex < 0 || !state.queue.length) return;
  if (state.queue.some((i) => i.gameId === gameId && i.track?.id === trackId)) return;

  const pl = getPlaylist(plId);
  const game = LIBRARY.find((g) => g.id === gameId);
  const track = game?.tracks?.find((t) => t.id === trackId);
  if (!pl || !track) return;

  const order = pl.tracks || [];
  const newOrd = order.findIndex((t) => t.gameId === gameId && t.trackId === trackId);
  if (newOrd < 0) return;

  let insertAt = state.queue.length;
  for (let i = 0; i < state.queue.length; i++) {
    const q = state.queue[i];
    const qOrd = order.findIndex(
      (t) => t.gameId === q.gameId && t.trackId === q.track?.id
    );
    // skip items not from this playlist (user-added foreign songs)
    if (qOrd < 0) continue;
    if (qOrd >= newOrd) {
      insertAt = i;
      break;
    }
  }

  const item = { gameId, track, insert: null };
  state.queue.splice(insertAt, 0, item);
  if (insertAt <= state.queueIndex) state.queueIndex++;

  if (state.shuffle && unshuffledQueue) {
    const uAt = Math.min(insertAt, unshuffledQueue.length);
    unshuffledQueue.splice(uAt, 0, { ...item });
  }

  renderQueue();
  updatePlayerUI();
}

function setPlayingPlaylist(plId) {
  state.playingPlaylistId = plId || null;
  markPlayingLibraryCards();
}

function clearPlayingPlaylist() {
  state.playingPlaylistId = null;
  markPlayingLibraryCards();
}

/** After playlist track list changes: keep live queue in sync / skip if current was removed. */
function resyncQueueAfterPlaylistChange(plId) {
  if (state.playingPlaylistId !== plId) return;
  const pl = getPlaylist(plId);
  if (!pl || !(pl.tracks || []).length) {
    resetPlayerToIdle();
    return;
  }
  const items = resolvePlaylistTracks(pl).map((it) => ({
    gameId: it.gameId,
    track: it.track,
    insert: null,
  }));
  if (!items.length) {
    resetPlayerToIdle();
    return;
  }

  const cur = state.queue[state.queueIndex];
  const curId = cur?.track?.id;
  const curGame = cur?.gameId;
  const stillThere = items.findIndex(
    (q) => q.track?.id === curId && q.gameId === curGame
  );

  state.queue = items;
  unshuffledQueue = null;

  if (stillThere >= 0) {
    // Same song still in playlist — only refresh chrome
    state.queueIndex = stillThere;
    renderQueue();
    updatePlayerUI();
    markPlayingTrack?.(curId);
    return;
  }

  // Current track was removed → play the track now at this slot (or clamp)
  state.queueIndex = Math.min(
    Math.max(0, state.queueIndex),
    state.queue.length - 1
  );
  playCurrent();
  renderQueue();
  updatePlayerUI();
}

function markPlayingLibraryCards() {
  const pid = state.playingPlaylistId;
  const gid =
    !pid && state.queue[state.queueIndex]
      ? state.queue[state.queueIndex].gameId
      : null;

  const paintEq = (el, on) => {
    el.classList.toggle("is-playing", !!on);
    const bars = el.querySelectorAll(".pl-card-eq i, .pl-list-eq i");
    if (!on) {
      el.classList.remove("audio-on");
      bars.forEach((bar) => {
        bar.style.transition = "";
        bar.style.transform = "";
        bar.style.animation = "";
      });
      return;
    }
    if (state.playing) {
      bars.forEach((bar) => {
        bar.style.transition = "";
        bar.style.transform = "";
        bar.style.animation = "";
      });
      el.classList.add("audio-on");
    } else {
      // same smooth pause as markPlayingGameCards / track rows
      bars.forEach((bar) => {
        const current = getComputedStyle(bar).transform;
        bar.style.animation = "none";
        bar.style.transform =
          current === "none" ? "scaleY(0.35)" : current;
        requestAnimationFrame(() => {
          bar.style.transition =
            "transform 0.35s cubic-bezier(0.22, 1, 0.36, 1)";
          bar.style.transform = "scaleY(0.35)";
        });
      });
      el.classList.remove("audio-on");
    }
  };

  document.querySelectorAll("#lib-browse [data-kind='playlist']").forEach((el) => {
    paintEq(el, !!(pid && el.dataset.plId === pid));
  });
  document.querySelectorAll("#lib-browse [data-kind='game']").forEach((el) => {
    paintEq(el, !!( !pid && gid && el.dataset.gameId === gid ));
  });
}

function toggleFavorite(gameId, trackId) {
  const on = !isInFavorites(gameId, trackId);
  setTrackInPlaylist(FAVORITES_ID, gameId, trackId, on);
  return on;
}

/** True if track is in at least one playlist */
function isTrackInAnyPlaylist(gameId, trackId) {
  return userLib.playlists.some((p) => isTrackInPlaylist(p.id, gameId, trackId));
}

const FAV_PLUS_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>`;
const FAV_CHECK_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>`;

function paintFavButton(btn, on) {
  if (!btn) return;
  btn.classList.toggle("is-fav", !!on);
  btn.innerHTML = on ? FAV_CHECK_SVG : FAV_PLUS_SVG;
  btn.setAttribute("aria-label", on ? "In Playlist" : "Zur Playlist");
}

/** Refresh + buttons on open album + search after playlist changes */
function syncTrackPlusButtons(gameId, trackId) {
  const on = isTrackInAnyPlaylist(gameId, trackId);
  document
    .querySelectorAll(
      `.track-fav-btn[data-fav-track="${CSS.escape(trackId)}"], .gs-fav-btn[data-game-id="${CSS.escape(gameId)}"][data-track-id="${CSS.escape(trackId)}"]`
    )
    .forEach((btn) => paintFavButton(btn, on));
}

/** Runtime-only target when quickAdd is OFF. Settings.quickAddPlaylistId is never auto-changed. */
let sessionQuickAddId = FAVORITES_ID;

function getEffectiveQuickTarget() {
  if (settings.quickAddEnabled && settings.quickAddPlaylistId) {
    return settings.quickAddPlaylistId;
  }
  return sessionQuickAddId || FAVORITES_ID;
}

/**
 * + click:
 * - quickAdd ON  → add to settings.quickAddPlaylistId; if already in it → open menu
 * - quickAdd OFF → add to sessionQuickAddId (default Lieblingssongs);
 *   if already in it → open menu. Menu with exactly one selection updates session only.
 */
function handleTrackPlusClick(gameId, trackId) {
  if (!gameId || !trackId) return;

  const game = LIBRARY.find((g) => g.id === gameId);
  const track = game?.tracks?.find((t) => t.id === trackId);
  const inAny = isTrackInAnyPlaylist(gameId, trackId);
  // + inside a playlist always wins over settings quick-add
  const targetId = window.__forcePlaylistSelectId || getEffectiveQuickTarget();

  // Already in any playlist → open menu (never auto-remove on +)
  // Exception: forced target or quickAdd ON and not yet in the goal → add to goal
  if (inAny) {
    if (
      (window.__forcePlaylistSelectId || settings.quickAddEnabled) &&
      !isTrackInPlaylist(targetId, gameId, trackId)
    ) {
      setTrackInPlaylist(targetId, gameId, trackId, true);
      const pl = getPlaylist(targetId);
      showToast?.({
        title: track?.title || "Song",
        sub: `Zu „${pl?.name || "Lieblingssongs"}“ hinzugefügt`,
        cover: game?.cover || PLACEHOLDER,
      });
      syncTrackPlusButtons(gameId, trackId);
      if (typeof renderLibrary === "function") renderLibrary({ animate: false });
      return;
    }
    openAddToPlaylistMenu(gameId, trackId);
    return;
  }

  // No checkmark → quick-add to effective target
  setTrackInPlaylist(targetId, gameId, trackId, true);
  const pl = getPlaylist(targetId);
  showToast?.({
    title: track?.title || "Song",
    sub: `Zu „${pl?.name || "Lieblingssongs"}“ hinzugefügt`,
    cover: game?.cover || PLACEHOLDER,
  });
  syncTrackPlusButtons(gameId, trackId);
  // Do NOT rebuild playlist detail while global search is open (that closes search)
  if (!globalSearchOpen && state.currentPlaylist) {
    if (targetId === state.currentPlaylist.id) {
      refreshOpenPlaylistDetail({
        flashTrackId: trackId,
        flashType: isTrackInPlaylist(targetId, gameId, trackId) ? "add" : "remove",
      });
    } else {
      refreshOpenPlaylistDetail();
    }
  }
  if (typeof renderLibrary === "function") renderLibrary({ animate: false });
}

function toastAlbumLib(game, added) {
  const title = game?.title || game?.name || "Album";
  const cover = game?.cover || game?.image || "";
  showToast?.({
    title,
    sub: added ? "Zur Bibliothek hinzugefügt" : "Aus Bibliothek entfernt",
    cover,
  });
}

window.__PLAYLIST_PRESETS = [
  "Nachthimmel mit Mond und Bäumen.jpg",   // ← your file names here
];

const CONSOLE_META = {
  switch2: {
    id: "switch2",
    label: "Nintendo Switch 2",
    logo: "Assets/Filter/Console/Nintendo_Switch2_Logo.png",
  },
  ps5: {
    id: "ps5",
    label: "PlayStation 5",
    logo: "Assets/Filter/Console/PS5_Logo.png",
  },
  switch: {
    id: "switch",
    label: "Nintendo Switch",
    logo: "Assets/Filter/Console/Nintendo_Switch_Logo.png",
  },
  wiiu: {
    id: "wiiu",
    label: "Wii U",
    logo: "Assets/Filter/Console/WiiU_Logo.webp",
  },
  wii: {
    id: "wii",
    label: "Wii",
    logo: "Assets/Filter/Console/Wii_Logo.png",
  },
  gamecube: {
    id: "gamecube",
    label: "GameCube",
    logo: "Assets/Filter/Console/GameCube_Logo.png",
  },
  ps2: {
    id: "ps2",
    label: "PlayStation 2",
    logo: "Assets/Filter/Console/PS2_Logo.png",
  },
  n64: {
    id: "n64",
    label: "Nintendo 64",
    logo: "Assets/Filter/Console/Nintendo64_Logo.webp",
  },
  snes: {
    id: "snes",
    label: "SNES",
    logo: "Assets/Filter/Console/SNES_Logo.png",
  },
};

const FRANCHISE_META = {
  mario: {
    id: "mario",
    label: "Super Mario",
    logo: "Assets/Filter/Franchise/SuperMario_Logo.png",
  },
  mariokart: {
    id: "mariokart",
    label: "Mario Kart",
    logo: "Assets/Filter/Franchise/MarioKart_Logo.png",
  },
  marioparty: {
    id: "marioparty",
    label: "Mario Party",
    logo: "Assets/Filter/Franchise/MarioParty_Logo.png",
  },
  donkeykong: {
    id: "donkeykong",
    label: "Donkey Kong",
    logo: "Assets/Filter/Franchise/DonkeyKong_Logo.png",
  },
  zelda: {
    id: "zelda",
    label: "The Legend of Zelda",
    logo: "Assets/Filter/Franchise/Zelda_Logo.webp",
  },
  kirby: {
    id: "kirby",
    label: "Kirby",
    logo: "Assets/Filter/Franchise/Kirby_Logo.png",
  },
  astrobot: {
    id: "astrobot",
    label: "Astro Bot",
    logo: "Assets/Filter/Franchise/AstroBot_Logo.png",
  },
};

let gamesViewMode = "console"; // "console" | "franchise"
let gamesNavLocked = false;
let otherNavLocked = false;
let libNavLocked = false;
const albumViewMemory = new Map(); // gameId -> { scrollTop, query }
let searchReturn = null; // { type: "games"|"game"|"playlists"|"category", ... }
let globalSearchOpen = false;
let gamesLocalQuery = "";
let gamesSearchScrollY = null;

/** Back stack when opening game→game (max 5 = 4 previous + current path). */
const GAME_NAV_MAX = 5;
let gameNavStack = []; // [{ gameId, ret }]

function pushGameNav(entry) {
  gameNavStack.push(entry);
  while (gameNavStack.length > GAME_NAV_MAX) gameNavStack.shift();
}
function clearGameNavStack() {
  gameNavStack = [];
}

const gsPrefs = {
  hideGames: false,
  hideMovies: false,
  hideShows: false,
  hideSongs: false,
  filter: "all", // all | game | movie | show | song | franchise | console | composer
  sort: "relevance", // relevance | az | length | year
  dir: "desc", // desc default
};

/** Scroll positions for list pages (restored when leaving a game/playlist). */
const listScrollMemory = {
  games: 0,
  library: 0,
  other: 0,
  category: Object.create(null), // `${mode}:${catKey}` → scrollTop
};

function getGamesBrowseEl() {
  return $("#games-browse");
}
function getLibBrowseEl() {
  return $("#lib-browse");
}

function saveListScroll(kind, key) {
  if (kind === "games") {
    const el = getGamesBrowseEl();
    if (el) listScrollMemory.games = el.scrollTop || 0;
  } else if (kind === "library") {
    const el = getLibBrowseEl();
    if (el) listScrollMemory.library = el.scrollTop || 0;
  } else if (kind === "other") {
    const el = $("#other-browse");
    if (el) listScrollMemory.other = el.scrollTop || 0;
  } else if (kind === "category" && key) {
    const el = getGamesBrowseEl();
    if (el) listScrollMemory.category[key] = el.scrollTop || 0;
  }
}

function restoreListScroll(kind, key) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (kind === "games") {
        const el = getGamesBrowseEl();
        if (el) el.scrollTop = listScrollMemory.games || 0;
      } else if (kind === "library") {
        const el = getLibBrowseEl();
        if (el) el.scrollTop = listScrollMemory.library || 0;
      } else if (kind === "other") {
        const el = $("#other-browse");
        if (el) el.scrollTop = listScrollMemory.other || 0;
      } else if (kind === "category" && key) {
        const el = getGamesBrowseEl();
        if (el) el.scrollTop = listScrollMemory.category[key] || 0;
      }
    });
  });
}

let settings = { ...DEFAULT_SETTINGS };

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    settings.loopTimes = clampInt(parsed.loopTimes, 1, 99, 2);
    settings.loopStepPlus = clampInt(parsed.loopStepPlus, 1, 20, DEFAULT_SETTINGS.loopStepPlus);
    settings.loopStepMinus = clampInt(parsed.loopStepMinus, 1, 20, DEFAULT_SETTINGS.loopStepMinus);
    settings.transitionSec = [0, 5, 10].includes(parsed.transitionSec)
      ? parsed.transitionSec
      : 10;
    const vol = Number(parsed.volume);
    settings.volume = Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : 0.5;
    settings.queueLoop =
      typeof parsed.queueLoop === "boolean"
        ? parsed.queueLoop
        : DEFAULT_SETTINGS.queueLoop;
    settings.queueNoDupes =
      typeof parsed.queueNoDupes === "boolean"
        ? parsed.queueNoDupes
        : DEFAULT_SETTINGS.queueNoDupes;
    settings.queuePastePos =
      parsed.queuePastePos === "before" ? "before" : "after";
    settings.normalizeVolume =
      typeof parsed.normalizeVolume === "boolean"
        ? parsed.normalizeVolume
        : DEFAULT_SETTINGS.normalizeVolume;
    settings.bgMode =
      parsed.bgMode === "css" || parsed.bgMode === "kawarp"
        ? parsed.bgMode
        : DEFAULT_SETTINGS.bgMode;
    settings.autoCollapseAlbum =
      typeof parsed.autoCollapseAlbum === "boolean"
        ? parsed.autoCollapseAlbum
        : DEFAULT_SETTINGS.autoCollapseAlbum;
    settings.quickAddEnabled =
      typeof parsed.quickAddEnabled === "boolean"
        ? parsed.quickAddEnabled
        : DEFAULT_SETTINGS.quickAddEnabled;
    settings.quickAddPlaylistId =
      typeof parsed.quickAddPlaylistId === "string" && parsed.quickAddPlaylistId
        ? parsed.quickAddPlaylistId
        : DEFAULT_SETTINGS.quickAddPlaylistId;
    settings.lyricsAutoOpen =
      typeof parsed.lyricsAutoOpen === "boolean"
        ? parsed.lyricsAutoOpen
        : DEFAULT_SETTINGS.lyricsAutoOpen;
    settings.letterWave =
      typeof parsed.letterWave === "boolean"
        ? parsed.letterWave
        : DEFAULT_SETTINGS.letterWave;
    settings.richAsStandard =
      typeof parsed.richAsStandard === "boolean"
        ? parsed.richAsStandard
        : DEFAULT_SETTINGS.richAsStandard;
    settings.showTooltips =
      typeof parsed.showTooltips === "boolean"
        ? parsed.showTooltips
        : DEFAULT_SETTINGS.showTooltips;
  } catch (_) {}
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  if (typeof scheduleCloudSync === "function") scheduleCloudSync();
}

function withGamesNavLock(fn, ms = 420) {
  if (gamesNavLocked) return;
  gamesNavLocked = true;
  try {
    fn();
  } finally {
    setTimeout(() => {
      gamesNavLocked = false;
    }, ms);
  }
}

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function getTransitionSec() {
  return settings.transitionSec;
}

function isMobileLike() {
  return isIOS() || /Android/i.test(navigator.userAgent || "") ||
    (navigator.maxTouchPoints > 1 && window.innerWidth < 900);
}

const RESTART_THRESHOLD = 10; // seconds
// iOS 27 is picky about short gain ramps → audible clicks on start
const CLICK_RAMP = isIOS() || isMobileLike?.() ? 0.09 : 0.04;

let transitioning = false;
let transitionStartedAt = 0; // audioCtx.currentTime
let transitionProgress = 0; // seconds into the fade when paused
let lastLoopCycle = -1; // -1 = still in first playthrough (before any wrap)
let forceFullLoop = false; // true when track has LoopFromStoE
let scrubbing = false;
let mediaSeekGuardUntil = 0; // block auto-loop wrap right after a seek
/** URLs that can't HTML-seek — always use AudioBuffer for seeks. */
const mediaSeekFailedUrls = new Set();
let mediaSeekFallbackBusy = false;
let queueDragging = false; // true while a queue row is being dragged
let queueDragFrom = -1; // index of the row being dragged, or -1
let playGen = 0; // invalidates in-flight playCurrent when skipping
let softEndTimer = null; // wall-clock backup for fade → next
let softEndFadeAt = 0;   // audioCtx.currentTime when fade should start
let softEndFadeSec = 0;
let softEndStartTimer = null; // sets transitioning when fade begins
let pauseStopGen = 0; // invalidates delayed pause cleanup after resume
let bufferCtxSuspended = false; // true = BFSTM paused via AudioContext.suspend()
let softEndRemainMs = 0;        // wall-clock soft-end left when suspended
let softEndStartRemainMs = 0;

// ── Sleep / Ruhemodus ──
let sleepEndsAt = 0;       // Date.now() deadline (duration mode)
let sleepMode = null;      // null | "duration" | "end" | "queue"
let sleepTickId = null;

// Fullscreen queue: true = prefer expanded in FS; false = prefer small floating
let fsQueuePreferOpen = true;
let queuePanelCloseTimer = null;
let queueOpenOutsideFs = false; // was floating open when entering FS?
let fsQueueRestoreOnReopen = false;

const PLACEHOLDER = "Assets/MusicPlayer/PlaceholderImage.jpg";

const $ = (sel) => document.querySelector(sel);
const gamesGrid = $("#games-grid");
const gameDetail = $("#game-detail");
const tabGames = $("#tab-games");
const tabPlaylists = $("#tab-playlists");
const trackListEl = $("#track-list");
const contextMenu = $("#context-menu");
const bgLayer = $("#bg-layer");
const bgKawarpCanvas = $("#bg-kawarp");

let kawarp = null;
let kawarpReady = false;
let lastBgUrl = "";

let contextTrack = null;

// ─── Web Audio state ───────────────────────────────────────────
let unshuffledQueue = null; // canonical order while shuffle is on
let audioCtx = null;
let currentSource = null;
let currentGain = null;
let startTime = 0;       // audioCtx.currentTime when source started
let pauseOffset = 0;     // seconds already played when paused
let animFrame = null;
let decodedBuffer = null;
let loopStartSample = 0;
let sampleRate = 44100;
let masterVolume = 1; // 0–1

function isIOS() {
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Route Web Audio like music apps — ignore ringer mute on iOS 17+. */
function ensurePlaybackAudioSession() {
  try {
    if ("audioSession" in navigator && navigator.audioSession) {
      navigator.audioSession.type = "playback";
    }
  } catch (_) {}
}

let mediaEl = null;       // HTMLAudioElement when streaming
let useMediaEl = false;   // true = not using AudioBuffer
let mediaRaf = null;
let mediaLoopStart = 0;   // seconds
let mediaForceFullLoop = false;

function applyBgModeClass() {
  document.body.classList.toggle("bg-mode-kawarp", settings.bgMode === "kawarp" && kawarpReady);
  document.body.classList.toggle("bg-mode-css", settings.bgMode !== "kawarp" || !kawarpReady);
}

async function initKawarp() {
  if (!bgKawarpCanvas) {
    kawarpReady = false;
    applyBgModeClass();
    return;
  }
  try {
    kawarp = new Kawarp(bgKawarpCanvas, {
      warpIntensity: 1.0,
      blurPasses: 8,
      animationSpeed: 1.0,
      transitionDuration: 1200,
      saturation: 1.5,
      tintColor: [0.04, 0.04, 0.06],
      tintIntensity: 0.2,
      dithering: 0.008,
      scale: 1.15,
    });
    // Idle look = same PlaceholderImage as empty player cover (frozen until play)
    await kawarp.loadImage(PLACEHOLDER);
    kawarpReady = true;
    try {
      kawarp.start(); // idle placeholder animates until a track is paused
    } catch (_) {}
  } catch (err) {
    console.warn("[Noma] Kawarp init failed — CSS background fallback", err);
    kawarp = null;
    kawarpReady = false;
  }
  applyBgModeClass();
  syncKawarpPlayback();
}

/** Ambient: PlaceholderImage when idle; album cover when a track is queued. */
let bgLoadGen = 0;

function setAmbientBackground(url, { force = false } = {}) {
  const idle =
    !url ||
    url === PLACEHOLDER ||
    state.queueIndex < 0 ||
    state.queue.length === 0;

  const src = idle ? PLACEHOLDER : url;
  const key = idle ? "__idle__" : src;
  if (!force && key === lastBgUrl) return;
  lastBgUrl = key;

  if (bgLayer) {
    bgLayer.style.backgroundImage = `url("${src}")`;
  }

  if (settings.bgMode === "kawarp" && kawarp && kawarpReady) {
    const gen = ++bgLoadGen;
    // Hold start() through the whole crossfade (transitionDuration is 700ms)
    kawarpTransitionUntil = performance.now() + 1300;
    try {
      kawarp.start();
    } catch (_) {}

    Promise.resolve(kawarp.loadImage(src))
      .then(() => {
        if (gen !== bgLoadGen) return;
        setTimeout(() => {
          if (gen !== bgLoadGen) return;
          kawarpTransitionUntil = 0;
          syncKawarpPlayback();
        }, 1250);
      })
      .catch((err) => {
        console.warn("[Noma] Kawarp loadImage failed", err);
        kawarpTransitionUntil = 0;
      });
  } else {
    syncKawarpPlayback();
  }
}

function onBgResize() {
  try {
    kawarp?.resize();
  } catch (_) {}
}

/** Kawarp motion: run while playing OR idle (placeholder); freeze only when paused mid-track. */
let kawarpTransitionUntil = 0;

let kawarpSpeedRaf = 0;
let kawarpSpeedTarget = 1;
let kawarpSpeedCurrent = 1;
let kawarpStopTimer = 0;

function setKawarpSpeed(v) {
  if (!kawarp) return;
  const n = Math.max(0, Math.min(1.25, Number(v) || 0));
  kawarpSpeedCurrent = n;
  try {
    // runtime knobs (supported by @kawarp/core when present)
    if ("animationSpeed" in kawarp) kawarp.animationSpeed = n;
    if (kawarp.options && typeof kawarp.options === "object") {
      kawarp.options.animationSpeed = n;
    }
  } catch (_) {}
}

function rampKawarpSpeed(to, ms = 1400) {
  if (!kawarp || !kawarpReady) return;
  cancelAnimationFrame(kawarpSpeedRaf);
  const from = kawarpSpeedCurrent;
  const start = performance.now();
  const dur = Math.max(200, ms);
  kawarpSpeedTarget = to;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    // ease in-out
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    setKawarpSpeed(from + (to - from) * e);
    if (t < 1) kawarpSpeedRaf = requestAnimationFrame(tick);
  };
  kawarpSpeedRaf = requestAnimationFrame(tick);
}

function syncKawarpPlayback() {
  if (!kawarp || !kawarpReady || settings.bgMode !== "kawarp") return;

  const idle = state.queueIndex < 0 || state.queue.length === 0;
  const inTransition = performance.now() < kawarpTransitionUntil;
  const shouldRun =
    document.visibilityState === "visible" &&
    (state.playing || idle || inTransition);

  try {
    clearTimeout(kawarpStopTimer);
    if (shouldRun) {
      kawarp.start();
      // play / idle: ease motion back up with the opacity fade
      rampKawarpSpeed(state.playing ? 1 : 0.55, 1400);
    } else {
      // pause: keep rendering while speed eases to 0, then freeze
      try {
        kawarp.start();
      } catch (_) {}
      rampKawarpSpeed(0, 1400);
      kawarpStopTimer = setTimeout(() => {
        if (state.playing) return;
        const idleNow = state.queueIndex < 0 || state.queue.length === 0;
        const stillTrans = performance.now() < kawarpTransitionUntil;
        if (idleNow || stillTrans) return;
        try {
          kawarp.stop();
        } catch (_) {}
      }, 1500);
    }
  } catch (_) {}
}

// One element for real stream plays (opus/m4a) — separate from silent shield
let persistentMediaEl = null;

function getPersistentMedia() {
  if (!persistentMediaEl) {
    persistentMediaEl = new Audio();
    persistentMediaEl.preload = "auto";
    persistentMediaEl.setAttribute("playsinline", "");
    persistentMediaEl.setAttribute("webkit-playsinline", "");
  }
  return persistentMediaEl;
}

/**
 * HTMLAudio silent anchor for iOS Media Session (lock screen play/pause).
 * Pure Web Audio alone does NOT drive session controls on iOS.
 * Uses a generated silent WAV (zeros) — not silence.m4a (that file’s loop seams clicked).
 */
let silentShieldEl = null;
let bgSessionKeepAliveId = null;

/** 1s pure-zero WAV as blob: URL — valid for iOS Media Session, no m4a loop clicks, cheap to build once. */
let _silentWavUrl = null;
function silentWavUri() {
  if (_silentWavUrl) return _silentWavUrl;
  const sampleRate = 44100;
  const numSamples = sampleRate; // 1 second of zeros
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const w = (o, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  w(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  w(8, "WAVE");
  w(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  w(36, "data");
  view.setUint32(40, dataSize, true);
  // Android Media Session drops all-zero buffers — write a very quiet 440Hz tone
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin((i * 2 * Math.PI * 440) / sampleRate) * 8; // ~ -72 dBFS
    view.setInt16(44 + i * 2, sample | 0, true);
  }
  _silentWavUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  return _silentWavUrl;
}

function getSilentShieldEl() {
  if (!silentShieldEl) {
    silentShieldEl = new Audio();
    silentShieldEl.preload = "auto";
    silentShieldEl.loop = true;
    silentShieldEl.volume = 0.001;
    silentShieldEl.setAttribute("playsinline", "");
    silentShieldEl.setAttribute("webkit-playsinline", "");
  }
  return silentShieldEl;
}

function isAndroidDevice() {
  return /Android/i.test(navigator.userAgent || "");
}

/** Android: BFSTM must play through HTMLMediaElement or Media Session stays dead.
 *  AudioContext alone never creates a notification; a separate silent <audio>
 *  is paused by the OS as soon as Web Audio starts. So on Android the graph is:
 *  BufferSource → Gain → MediaStreamDestination → <audio in DOM>. */
let androidSessionDest = null;
let androidSessionEl = null;
let androidUnlockOsc = null;
let androidUnlockGain = null;

function ensureAndroidMediaBridge(ctx) {
  if (!isAndroidDevice() || !ctx) return null;
  try {
    if (!androidSessionDest) {
      androidSessionDest = ctx.createMediaStreamDestination();
    }
    if (!androidSessionEl) {
      androidSessionEl = new Audio();
      androidSessionEl.setAttribute("playsinline", "");
      androidSessionEl.setAttribute("webkit-playsinline", "");
      androidSessionEl.preload = "auto";
      androidSessionEl.autoplay = true;
      androidSessionEl.muted = false;
      androidSessionEl.volume = 1;
      // Must be in the document for many Android Chrome builds
      androidSessionEl.style.cssText =
        "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-99px;top:-99px";
      document.body.appendChild(androidSessionEl);
    }
    if (androidSessionEl.srcObject !== androidSessionDest.stream) {
      androidSessionEl.srcObject = androidSessionDest.stream;
    }
    return { dest: androidSessionDest, el: androidSessionEl };
  } catch (err) {
    console.warn("[Noma] Android media bridge failed", err);
    return null;
  }
}

/** Call synchronously inside the first tap — starts stream + <audio>.play(). */
function kickAndroidMediaBridgeSync() {
  if (!isAndroidDevice()) return;
  try {
    const ctx = ensureAudioContext();
    const bridge = ensureAndroidMediaBridge(ctx);
    if (!bridge) return;

    // Tiny oscillator so the MediaStream is "live" before BFSTM is decoded
    try {
      if (androidUnlockOsc) {
        try {
          androidUnlockOsc.stop();
        } catch (_) {}
        try {
          androidUnlockOsc.disconnect();
        } catch (_) {}
        androidUnlockOsc = null;
      }
      if (androidUnlockGain) {
        try {
          androidUnlockGain.disconnect();
        } catch (_) {}
        androidUnlockGain = null;
      }
      androidUnlockGain = ctx.createGain();
      androidUnlockGain.gain.value = 0.0008;
      androidUnlockOsc = ctx.createOscillator();
      androidUnlockOsc.frequency.value = 20;
      androidUnlockOsc.connect(androidUnlockGain);
      androidUnlockGain.connect(bridge.dest);
      androidUnlockOsc.start();
    } catch (_) {}

    bridge.el.muted = false;
    bridge.el.volume = 1;
    const p = bridge.el.play();
    if (p && typeof p.catch === "function") p.catch(() => {});

    try {
      bindMediaSession();
      updateMediaSession();
      navigator.mediaSession.playbackState = "playing";
    } catch (_) {}
  } catch (_) {}
}

function stopAndroidUnlockTone() {
  try {
    if (androidUnlockOsc) {
      androidUnlockOsc.stop();
      androidUnlockOsc.disconnect();
    }
  } catch (_) {}
  try {
    if (androidUnlockGain) androidUnlockGain.disconnect();
  } catch (_) {}
  androidUnlockOsc = null;
  androidUnlockGain = null;
}

function startAndroidMediaBridge() {
  if (!isAndroidDevice()) return;
  const ctx = ensureAudioContext();
  const bridge = ensureAndroidMediaBridge(ctx);
  if (!bridge) return;
  try {
    bridge.el.muted = false;
    bridge.el.volume = 1;
    if (bridge.el.paused) {
      const p = bridge.el.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) {}
}

function stopAndroidMediaBridge() {
  stopAndroidUnlockTone();
  if (!androidSessionEl) return;
  try {
    androidSessionEl.pause();
  } catch (_) {}
}

async function startSilentShield() {
  const el = getSilentShieldEl();
  if (!el) return;
  try {
    // Always give the shield a real src — PC/iOS Media Session for pure BFSTM
    // needs a playing HTMLMediaElement. (Android alone used to set src; non-Android
    // skipped it → play() failed → SMTC/lock controls dead until a non-BFSTM played.)
    const url = silentWavUri();
    if (el.src !== url) {
      el.src = url;
      el.loop = true;
    }
    el.muted = false;
    if (isAndroidDevice()) {
      // High enough that Chrome/Android keep the notification; still inaudible under music
      el.volume = 0.08;
    } else {
      el.volume = 0.001;
    }
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.then === "function") await p;
    }
  } catch (_) {}
}

/** Same as startSilentShield but el.play() is started in THIS turn (Media Session gesture). */
function kickSilentShieldSync() {
  ensurePlaybackAudioSession();
  const el = getSilentShieldEl();
  try {
    const url = silentWavUri();
    if (el.src !== url) {
      el.src = url;
      el.loop = true;
    }
    el.muted = false;
    // Android ignores ~0 volume / pure digital silence for Media Session
    el.volume = isAndroidDevice() ? 0.08 : 0.001;
    // Do not await — must run inside the Media Session / click stack
    return el.play();
  } catch (_) {
    return Promise.resolve();
  }
}

function stopSilentShield() {
  if (!silentShieldEl) return;
  try {
    silentShieldEl.pause();
  } catch (_) {}
}

function clearBgSessionKeepAlive() {
  if (bgSessionKeepAliveId) {
    clearInterval(bgSessionKeepAliveId);
    bgSessionKeepAliveId = null;
  }
}

/** While backgrounded + playing: keep silence alive and force Media Session = playing. */
function startBgSessionKeepAlive() {
  clearBgSessionKeepAlive();
  if (!state.playing) return;
  bgSessionKeepAliveId = setInterval(() => {
    if (!state.playing || document.visibilityState === "visible") {
      clearBgSessionKeepAlive();
      return;
    }
    ensurePlaybackAudioSession();
    // Re-assert session so lock screen never sticks on "paused"
    try {
      navigator.mediaSession.playbackState = "playing";
    } catch (_) {}
    // Silence element often gets paused by iOS on lock — restart it
    startSilentShield().catch(() => {});
    if (useMediaEl && mediaEl) {
      // Only nudge if we still believe we're playing AND element is alive
      if (!state.playing) {
        clearBgSessionKeepAlive();
        return;
      }
      try {
        if (audioCtx && audioCtx.state === "running") {
          audioCtx.suspend().catch(() => {});
        }
      } catch (_) {}
      try {
        mediaEl.volume = effectiveVolume();
      } catch (_) {}
      // Don't call play() if user paused via Media Session (state.playing false already cleared above)
      if (!mediaEl.paused) {
        // already running — just re-assert session
      } else if (state.playing) {
        mediaEl.play().catch(() => {});
      }
    }
    try {
      updateMediaSession();
    } catch (_) {}
  }, 1500);
}

/** Full teardown when the tab/PWA is closed or killed — not on mere lock/minimize. */
function teardownOnAppKill() {
  try {
    try {
      if (typeof endListenSession === "function") endListenSession();
      else if (typeof flushListenTime === "function") flushListenTime({ force: true });
    } catch (_) {}
    clearBgSessionKeepAlive();
    playGen++;
    clearSoftEndTimers();
    if (typeof cancelTransition === "function") cancelTransition(false);
    transitioning = false;
    state.playing = false;

    // Media Session wipe first
    if (typeof clearMediaSessionHard === "function") {
      clearMediaSessionHard();
    } else if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.playbackState = "none";
      } catch (_) {}
      try {
        navigator.mediaSession.metadata = null;
      } catch (_) {}
      for (const action of [
        "play",
        "pause",
        "previoustrack",
        "nexttrack",
        "seekto",
        "seekbackward",
        "seekforward",
      ]) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch (_) {}
      }
    }

    // Web Audio graph
    if (currentSource) {
      try {
        currentSource.onended = null;
        currentSource.stop();
        currentSource.disconnect();
      } catch (_) {}
      currentSource = null;
    }
    if (currentGain) {
      try {
        currentGain.disconnect();
      } catch (_) {}
      currentGain = null;
    }
    if (animFrame) {
      cancelAnimationFrame(animFrame);
      animFrame = null;
    }
    if (mediaRaf) {
      cancelAnimationFrame(mediaRaf);
      mediaRaf = null;
    }

    // Dual-stream elements
    streamHandoffArmed = false;
    for (const el of [mediaA, mediaB]) {
      if (!el) continue;
      try {
        el.onended = null;
        el.ontimeupdate = null;
        el.pause();
        el.removeAttribute("src");
        el.load();
      } catch (_) {}
    }
    mediaA = mediaB = null;

    // Silence shield — destroy, not just pause
    stopSilentShield();
    if (typeof stopSilentShield === "function") {
      try {
        stopSilentShield();
      } catch (_) {}
    }

    // Persistent media
    if (typeof hardPausePersistentMedia === "function") {
      hardPausePersistentMedia();
    }
    if (persistentMediaEl) {
      try {
        persistentMediaEl.onended = null;
        persistentMediaEl.ontimeupdate = null;
        persistentMediaEl.pause();
        persistentMediaEl.removeAttribute("src");
        persistentMediaEl.load();
        persistentMediaEl.dataset.keepAlive = "0";
      } catch (_) {}
    }
    mediaEl = null;
    useMediaEl = false;

    // Close AudioContext so iOS can drop the process
    if (audioCtx) {
      try {
        audioCtx.suspend();
      } catch (_) {}
      try {
        audioCtx.close();
      } catch (_) {}
      audioCtx = null;
      audioWarmed = false;
    }

    document.body.classList.remove("is-playing", "is-transitioning");
  } catch (_) {}
}

/** Unlock HTMLAudio on first user gesture (call from play paths that had a click). */
async function unlockMediaElement() {
  const el = getPersistentMedia();
  if (el.dataset.unlocked === "1") {
    // re-assert play if iOS paused it
    if (el.paused && el.dataset.keepAlive === "1") {
      try {
        el.volume = 0;
        await el.play();
      } catch (_) {}
    }
    return;
  }
  try {
    // Prefer real silence file so decode/play succeeds on iOS
    const silenceUrl = new URL("Assets/Audio/silence.m4a", location.href).href;
    if (!el.src || el.dataset.keepAlive !== "1") {
      el.src = silenceUrl;
      el.loop = true;
      el.dataset.keepAlive = "1";
    }
    el.volume = 0;
    await el.play();
    el.dataset.unlocked = "1";
    ensurePlaybackAudioSession();
  } catch (err) {
    console.warn("[Noma] media unlock failed", err);
  }
}

function hardPausePersistentMedia() {
  if (!persistentMediaEl) return;
  try {
    persistentMediaEl.onended = null;
    persistentMediaEl.ontimeupdate = null;
    persistentMediaEl.pause();
  } catch (_) {}
}

function stopMediaEl() {
  if (mediaRaf) {
    cancelAnimationFrame(mediaRaf);
    mediaRaf = null;
  }
  hardPausePersistentMedia();
  if (mediaEl && mediaEl !== persistentMediaEl) {
    try {
      mediaEl.onended = null;
      mediaEl.ontimeupdate = null;
      mediaEl.pause();
    } catch (_) {}
  }
  mediaEl = null;
  useMediaEl = false;
}

async function decodeWebAudio(url) {
  const hit = decodeCacheGet(url);
  if (hit?.audioBuffer) return hit.audioBuffer;

  const ctx = await resumeAudio();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(buf.slice(0));
  decodeCacheSet(url, {
    audioBuffer,
    loopStartSample: 0,
    sampleRate: audioBuffer.sampleRate,
  });
  return audioBuffer;
}

function resetPlayerToIdle() {
  stopSource();
  stopSilentShield();
  playGen++;
  clearSoftEndTimers();
  if (typeof cancelTransition === "function") cancelTransition(false);
  transitioning = false;
  lastLoopCycle = -1;
  decodedBuffer = null;
  pauseOffset = 0;
  loopStartSample = 0;
  forceFullLoop = false;
   unshuffledQueue = null;
  state.playing = false;
  state.queueIndex = -1;
  state.currentTime = 0;
  state.duration = 0;
  state.queue = [];
  state.queueIndex = -1;
  fsQueuePreferOpen = false;
  setFsQueueOpen(false);
  unshuffledQueue = null;
  clearPlayingPlaylist();

  document.body.classList.remove("is-playing", "is-transitioning");

  $("#now-cover").src = PLACEHOLDER;
  setMarqueeText($("#now-title"), "Nichts läuft");
  $("#now-game").textContent = "Keinen Song ausgewählt";

  $("#fs-cover").src = PLACEHOLDER;
  const _fsT = $("#fs-title");
  if (_fsT) _fsT.textContent = "Nichts läuft";
  $("#fs-game").textContent = "Keinen Song ausgewählt";

  lastBgUrl = ""; // force clear old album
  setAmbientBackground(PLACEHOLDER, { force: true });

  const fill = $("#progress-fill");
  if (fill) fill.style.width = "0%";
  const tCur = $("#time-current");
  if (tCur) tCur.textContent = "0:00";
  const tTot = $("#time-total");
  if (tTot) tTot.textContent = "0:00";

  markPlayingTrack(null);
  updatePlayerUI();
  syncKawarpPlayback();
  renderQueue();
  clearMediaSessionHard();
}

function trackCoverUrl(game, track) {
  return (track && track.cover) || (game && game.cover) || PLACEHOLDER;
}
/** Short line (queue compact, cards). Track album/short → game short/title */
function trackAlbumLabel(game, track) {
  return (
    (track && (track.short || track.albumShort || track.album || track.albumTitle)) ||
    (game && (game.short || game.title)) ||
    ""
  );
}
/** Full / FS line (bottom player, FS stage, FS queue). Track fs/album → game fullscreenName/title */
function trackAlbumLabelFs(game, track) {
  return (
    (track && (track.fullscreenName || track.album || track.albumTitle)) ||
    (game && (game.fullscreenName || game.title || game.short)) ||
    ""
  );
}

/** Best playable URL for this track on this device */
function getTrackUrl(track) {
  if (!track) return "";
  const iosFile = track.fileIos || track.fileiIos || track.fileIOS || "";
  // m4a only on real iOS / pure Safari — never force it on desktop Chrome/Edge
  if (iosFile) {
    if (typeof isIOS === "function" && isIOS()) return iosFile;
    const isSafari =
      /^((?!chrome|android).)*safari/i.test(navigator.userAgent) ||
      (/apple/i.test(navigator.vendor || "") &&
        !/crios|fxios|edg/i.test(navigator.userAgent));
    if (isSafari) return iosFile;
  }
  return track.file || track.url || track.src || "";
}

function isWebAudioFile(url) {
  return /\.(opus|m4a|mp3|wav|ogg)($|\?)/i.test(url || "");
}

function ensureAudioContext() {
  ensurePlaybackAudioSession();
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioCtx;
}

// at start of playCurrent / togglePlay when starting sound:
let audioWarmed = false;

async function resumeAudio() {
  ensurePlaybackAudioSession();
  const ctx = ensureAudioContext();
  if (ctx.state === "suspended") await ctx.resume();

  // One silent buffer tick — stabilizes iOS output on first session
  if (!audioWarmed && isIOS()) {
    audioWarmed = true;
    try {
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      g.gain.value = 0;
      src.buffer = buf;
      src.connect(g);
      g.connect(ctx.destination);
      src.start(0);
    } catch (_) {}
  }
  return ctx;
}

const durationCache = new Map(); // url → seconds

// Decode cache (BFSTM / web audio). Cap is TRACK COUNT, not bytes.
// Each entry ≈ 50–100 MB of PCM; keep this low on 3 GB iPads.
// Cap is TRACK COUNT, not bytes.
// Each entry ≈ 50–100 MB of PCM; keep this low on phones (iOS + Android).
const DECODE_CACHE_MAX =
  isIOS() || /Android/i.test(navigator.userAgent || "") ? 3 : 7;
const DECODE_CACHE_MAX_BYTES =
  isIOS() || /Android/i.test(navigator.userAgent || "")
    ? 120 * 1024 * 1024
    : 600 * 1024 * 1024;
function decodeEntryBytes(e) {
  const b = e && e.audioBuffer;
  return b ? b.length * b.numberOfChannels * 4 : 0;
}
const decodeCache = new Map(); // url → { audioBuffer, loopStartSample, sampleRate, loopFlag? }

function decodeCacheGet(url) {
  if (!decodeCache.has(url)) return null;
  const entry = decodeCache.get(url);
  // LRU: re-insert
  decodeCache.delete(url);
  decodeCache.set(url, entry);
  return entry;
}

function decodeCacheSet(url, entry) {
  if (decodeCache.has(url)) decodeCache.delete(url);
  decodeCache.set(url, entry);
  const totalBytes = () =>
    [...decodeCache.values()].reduce((s, e) => s + decodeEntryBytes(e), 0);
  while (
    decodeCache.size > 1 &&
    (decodeCache.size > DECODE_CACHE_MAX || totalBytes() > DECODE_CACHE_MAX_BYTES)
  ) {
    const oldest = decodeCache.keys().next().value;
    decodeCache.delete(oldest);
  }
}

/** Drop every cached buffer (call on memory pressure / long sessions). */
function clearDecodeCache() {
  decodeCache.clear();
}

async function getTrackDuration(url, track) {
  // JSON / local duration always wins and overwrites cache
  const fromJson = track != null ? Number(track.duration) : NaN;
  if (Number.isFinite(fromJson) && fromJson > 0) {
    if (url) durationCache.set(url, fromJson);
    return fromJson;
  }
  if (url && durationCache.has(url)) return durationCache.get(url);

  if (isWebAudioFile(url)) {
    try {
      const audioBuffer = await decodeWebAudio(url);
      durationCache.set(url, audioBuffer.duration);
      return audioBuffer.duration;
    } catch (err) {
      console.warn("[Noma] duration failed:", url, err);
      return null;
    }
  }

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const buf = await res.arrayBuffer();
    const bfstm = new Bfstm(buf);
    const sec = bfstm.metadata.totalSamples / bfstm.metadata.sampleRate;
    durationCache.set(url, sec);
    return sec;
  } catch (err) {
    console.warn("[Noma] duration failed:", url, err);
    return null;
  }
}

function rescheduleSoftEndAfterResume() {
  if (!audioCtx || !decodedBuffer || softEndFadeAt <= 0) return;
  if (!state.playing || transitioning) return;

  const now = audioCtx.currentTime;
  const fadeSec = Math.max(0, softEndFadeSec);
  const fadeAt = softEndFadeAt;
  const fadeEnd = fadeAt + fadeSec;

  // Already past the end on the audio clock → finish now
  if (now >= fadeEnd) {
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    finishTransition();
    return;
  }

  // Mid-fade on the audio clock → snap into transitioning, arm finish only
  if (now >= fadeAt) {
    transitioning = true;
    transitionStartedAt = fadeAt;
    document.body.classList.add("is-transitioning");
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    if (currentGain) {
      const left = Math.max(0.05, fadeEnd - now);
      currentGain.gain.cancelScheduledValues(now);
      currentGain.gain.setValueAtTime(currentGain.gain.value, now);
      currentGain.gain.linearRampToValueAtTime(0, now + left);
    }
    clearSoftEndTimeoutsOnly();
    softEndTimer = setTimeout(() => {
      softEndTimer = null;
      if (!state.playing) return;
      // Re-check audio clock in case context stalled again
      if (audioCtx && audioCtx.currentTime < softEndFadeAt + softEndFadeSec - 0.05) {
        rescheduleSoftEndAfterResume();
        return;
      }
      finishTransition();
    }, (fadeEnd - now) * 1000 + 40);
    updateProgressUI();
    return;
  }

  // Still before fade — re-arm both timers from audio clock
  const timeToFadeStart = fadeAt - now;
  clearSoftEndTimeoutsOnly();

  if (currentGain) {
    currentGain.gain.cancelScheduledValues(now);
    currentGain.gain.setValueAtTime(effectiveVolume(), now);
    if (fadeSec <= 0) {
      currentGain.gain.setValueAtTime(0, fadeAt);
    } else {
      currentGain.gain.setValueAtTime(effectiveVolume(), fadeAt);
      currentGain.gain.linearRampToValueAtTime(0, fadeEnd);
    }
  }

  softEndStartTimer = setTimeout(() => {
    softEndStartTimer = null;
    if (!state.playing || !currentGain) return;
    // Context lagged behind wall clock → reschedule instead of faking a fade
    if (audioCtx && audioCtx.currentTime < softEndFadeAt - 0.05) {
      rescheduleSoftEndAfterResume();
      return;
    }
    transitioning = true;
    transitionStartedAt = softEndFadeAt;
    document.body.classList.add("is-transitioning");
    lastLoopCycle = Math.max(0, lastLoopCycle);
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    updateProgressUI();
  }, timeToFadeStart * 1000);

  softEndTimer = setTimeout(() => {
    softEndTimer = null;
    if (!state.playing) return;
    if (audioCtx && audioCtx.currentTime < softEndFadeAt + softEndFadeSec - 0.05) {
      rescheduleSoftEndAfterResume();
      return;
    }
    finishTransition();
  }, (timeToFadeStart + fadeSec) * 1000 + 40);
}

/** Clear only the wall-clock timers — keep softEndFadeAt / softEndFadeSec. */
function clearSoftEndTimeoutsOnly() {
  if (softEndTimer) {
    clearTimeout(softEndTimer);
    softEndTimer = null;
  }
  if (softEndStartTimer) {
    clearTimeout(softEndStartTimer);
    softEndStartTimer = null;
  }
}

function clearSoftEndTimers() {
  if (softEndTimer) {
    clearTimeout(softEndTimer);
    softEndTimer = null;
  }
  if (softEndStartTimer) {
    clearTimeout(softEndStartTimer);
    softEndStartTimer = null;
  }
  softEndFadeAt = 0;
  softEndFadeSec = 0;
}

function syncSoftEndFromClock() {
  if (!audioCtx || !decodedBuffer || softEndFadeAt <= 0) return;

  const now = audioCtx.currentTime;
  const fadeEnd = softEndFadeAt + Math.max(0, softEndFadeSec);
  const gainVal =
    currentGain && Number.isFinite(currentGain.gain.value)
      ? currentGain.gain.value
      : 1;

  // Already fully faded (audio clock or gain) → advance now, no bar
  if (state.playing && (now >= fadeEnd || gainVal < 0.03)) {
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    finishTransition();
    return;
  }

  if (now >= softEndFadeAt && now < fadeEnd) {
    transitioning = true;
    transitionStartedAt = softEndFadeAt;
    document.body.classList.add("is-transitioning");
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    if (state.playing) updateProgressUI();
  }
}

function stopSource(opts = {}) {
  // keepMediaAlive: leave silent HTMLAudio running (needed for iOS auto-advance)
  bufferCtxSuspended = false;
  softEndRemainMs = 0;
  softEndStartRemainMs = 0;
  // If we had suspended for pause, wake context so the next play works
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  const keepMediaAlive = !!opts.keepMediaAlive;

  if (animFrame) {
    cancelAnimationFrame(animFrame);
    animFrame = null;
  }
  clearSoftEndTimers();
  if (currentSource) {
    try {
      currentSource.onended = null;
      currentSource.stop();
    } catch (_) {}
    currentSource.disconnect();
    currentSource = null;
  }
  if (currentGain) {
    try { currentGain.disconnect(); } catch (_) {}
    currentGain = null;
  }

  // dual stream always stops
  streamHandoffArmed = false;
  for (const el of [mediaA, mediaB]) {
    if (!el) continue;
    try {
      el.onended = null;
      el.ontimeupdate = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch (_) {}
  }
  mediaA = mediaB = null;
  mediaActive = "A";

  if (mediaRaf) {
    cancelAnimationFrame(mediaRaf);
    mediaRaf = null;
  }

  if (!keepMediaAlive) {
    hardPausePersistentMedia();
    mediaEl = null;
    useMediaEl = false;
    stopAndroidMediaBridge();
  } else {
    // keep persistent silence running; clear "current track" pointer only
    if (mediaEl && mediaEl !== persistentMediaEl) {
      try {
        mediaEl.pause();
      } catch (_) {}
    }
    // if we were playing a real track on persistent, pause it but restart silence
    if (persistentMediaEl && persistentMediaEl.dataset.keepAlive !== "1") {
      try {
        persistentMediaEl.onended = null;
        persistentMediaEl.pause();
      } catch (_) {}
      // re-arm silence in background (no user gesture needed if already unlocked)
      if (persistentMediaEl.dataset.unlocked === "1") {
        const silenceUrl = new URL("Assets/Audio/silence.m4a", location.href).href;
        persistentMediaEl.src = silenceUrl;
        persistentMediaEl.loop = true;
        persistentMediaEl.volume = 0;
        persistentMediaEl.dataset.keepAlive = "1";
        persistentMediaEl.play().catch(() => {});
      }
    }
    mediaEl = null;
    useMediaEl = false;
  }
}

/** Bottom player: short on mobile only. Fullscreen: fullscreenName → title → short. */
function gameNameForPlayer(game) {
  if (!game) return "";
  const mobile =
    window.matchMedia("(max-width: 720px), (hover: none) and (pointer: coarse)").matches;
  if (mobile) return game.short || game.title || "";
  return game.title || game.short || "";
}

function gameNameForFullscreen(game) {
  if (!game) return "";
  return game.fullscreenName || game.title || game.short || "";
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Album total only — e.g. "1h 12min", "45min", "2h". No seconds. */
function formatAlbumDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}min`;
  if (h > 0) return `${h}h`;
  if (m > 0) return `${m}min`;
  return "0min";
}

/* ── Listening stats ───────────────────────────────────────── */
const LISTEN_STATS_KEY = "noma-listen-stats-v1";

function loadListenStats() {
  try {
    const raw = JSON.parse(localStorage.getItem(LISTEN_STATS_KEY) || "{}") || {};
    return {
      totalSec: Number(raw.totalSec) || 0,
      weeks: raw.weeks && typeof raw.weeks === "object" ? raw.weeks : {},
      tracks: raw.tracks && typeof raw.tracks === "object" ? raw.tracks : {},
      games: raw.games && typeof raw.games === "object" ? raw.games : {},
      playlists: raw.playlists && typeof raw.playlists === "object" ? raw.playlists : {},
      cleared: raw.cleared && typeof raw.cleared === "object" ? raw.cleared : {},
      removed: raw.removed && typeof raw.removed === "object" ? raw.removed : {},
    };
  } catch {
    return { totalSec: 0, weeks: {}, tracks: {}, games: {}, playlists: {}, cleared: {}, removed: {} };
  }
}

/** Total / week minus everything you deleted */
function visibleListenTotal(stats) {
  const gone = Object.values(stats.removed || {}).reduce((s, r) => s + (Number(r.sec) || 0), 0);
  return Math.max(0, (Number(stats.totalSec) || 0) - gone);
}
function visibleListenWeek(stats, wk) {
  const gone = Object.values(stats.removed || {})
    .filter((r) => r.week === wk)
    .reduce((s, r) => s + (Number(r.weekSec) || 0), 0);
  return Math.max(0, (Number(stats.weeks?.[wk]) || 0) - gone);
}

function saveListenStats(stats) {
  try {
    localStorage.setItem(LISTEN_STATS_KEY, JSON.stringify(stats));
  } catch {}
  if (typeof scheduleCloudSync === "function") scheduleCloudSync();
}

/** Like album duration, but supports days for long totals: "2d 3h 12min" */
function formatListenDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0min";
  const total = Math.floor(sec);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0 || parts.length === 0) parts.push(`${m}min`);
  return parts.join(" ");
}

function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const listenClock = {
  lastTs: 0,
  trackKey: null,
  gameId: null,
  playlistId: null,
  playCounted: false,
};

function listenTrackKey(gameId, trackId) {
  return `${gameId}::${trackId}`;
}

function beginListenSession() {
  const item = state.queue[state.queueIndex];
  if (!item?.track) {
    listenClock.lastTs = 0;
    listenClock.trackKey = null;
    return;
  }
  listenClock.lastTs = Date.now();
  listenClock.trackKey = listenTrackKey(item.gameId, item.track.id);
  listenClock.gameId = item.gameId;
  listenClock.playlistId = state.playingPlaylistId || null;
  listenClock.playCounted = false;
  startListenHeartbeat();
}

function flushListenTime(opts = {}) {
  // opts.force — run even if UI/RAF was dead (wake from background)
  if (!listenClock.lastTs || !listenClock.trackKey) return;
  if (!state.playing && !opts.force) return;

  const now = Date.now();
  let delta = (now - listenClock.lastTs) / 1000;
  listenClock.lastTs = now;

  if (!Number.isFinite(delta) || delta <= 0) return;

  // Cap one flush: real bg listen is fine; overnight lock with dead media is not.
  // ~20 min max per chunk — heartbeat is 10s so normal play is unaffected.
  const MAX_CHUNK = 20 * 60;
  if (delta > MAX_CHUNK) delta = MAX_CHUNK;

  // If the page was hidden for this whole slice and media isn't actually advancing,
  // don't credit wall-clock time (sleep-timer / failed next-track / frozen element).
  if (typeof document !== "undefined" && document.visibilityState !== "visible") {
    let mediaAlive = false;
    try {
      if (useMediaEl && mediaEl && !mediaEl.paused && !mediaEl.ended) mediaAlive = true;
      if (!useMediaEl && state.playing && decodedBuffer) mediaAlive = true;
    } catch (_) {}
    if (!mediaAlive) return;
  }

  const stats = loadListenStats();
  stats.totalSec = (stats.totalSec || 0) + delta;

  const wk = isoWeekKey();
  stats.weeks[wk] = (stats.weeks[wk] || 0) + delta;

  const tk = listenClock.trackKey;
  if (!stats.tracks[tk]) {
    stats.tracks[tk] = { sec: 0, plays: 0, gameId: listenClock.gameId, gen: stats.cleared[`tracks|${tk}`] || 0 };
  }
  stats.tracks[tk].sec += delta;
  stats.tracks[tk].gameId = listenClock.gameId;

  const gid = listenClock.gameId;
  if (gid) {
    if (!stats.games[gid]) stats.games[gid] = { sec: 0, plays: 0, gen: stats.cleared[`games|${gid}`] || 0 };
    stats.games[gid].sec += delta;
  }

  const pid = listenClock.playlistId;
  if (pid) {
    if (!stats.playlists[pid]) stats.playlists[pid] = { sec: 0, plays: 0, gen: stats.cleared[`playlists|${pid}`] || 0 };
    stats.playlists[pid].sec += delta;
  }

  if (!listenClock.playCounted && (stats.tracks[tk].sec || 0) >= 5) {
    listenClock.playCounted = true;
    stats.tracks[tk].plays = (stats.tracks[tk].plays || 0) + 1;
    if (gid) stats.games[gid].plays = (stats.games[gid].plays || 0) + 1;
    if (pid) stats.playlists[pid].plays = (stats.playlists[pid].plays || 0) + 1;
  }

  saveListenStats(stats);
}

/** Heartbeat while playing — survives heavy RAF throttling better than UI alone */
let listenHeartbeat = null;
function startListenHeartbeat() {
  stopListenHeartbeat();
  listenHeartbeat = setInterval(() => {
    if (state.playing && listenClock.trackKey) {
      flushListenTime({ force: true });
    }
  }, 10000);
}
function stopListenHeartbeat() {
  if (listenHeartbeat) {
    clearInterval(listenHeartbeat);
    listenHeartbeat = null;
  }
}

function endListenSession() {
  flushListenTime({ force: true });
  listenClock.lastTs = 0;
  stopListenHeartbeat();
}

function clearListenEntry(bucket, key) {
  const stats = loadListenStats();
  const row = stats[bucket]?.[key];
  if (!row) return false;
  const sec = Number(row.sec) || 0;
  const wk = isoWeekKey();
  const id = `${bucket}|${key}`;
  stats.removed[`${id}|${row.gen || 0}`] = {
    sec: Math.min(sec, visibleListenTotal(stats)),
    week: wk,
    weekSec: Math.min(sec, visibleListenWeek(stats, wk)),
  };
  stats.cleared[id] = Math.max(Date.now(), (stats.cleared[id] || 0) + 1);
  delete stats[bucket][key];
  saveListenStats(stats);
  // Force immediate cloud push so delete sticks across devices
  if (typeof flushCloudSyncNow === "function") void flushCloudSyncNow();
  return true;
}

function clearListenTrack(trackKey) {
  return clearListenEntry("tracks", trackKey);
}
function clearListenGame(gameId) {
  return clearListenEntry("games", gameId);
}
function clearListenPlaylist(plId) {
  return clearListenEntry("playlists", plId);
}

function openListenTracksMenu(mode = "tracks") {
  const overlay = $("#listen-tracks-overlay");
  const list = $("#listen-tracks-list");
  const search = $("#listen-tracks-search");
  const titleEl = $("#listen-tracks-title");
  if (!overlay || !list) return;

  if (titleEl) {
    titleEl.textContent =
      mode === "games"
        ? "Hörzeit nach Alben"
        : mode === "playlists"
          ? "Hörzeit nach Playlists"
          : "Hörzeit nach Songs";
  }
  if (search) {
    search.placeholder =
      mode === "games"
        ? "Album suchen…"
        : mode === "playlists"
          ? "Playlist suchen…"
          : "Song suchen…";
  }

  const render = () => {
    const q = (search?.value || "").trim().toLowerCase();
    const ls = loadListenStats();

    let rows = [];
    if (mode === "games") {
      rows = Object.entries(ls.games || {})
        .map(([key, v]) => ({ key, sec: Number(v.sec) || 0 }))
        .filter((r) => r.sec >= 60)
        .sort((a, b) => b.sec - a.sec)
        .filter((r) => {
          if (!q) return true;
          const game = LIBRARY.find((g) => g.id === r.key);
          const hay = `${game?.title || ""} ${game?.short || ""}`.toLowerCase();
          return hay.includes(q);
        });
    } else if (mode === "playlists") {
      rows = Object.entries(ls.playlists || {})
        .map(([key, v]) => ({ key, sec: Number(v.sec) || 0 }))
        .filter((r) => r.sec >= 60)
        .sort((a, b) => b.sec - a.sec)
        .filter((r) => {
          if (!q) return true;
          const pl = getPlaylist(r.key);
          return (pl?.name || r.key).toLowerCase().includes(q);
        });
    } else {
      rows = Object.entries(ls.tracks || {})
        .map(([key, v]) => ({ key, sec: Number(v.sec) || 0, gameId: v.gameId }))
        .filter((r) => r.sec >= 60)
        .sort((a, b) => b.sec - a.sec)
        .filter((r) => {
          if (!q) return true;
          const [gid, tid] = r.key.split("::");
          const game = LIBRARY.find((g) => g.id === gid);
          const track = game?.tracks?.find((t) => t.id === tid);
          const hay = `${track?.title || ""} ${game?.title || ""} ${game?.short || ""}`.toLowerCase();
          return hay.includes(q);
        });
    }

    if (!rows.length) {
      list.innerHTML = `<li class="muted" style="padding:16px;text-align:center">Keine Einträge</li>`;
      return;
    }

    list.innerHTML = rows
      .map((r) => {
        if (mode === "games") {
          const game = LIBRARY.find((g) => g.id === r.key);
          const title = game?.title || game?.short || r.key;
          const sub = formatListenDuration(r.sec);
          const cover = game?.cover || PLACEHOLDER;
          return `<li>
            <div class="listen-track-row" data-mode="games" data-key="${escapeHtml(r.key)}">
              <img src="${escapeHtml(cover)}" alt="" draggable="false">
              <div class="listen-track-meta">
                <div class="t">${escapeHtml(title)}</div>
                <div class="s">${escapeHtml(sub)}</div>
              </div>
              <button type="button" class="listen-track-clear" data-clear-game="${escapeHtml(r.key)}" title="Hörzeit löschen" aria-label="Hörzeit löschen">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                  <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>
                </svg>
              </button>
            </div>
          </li>`;
        }
        if (mode === "playlists") {
          const pl = getPlaylist(r.key);
          const title = pl?.name || r.key;
          const sub = formatListenDuration(r.sec);
          const coverSrc = pl ? playlistCoverSrc(pl) : PLACEHOLDER;
          const coverUrl = Array.isArray(coverSrc) ? coverSrc[0] || PLACEHOLDER : coverSrc || PLACEHOLDER;
          const mosaicHtml =
            Array.isArray(coverSrc) && coverSrc.length > 1
              ? `<div class="pl-cover-mosaic listen-pl-mosaic">${coverSrc
                  .slice(0, 4)
                  .map(
                    (u) =>
                      `<img src="${escapeHtml(u || PLACEHOLDER)}" alt="" draggable="false">`
                  )
                  .join("")}</div>`
              : `<img src="${escapeHtml(coverUrl)}" alt="" draggable="false">`;
          return `<li>
            <div class="listen-track-row" data-mode="playlists" data-key="${escapeHtml(r.key)}">
              ${mosaicHtml}
              <div class="listen-track-meta">
                <div class="t">${escapeHtml(title)}</div>
                <div class="s">${escapeHtml(sub)}</div>
              </div>
              <button type="button" class="listen-track-clear" data-clear-pl="${escapeHtml(r.key)}" title="Hörzeit löschen" aria-label="Hörzeit löschen">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                  <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>
                </svg>
              </button>
            </div>
          </li>`;
        }
        // tracks
        const [gid, tid] = r.key.split("::");
        const game = LIBRARY.find((g) => g.id === gid);
        const track = game?.tracks?.find((t) => t.id === tid);
        const title = track?.title || tid || "Unbekannt";
        const sub = [game?.short || game?.title || "", formatListenDuration(r.sec)]
          .filter(Boolean)
          .join(" · ");
        const cover = trackCoverUrl(game, track) || PLACEHOLDER;
        return `<li>
          <div class="listen-track-row" data-mode="tracks" data-key="${escapeHtml(r.key)}">
            <img src="${escapeHtml(cover)}" alt="" draggable="false">
            <div class="listen-track-meta">
              <div class="t">${escapeHtml(title)}</div>
              <div class="s">${escapeHtml(sub)}</div>
            </div>
            <button type="button" class="listen-track-clear" data-clear-key="${escapeHtml(r.key)}" title="Hörzeit löschen" aria-label="Hörzeit löschen">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>
              </svg>
            </button>
          </div>
        </li>`;
      })
      .join("");

    list.querySelectorAll("[data-clear-key]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const key = btn.getAttribute("data-clear-key");
        if (!key) return;
        clearListenTrack(key);
        render();
        if (typeof syncProfileForm === "function") syncProfileForm();
        showToast?.("Hörzeit entfernt");
      });
    });
    list.querySelectorAll("[data-clear-game]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.getAttribute("data-clear-game");
        if (!id) return;
        clearListenGame(id);
        render();
        if (typeof syncProfileForm === "function") syncProfileForm();
        showToast?.("Hörzeit entfernt");
      });
    });
    list.querySelectorAll("[data-clear-pl]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.getAttribute("data-clear-pl");
        if (!id) return;
        clearListenPlaylist(id);
        render();
        if (typeof syncProfileForm === "function") syncProfileForm();
        showToast?.("Hörzeit entfernt");
      });
    });

    // Context menu on rows
    list.querySelectorAll(".listen-track-row").forEach((row) => {
      const m = row.getAttribute("data-mode") || mode;
      const key = row.getAttribute("data-key");
      if (!key) return;

      const openCtx = (x, y) => {
        if (m === "tracks") {
          const [gid, tid] = key.split("::");
          const game = LIBRARY.find((g) => g.id === gid);
          const track = game?.tracks?.find((t) => t.id === tid);
          if (game && track) showContextMenu(x, y, { game, track, fromQueue: false });
        } else if (m === "games") {
          const game = LIBRARY.find((g) => g.id === key);
          if (game) showContextMenu(x, y, { album: true, game });
        } else if (m === "playlists") {
          const pl = getPlaylist(key);
          if (pl) showContextMenu(x, y, { playlist: pl });
        }
      };

      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openCtx(e.clientX, e.clientY);
      });

      let lpTimer = null;
      let lpMoved = false;
      row.addEventListener(
        "pointerdown",
        (e) => {
          if (e.pointerType === "mouse") return;
          if (e.target.closest("button")) return;
          lpMoved = false;
          const x = e.clientX;
          const y = e.clientY;
          lpTimer = setTimeout(() => {
            lpTimer = null;
            if (lpMoved) return;
            openCtx(x, y);
          }, 480);
        },
        { passive: true }
      );
      row.addEventListener(
        "pointermove",
        (e) => {
          if (!lpTimer) return;
          if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
            lpMoved = true;
            clearTimeout(lpTimer);
            lpTimer = null;
          }
        },
        { passive: true }
      );
      const cancelLp = () => {
        clearTimeout(lpTimer);
        lpTimer = null;
      };
      row.addEventListener("pointerup", cancelLp);
      row.addEventListener("pointercancel", cancelLp);
    });
  };

  search && (search.value = "");
  search?.oninput && (search.oninput = null);
  if (search) search.oninput = () => render();
  render();

  clearTimeout(_listenTracksCloseTimer);
  overlay.classList.remove("hidden", "is-closing");
  overlay.setAttribute("aria-hidden", "false");
}

function openListenGamesMenu() {
  openListenTracksMenu("games");
}
function openListenPlaylistsMenu() {
  openListenTracksMenu("playlists");
}

let _listenTracksCloseTimer = null;

function closeListenTracksMenu() {
  const overlay = $("#listen-tracks-overlay");
  if (!overlay || overlay.classList.contains("hidden") || overlay.classList.contains("is-closing")) {
    return;
  }
  overlay.classList.add("is-closing");
  clearTimeout(_listenTracksCloseTimer);
  _listenTracksCloseTimer = setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("is-closing");
    overlay.setAttribute("aria-hidden", "true");
  }, 200);
}

function getLoopStartSec() {
  if (forceFullLoop) return 0;
  return loopStartSample > 0 ? loopStartSample / sampleRate : 0;
}

/** Actual playback position in seconds (handles intro + seamless loop). */
function getPlaybackPosition() {
  if (useMediaEl && mediaEl) {
    return mediaEl.currentTime || 0;
  }

  if (!decodedBuffer) return 0;

  const duration = decodedBuffer.duration;
  const loopStart = getLoopStartSec();
  const looping = !!(currentSource && currentSource.loop);

  let elapsed;
  if (state.playing && audioCtx) {
    elapsed = pauseOffset + (audioCtx.currentTime - startTime);
  } else {
    elapsed = pauseOffset;
  }

  if (!looping) {
    return Math.min(Math.max(0, elapsed), duration);
  }

  if (elapsed < duration) {
    return Math.min(Math.max(0, elapsed), duration);
  }
  const loopLen = Math.max(0.001, duration - loopStart);
  const afterEnd = elapsed - duration;
  return loopStart + (afterEnd % loopLen);
}

/** True when the media element can seek to `pos` (byte-range / index available). */
function mediaCanSeekTo(el, pos) {
  if (!el) return false;
  try {
    const s = el.seekable;
    if (!s || s.length === 0) return false;
    for (let i = 0; i < s.length; i++) {
      if (pos >= s.start(i) - 0.05 && pos <= s.end(i) + 0.05) return true;
    }
  } catch (_) {}
  return false;
}

/**
 * Last-resort seek for non-seekable opus/m4a: decode to AudioBuffer and play from offset.
 * Only used when HTMLMediaElement seek fails.
 */
async function seekViaBufferFallback(item, pos) {
  const track = item?.track;
  if (!track) return false;
  const url =
    typeof getTrackUrl === "function" ? getTrackUrl(track) : track.file || "";
  if (!url || typeof decodeWebAudio !== "function") return false;
  if (mediaSeekFallbackBusy) return false;
  mediaSeekFallbackBusy = true;

  // Freeze UI at target so RAF can't paint the failed media time
  if (typeof mediaSeekGuardUntil !== "undefined") {
    mediaSeekGuardUntil = performance.now() + 8000;
  }
  pauseOffset = pos;
  state.currentTime = pos;
  if (typeof paintMediaProgress === "function") {
    const durHint =
      Number(track.duration) ||
      state.duration ||
      0;
    paintMediaProgress(pos, durHint);
  }

  // Kill the non-seekable element so it doesn't audibly snap back to 0
  try {
    if (mediaEl) {
      try {
        mediaEl.pause();
      } catch (_) {}
    }
    if (typeof stopStreamPair === "function") stopStreamPair();
    if (typeof hardPausePersistentMedia === "function") {
      hardPausePersistentMedia();
    }
  } catch (_) {}

  try {
    const audioBuffer = await decodeWebAudio(url);
    // User may have skipped away while decoding
    const stillSame =
      state.queue[state.queueIndex]?.track === track ||
      state.queue[state.queueIndex]?.track?.id === track.id;
    if (!stillSame) {
      mediaSeekFallbackBusy = false;
      return false;
    }

    mediaSeekFailedUrls.add(url);

    decodedBuffer = audioBuffer;
    sampleRate = audioBuffer.sampleRate;
    forceFullLoop = !!track.LoopFromStoE;
    if (forceFullLoop) {
      loopStartSample = 0;
    } else if (Number.isFinite(track.loopStart) && track.loopStart > 0) {
      loopStartSample = Math.floor(track.loopStart * sampleRate);
    } else {
      loopStartSample = 0;
    }

    try {
      if (typeof stopMediaEl === "function") stopMediaEl();
    } catch (_) {}
    useMediaEl = false;
    mediaEl = null;

    state.duration =
      Number.isFinite(track.duration) && track.duration > 0
        ? track.duration
        : audioBuffer.duration;

    const safe = Math.max(
      0,
      Math.min(pos, Math.max(0, state.duration - 0.05))
    );
    pauseOffset = safe;
    state.currentTime = safe;

    if (state.playing) {
      playBuffer(decodedBuffer, safe);
    } else {
      const fill = $("#progress-fill");
      if (fill && state.duration > 0) {
        fill.style.width = `${(safe / state.duration) * 100}%`;
      }
      const tCur = $("#time-current");
      if (tCur) tCur.textContent = formatTime(safe);
    }

    if (typeof mediaSeekGuardUntil !== "undefined") {
      mediaSeekGuardUntil = performance.now() + 300;
    }
    return true;
  } catch (err) {
    console.warn("[Noma] buffer seek fallback failed", url, err);
    return false;
  } finally {
    mediaSeekFallbackBusy = false;
  }
}

function seekToSeconds(sec) {
  if (transitioning) {
    if (typeof cancelTransition === "function") cancelTransition(true);
  }
  lastLoopCycle = -1;

  const raw = Number(sec);
  if (!Number.isFinite(raw)) return;

  const item = state.queue[state.queueIndex];

  let curMedia = null;
  if (useMediaEl) {
    curMedia =
      (typeof activeMedia === "function" ? activeMedia() : null) ||
      mediaEl ||
      (typeof getPersistentMedia === "function" ? getPersistentMedia() : null);
  }

  let duration = 0;
  if (curMedia) {
    duration = resolveMediaDuration(curMedia, item?.track);
  } else {
    duration = decodedBuffer?.duration || state.duration || 0;
  }
  if (!(duration > 0)) {
    const fromJson = Number(item?.track?.duration);
    if (Number.isFinite(fromJson) && fromJson > 0) duration = fromJson;
    else if (Number.isFinite(state.duration) && state.duration > 0) {
      duration = state.duration;
    }
  }

  const safeEnd = duration > 0 ? Math.max(0, duration - 0.05) : raw;
  const pos = Math.max(0, Math.min(raw, safeEnd));

  if (typeof mediaSeekGuardUntil !== "undefined") {
    mediaSeekGuardUntil = performance.now() + 600;
  }

  // ── HTML media path ──
  if (useMediaEl && curMedia) {
    mediaEl = curMedia;
    useMediaEl = true;

    const trackUrl =
      typeof getTrackUrl === "function"
        ? getTrackUrl(item?.track)
        : item?.track?.file || "";

    // Already known non-seekable → buffer path, no media snap-back
    if (trackUrl && mediaSeekFailedUrls.has(trackUrl)) {
      if (typeof paintMediaProgress === "function") {
        paintMediaProgress(pos, duration);
      }
      seekViaBufferFallback(item, pos).then((ok) => {
        if (ok && typeof updateMediaSession === "function") updateMediaSession();
      });
      if (typeof updateMediaSession === "function") updateMediaSession();
      lyricsUserScrollUntil = 0;
      lastLyricsPlaybackT = 0;
      lyricsActiveIndex = -2;
      if (document.body.classList.contains("fs-lyrics-open")) {
        updateFsLyricsHighlight(true);
      }
      return;
    }

    const needsHardSeek = pos > 0.35 && !mediaCanSeekTo(curMedia, pos);

    const applyMediaSeek = () => {
      try {
        curMedia.currentTime = pos;
      } catch (e) {
        console.warn("[Noma] media seek failed", e);
      }
    };

    applyMediaSeek();
    pauseOffset = pos;
    state.currentTime = pos;
    if (duration > 0) state.duration = duration;

    if (typeof paintMediaProgress === "function") {
      paintMediaProgress(pos, duration);
    } else {
      const fill = $("#progress-fill");
      if (fill && duration > 0) fill.style.width = `${(pos / duration) * 100}%`;
      const tCur = $("#time-current");
      if (tCur) tCur.textContent = formatTime(pos);
    }

    // Don't call play() if already playing (restarts at 0 on some engines)
    if (state.playing && curMedia.paused) {
      const p = curMedia.play?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    if (state.playing) {
      if (mediaA && mediaB) bindStreamProgress();
      else if (typeof updateMediaProgress === "function") updateMediaProgress();
    }

    // Verify seek stuck; if not (or not seekable), fall back to AudioBuffer
    const verify = () => {
      const nowT = Number(curMedia.currentTime) || 0;
      const failed = needsHardSeek || (pos > 0.5 && Math.abs(nowT - pos) > 1.25);
      if (!failed) return;
      if (!item?.track) return;
      // fire-and-forget async fallback
      seekViaBufferFallback(item, pos).then((ok) => {
        if (ok && typeof updateMediaSession === "function") updateMediaSession();
      });
    };

    const onSeeked = () => {
      curMedia.removeEventListener("seeked", onSeeked);
      verify();
    };
    curMedia.addEventListener("seeked", onSeeked);
    setTimeout(() => {
      curMedia.removeEventListener("seeked", onSeeked);
      verify();
    }, 350);
  } else if (decodedBuffer) {
    // ── BFSTM / already-buffered path ──
    if (state.playing) {
      playBuffer(decodedBuffer, pos);
    } else {
      pauseOffset = pos;
      state.currentTime = pos;
    }
    const fill = $("#progress-fill");
    if (fill && duration > 0) fill.style.width = `${(pos / duration) * 100}%`;
    const tCur = $("#time-current");
    if (tCur) tCur.textContent = formatTime(pos);
  } else {
    pauseOffset = pos;
    state.currentTime = pos;
    const fill = $("#progress-fill");
    if (fill && duration > 0) fill.style.width = `${(pos / duration) * 100}%`;
    const tCur = $("#time-current");
    if (tCur) tCur.textContent = formatTime(pos);
  }

  if (typeof updateMediaSession === "function") updateMediaSession();

  lyricsUserScrollUntil = 0;
  lastLyricsPlaybackT = 0;
  lyricsActiveIndex = -2;
  if (document.body.classList.contains("fs-lyrics-open")) {
    updateFsLyricsHighlight(true);
  }
}

function getMediaPosition() {
  return mediaEl ? mediaEl.currentTime : 0;
}

function updateMediaProgress() {
  if (!mediaEl || scrubbing) {
    if (state.playing && useMediaEl) {
      mediaRaf = requestAnimationFrame(updateMediaProgress);
    }
    return;
  }

  const item = state.queue[state.queueIndex];
  const duration = resolveMediaDuration(mediaEl, item?.track);
  let t = mediaEl.currentTime || 0;

  // Don't auto-wrap to 0 while a user seek is in flight
  if (typeof mediaSeekGuardUntil !== "undefined" && performance.now() < mediaSeekGuardUntil) {
    paintMediaProgress(t, duration);
    if (state.playing) {
      mediaRaf = requestAnimationFrame(updateMediaProgress);
      maybeUpdateMediaSessionPosition();
    }
    return;
  }

    if (
    state.playing &&
    !transitioning &&
    state.loopMode === "one" &&
    duration > 0 &&
    t >= duration - 0.05
  ) {
    mediaEl.currentTime = mediaLoopStart > 0 ? mediaLoopStart : 0;
    t = mediaEl.currentTime;
  }

  // custom loop point (same idea as BFSTM loopStart)
  if (
    state.playing &&
    !transitioning &&
    (mediaForceFullLoop || mediaLoopStart > 0) &&
    (state.loopMode === "one" ||
      state.loopMode === "off" ||
      state.loopMode === "count")
  ) {
    // soft-end / count handled like buffer path via cycle logic if you want;
    // simple seamless loop for "one" and soft loop:
    if (
      state.loopMode === "one" ||
      ((state.loopMode === "off" || state.loopMode === "count") &&
        (mediaForceFullLoop || mediaLoopStart > 0))
    ) {
      if (duration > 0 && t >= duration - 0.05) {
        // wrap
        if (state.loopMode === "off" || state.loopMode === "count") {
          // reuse your lastLoopCycle / loopsRemaining logic if desired
        }
        mediaEl.currentTime = mediaForceFullLoop ? 0 : mediaLoopStart;
        t = mediaEl.currentTime;
      }
    }
  }

  paintMediaProgress(t, duration);

  if (state.playing) {
    mediaRaf = requestAnimationFrame(updateMediaProgress);
    maybeUpdateMediaSessionPosition();
  }
}

async function playMediaUrl(url, track, offsetSec = 0) {
  // Stop dual A/B only — do NOT wipe the persistent element via stopStreamPair’s nulling
  streamHandoffArmed = false;
  for (const el of [mediaA, mediaB]) {
    if (!el) continue;
    try {
      el.onended = null;
      el.ontimeupdate = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch (_) {}
  }
  mediaA = mediaB = null;
  mediaActive = "A";

  if (mediaRaf) {
    cancelAnimationFrame(mediaRaf);
    mediaRaf = null;
  }

  await resumeAudio();

  mediaEl = getPersistentMedia();
  mediaEl.onended = null;
  mediaEl.ontimeupdate = null;
  mediaEl.preload = "auto";
  useMediaEl = true;

  mediaForceFullLoop = !!track.LoopFromStoE;
  mediaLoopStart = mediaForceFullLoop
    ? 0
    : Number.isFinite(track.loopStart) && track.loopStart > 0
      ? track.loopStart
      : 0;

  // Real track — leave keep-alive silence mode
  mediaEl.dataset.keepAlive = "0";
  mediaEl.loop = state.loopMode === "one" && !(mediaLoopStart > 0);

  function toAbs(u) {
    try {
      const base = new URL(u, location.href);
      base.pathname = base.pathname
        .split("/")
        .map((seg) => {
          if (!seg) return seg;
          try {
            return encodeURIComponent(decodeURIComponent(seg));
          } catch {
            return encodeURIComponent(seg);
          }
        })
        .join("/");
      return base.href;
    } catch {
      return u;
    }
  }

  function altFormatUrl(u) {
    // opus ↔ m4a (common iOS / desktop pair)
    if (/\.opus($|\?)/i.test(u)) return u.replace(/\.opus(?=$|\?)/i, ".m4a");
    if (/\.m4a($|\?)/i.test(u)) return u.replace(/\.m4a(?=$|\?)/i, ".opus");
    return null;
  }

  async function loadSrc(srcUrl, { attempts = 3 } = {}) {
    const abs = toAbs(srcUrl);
    let lastErr = null;

    for (let i = 0; i < attempts; i++) {
      const needLoad =
        mediaEl.getAttribute("src") !== abs && mediaEl.src !== abs;
      if (needLoad || i > 0) {
        try {
          mediaEl.pause();
        } catch (_) {}
        try {
          mediaEl.removeAttribute("src");
          mediaEl.load();
        } catch (_) {}
        try {
          mediaEl.volume = 0;
        } catch (_) {}
        mediaEl.src = abs;
        try {
          mediaEl.load();
        } catch (_) {}
      }

      try {
        await new Promise((resolve, reject) => {
          if (mediaEl.readyState >= 1 && mediaEl.getAttribute("src") === abs) {
            resolve();
            return;
          }
          const onMeta = () => {
            cleanup();
            resolve();
          };
          const onErr = () => {
            const code = mediaEl.error?.code;
            const msg = mediaEl.error?.message || "";
            cleanup();
            reject(
              new Error(
                `Media load failed (${code || "?"}): ${msg || abs}`
              )
            );
          };
          const cleanup = () => {
            mediaEl.removeEventListener("loadedmetadata", onMeta);
            mediaEl.removeEventListener("error", onErr);
            clearTimeout(timer);
          };
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Media load timeout: ${abs}`));
          }, 12000);
          mediaEl.addEventListener("loadedmetadata", onMeta);
          mediaEl.addEventListener("error", onErr);
        });
        return; // success
      } catch (err) {
        lastErr = err;
        console.warn(`[Noma] media load attempt ${i + 1}/${attempts} failed`, abs, err);
        // short backoff — helps after lock / radio sleep
        await new Promise((r) => setTimeout(r, 250 + i * 350));
      }
    }
    throw lastErr || new Error(`Media load failed: ${abs}`);
  }

  try {
    await loadSrc(url);
  } catch (err1) {
    const alt = altFormatUrl(url);
    if (!alt) throw err1;
    console.warn("[Noma] media load failed, trying alt format", url, "→", alt);
    await loadSrc(alt, { attempts: 3 });
  }

  state.duration = resolveMediaDuration(mediaEl, track);
  decodedBuffer = null;
  paintMediaProgress(Math.max(0, offsetSec || 0), state.duration);

  const startAt = Math.max(0, Math.min(offsetSec, (state.duration || 1) - 0.05));
  try {
    mediaEl.currentTime = startAt;
  } catch (_) {}
  pauseOffset = startAt;

  mediaEl.onended = () => {
    if (!state.playing || transitioning) return;
    if (state.loopMode === "one") {
      mediaEl.currentTime = mediaLoopStart > 0 ? mediaLoopStart : 0;
      mediaEl.play().catch(() => {});
      return;
    }
    nextTrack(true);
  };

  try {
    setTrackGainForPlay(track, null);
    const target = effectiveVolume();
    // Start at full volume immediately (no muted → ramp on begin)
    try {
      mediaEl.volume = target;
    } catch (_) {}
    await mediaEl.play();
    mediaEl.dataset.unlocked = "1";
  } catch (err) {
    if (err && (err.name === "NotAllowedError" || err.name === "AbortError")) {
      await resumeAudio();
      try {
        const target = effectiveVolume();
        try {
          mediaEl.volume = target;
        } catch (_) {}
        await mediaEl.play();
        mediaEl.dataset.unlocked = "1";
      } catch (err2) {
        console.warn("[Noma] media play blocked:", err2);
        state.playing = false;
        document.body.classList.remove("is-playing");
        updatePlayerUI();
        return;
      }
    } else {
      throw err;
    }
  }

  state.playing = true;
  document.body.classList.add("is-playing");
  updatePlayerUI();
  markPlayingTrack(getCurrentTrackId());
  updateMediaProgress();
    // Warm AudioBuffer in background if this file looks non-seekable
  try {
    const warmUrl = mediaEl?.src || url;
    if (
      warmUrl &&
      !mediaSeekFailedUrls.has(warmUrl) &&
      typeof decodeWebAudio === "function"
    ) {
      const maybeWarm = () => {
        try {
          const s = mediaEl?.seekable;
          if (s && s.length > 0 && s.end(s.length - 1) > 1) return;
          mediaSeekFailedUrls.add(warmUrl);
          decodeWebAudio(warmUrl).catch(() => {});
        } catch (_) {}
      };
      setTimeout(maybeWarm, 400);
    }
  } catch (_) {}
  syncKawarpPlayback();
  bindMediaSession();
  updateMediaSession();
  // Warm iOS audio session the same way BFSTM does (before first leave)
  startSilentShield().catch(() => {});
  // keep AudioContext running for later BFSTM / Media Session resume
}

/** Prefer JSON duration; fall back to element when finite. */
function resolveMediaDuration(el, track) {
  const fromJson = Number(track?.duration);
  if (Number.isFinite(fromJson) && fromJson > 0) return fromJson;
  const d = el && el.duration;
  if (Number.isFinite(d) && d > 0 && d !== Infinity) return d;
  const s = Number(state.duration);
  if (Number.isFinite(s) && s > 0) return s;
  return 0;
}

function paintMediaProgress(t, duration) {
  state.currentTime = t;
  if (duration > 0) state.duration = duration;
  const ratio = duration > 0 ? Math.min(1, t / duration) : 0;
  const fill = $("#progress-fill");
  if (fill) fill.style.width = `${ratio * 100}%`;
  const tCur = $("#time-current");
  if (tCur) tCur.textContent = formatTime(t);
  const tTot = $("#time-total");
  if (tTot) tTot.textContent = duration > 0 ? formatTime(duration) : "–:––";

  // Same path as BFSTM RAF — needed so loop wrap scrolls lyrics back
  if (document.body.classList.contains("fs-lyrics-open")) {
    updateFsLyricsHighlight(false);
  }
}

function getPlaybackMode(track) {
  const mode = (track?.playback || "").toLowerCase();
  if (mode === "buffer" || mode === "stream") return mode;

  // default: long tracks stream; looping shorts buffer
  const dur = Number(track?.duration) || 0;
  const needsLoop =
    !!track?.LoopFromStoE ||
    (Number.isFinite(track?.loopStart) && track.loopStart > 0);
  if (dur > 180) return "stream";
  if (needsLoop) return "buffer";
  return "stream";
}

// ── Dual-stream loop (opus/m4a) ─────────────────────────
let mediaA = null;
let mediaB = null;
let mediaActive = "A";
let streamHandoffArmed = false;

function stopStreamPair() {
  streamHandoffArmed = false;
  for (const el of [mediaA, mediaB]) {
    if (!el) continue;
    try {
      el.onended = null;
      el.ontimeupdate = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch (_) {}
  }
  mediaA = mediaB = null;
  mediaActive = "A";
  hardPausePersistentMedia();
  mediaEl = null;
  useMediaEl = false;
  if (mediaRaf) {
    cancelAnimationFrame(mediaRaf);
    mediaRaf = null;
  }
}

function activeMedia() {
  return mediaActive === "A" ? mediaA : mediaB;
}

function standbyMedia() {
  return mediaActive === "A" ? mediaB : mediaA;
}

function bindStreamProgress() {
  if (mediaRaf) cancelAnimationFrame(mediaRaf);
  const tick = () => {
    if (!useMediaEl || scrubbing) {
      if (state.playing && useMediaEl) mediaRaf = requestAnimationFrame(tick);
      return;
    }
    const cur = activeMedia();
    if (!cur) return;

    const item = state.queue[state.queueIndex];
    const duration = resolveMediaDuration(cur, item?.track);
    let t = cur.currentTime || 0;

    if (performance.now() < mediaSeekGuardUntil) {
      paintMediaProgress(t, duration);
      if (state.playing) mediaRaf = requestAnimationFrame(tick);
      return;
    }

    // handoff ~120ms before end
    const canLoop =
      state.loopMode === "one" ||
      mediaForceFullLoop ||
      mediaLoopStart > 0;

    if (
      state.playing &&
      !transitioning &&
      duration > 0 &&
      canLoop
    ) {
      const lead = 0.12;
      if (t >= duration - lead) {
        handoffStreamLoop(duration);
        t = activeMedia()?.currentTime || mediaLoopStart || 0;
      }
    }

    paintMediaProgress(t, duration);

    if (state.playing) mediaRaf = requestAnimationFrame(tick);
  };
  mediaRaf = requestAnimationFrame(tick);
  maybeUpdateMediaSessionPosition();
}

function handoffStreamLoop(duration) {
  const cur = activeMedia();
  const next = standbyMedia();
  if (!cur || !next || !state.playing) return;

  // count / off: first full play → transition (same idea as buffer path)
  if (state.loopMode === "off" && lastLoopCycle < 0 && !mediaForceFullLoop && !(mediaLoopStart > 0)) {
    // no loop points: natural end → next track
    nextTrack(true);
    return;
  }

  if (state.loopMode === "count") {
    // optional: mirror your loopsRemaining logic here
  }

  const startAt = mediaForceFullLoop ? 0 : mediaLoopStart > 0 ? mediaLoopStart : 0;

  try {
    next.currentTime = startAt;
    next.volume = effectiveVolume();
    next.play().catch(() => {});
  } catch (_) {}

  try {
    cur.pause();
    cur.volume = 0;
    cur.currentTime = startAt; // re-arm
  } catch (_) {}

  mediaActive = mediaActive === "A" ? "B" : "A";
  mediaEl = activeMedia();
  lastLoopCycle = Math.max(0, lastLoopCycle + 1);
}

async function playMediaUrlStreamLoop(url, track, offsetSec = 0) {
  stopStreamPair();
  stopMediaEl();
  releaseDecodedBuffer();
  await resumeAudio();

  mediaA = new Audio();
  mediaB = new Audio();
  mediaA.preload = "auto";
  mediaB.preload = "auto";
  mediaA.src = url;
  mediaB.src = url;
  mediaA.loop = false;
  mediaB.loop = false;

  mediaForceFullLoop = !!track.LoopFromStoE;
  mediaLoopStart = mediaForceFullLoop
    ? 0
    : Number.isFinite(track.loopStart) && track.loopStart > 0
      ? track.loopStart
      : 0;

  useMediaEl = true;
  mediaActive = "A";
  mediaEl = mediaA;

  await Promise.all([
    new Promise((res, rej) => {
      mediaA.onloadedmetadata = () => res();
      mediaA.onerror = () => rej(new Error("Media A load failed"));
    }),
    new Promise((res, rej) => {
      mediaB.onloadedmetadata = () => res();
      mediaB.onerror = () => rej(new Error("Media B load failed"));
    }),
  ]);

  state.duration = resolveMediaDuration(mediaA, track);
  paintMediaProgress(Math.max(0, offsetSec || 0), state.duration);

  const startAt = Math.max(0, Math.min(offsetSec, (state.duration || 1) - 0.05)); 
  mediaA.currentTime = startAt;
  setTrackGainForPlay(track, null);
  const targetVol = effectiveVolume();
  try {
    mediaA.volume = targetVol;
  } catch (_) {}
  mediaB.currentTime = mediaLoopStart;
  mediaB.volume = 0; // inactive side stays silent until handoff
  pauseOffset = startAt;

  // natural end with no loop → next track
  mediaA.onended = mediaB.onended = () => {
    if (!state.playing || transitioning) return;
    if (state.loopMode === "one" || mediaForceFullLoop || mediaLoopStart > 0) {
      handoffStreamLoop(state.duration);
      return;
    }
    nextTrack(true);
  };

  await mediaA.play();

  state.playing = true;
  document.body.classList.add("is-playing");
  updatePlayerUI();
  markPlayingTrack(getCurrentTrackId());
  bindStreamProgress();
  syncKawarpPlayback();
  startSilentShield().catch(() => {});
  // Do NOT suspend AudioContext here — it breaks BFSTM Media Session resume
  // after a stream track (resume() needs a user gesture; SMTC play is too late
  // if the context was left suspended). BFSTM sources are already stopped.
}

function updateProgressUI() {
  if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
  if (state.playing && listenClock.trackKey) {
    const _t = performance.now();
    if (_t - (updateProgressUI._lastFlush || 0) > 5000) {
      updateProgressUI._lastFlush = _t;
      flushListenTime();
    }
  }
  // Do NOT clear lastTs here — endListenSession / pause paths own that
  if (!decodedBuffer) return;

  if (scrubbing) {
    // keep the loop alive so we can resume after scrub, but don't overwrite the fill
    if (state.playing) animFrame = requestAnimationFrame(updateProgressUI);
    return;
  }

  const duration = decodedBuffer.duration;
  const loopStart = getLoopStartSec();

  // ── Transition mode: 5s bar ──────────────────────────
  if (transitioning && audioCtx) {
    const sec = getTransitionSec();
    if (sec <= 0) {
      finishTransition();
      return;
    }
    const t = Math.min(sec, Math.max(0, audioCtx.currentTime - transitionStartedAt));
    const ratio = t / sec;

    const fill = $("#progress-fill");
    if (fill) fill.style.width = `${ratio * 100}%`;
    const tCur = $("#time-current");
    if (tCur) tCur.textContent = formatTime(t);
    const tTot = $("#time-total");
    if (tTot) tTot.textContent = formatTime(sec);

    // Keep lyrics on real song position until outro is fully done
    if (document.body.classList.contains("fs-lyrics-open")) {
      updateFsLyricsHighlight(false);
    }

    if (t >= sec - 0.03) {
      finishTransition();
      return;
    }
    if (state.playing) {
      animFrame = requestAnimationFrame(updateProgressUI);
      maybeUpdateMediaSessionPosition();
    }
    return;
  }

  // ── Normal progress ──────────────────────────────────
  const elapsed = getPlaybackPosition();
  state.currentTime = elapsed;
  state.duration = duration;

  const ratio = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0;

  const fill = $("#progress-fill");
  if (fill) fill.style.width = `${ratio * 100}%`;
  const tCur = $("#time-current");
  if (tCur) tCur.textContent = formatTime(elapsed);
  const tTot = $("#time-total");
  if (tTot) tTot.textContent = formatTime(duration);

  if (
    (state.loopMode === "off" || state.loopMode === "count") &&
    state.playing &&
    (loopStart > 0 || forceFullLoop) &&
    currentSource &&
    currentSource.loop &&
    !transitioning &&
    audioCtx
  ) {
    const absoluteElapsed = pauseOffset + (audioCtx.currentTime - startTime);
    const loopLen = forceFullLoop
      ? Math.max(0.001, duration)
      : Math.max(0.001, duration - loopStart);

    if (absoluteElapsed < duration) {
      lastLoopCycle = -1;
    } else {
      const cycle = Math.floor((absoluteElapsed - duration) / loopLen);

      if (cycle > lastLoopCycle) {
        lastLoopCycle = cycle;
        if (state.loopMode === "off") {
          // First wrap → outro (same as before)
          startTransition();
        } else if (state.loopMode === "count") {
          if (state.loopsRemaining > 0) {
            state.loopsRemaining -= 1;
            updatePlayerUI();
          } else {
            // Last end → outro (startTransition also zeros the badge)
            startTransition();
          }
        }
      }
    }
  }

  if (state.playing) {
  if (document.body.classList.contains("fs-lyrics-open")) {
    updateFsLyricsHighlight(false);
  }
    animFrame = requestAnimationFrame(updateProgressUI);
    maybeUpdateMediaSessionPosition();
  }
}

function playBuffer(audioBuffer, offsetSeconds = 0) {
  pauseStopGen++; // cancel any delayed pause stopSource / silence re-arm
  stopSource({ keepMediaAlive: true });   // full stop — no silence under BFSTM
  clearSoftEndTimers();
  setTrackGainForPlay(
    state.queue[state.queueIndex]?.track,
    audioBuffer
  );

  // iOS mute switch: open playback channel via silent HTMLAudio
  startSilentShield();
  // Android: session bridge is wired when currentGain connects (below)

  const ctx = ensureAudioContext();

  const duration = audioBuffer.duration;
  let loopStart = getLoopStartSec();
  let offset = Math.max(0, offsetSeconds);

  if (!transitioning) {
    lastLoopCycle = -1;
  }

  currentSource = ctx.createBufferSource();
  currentSource.buffer = audioBuffer;
  currentGain = ctx.createGain();
  currentSource.connect(currentGain);

  if (isAndroidDevice()) {
    // Sole output path = MediaStream → <audio> so Chrome shows Media Session
    const bridge = ensureAndroidMediaBridge(ctx);
    stopAndroidUnlockTone();
    if (bridge?.dest) {
      currentGain.connect(bridge.dest);
      try {
        bridge.el.muted = false;
        bridge.el.volume = 1;
        const p = bridge.el.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            try {
              navigator.mediaSession.playbackState = "playing";
            } catch (_) {}
            updateMediaSession();
            bindMediaSession();
          }).catch(() => {});
        }
      } catch (_) {}
    } else {
      currentGain.connect(ctx.destination);
    }
  } else {
    currentGain.connect(ctx.destination);
  }

  const now = ctx.currentTime;
  const vol = effectiveVolume();

  // Smooth open only — do NOT cancelScheduledValues mid-ramp later (iOS 27 clicks)
  currentGain.gain.cancelScheduledValues(now);
  currentGain.gain.setValueAtTime(0, now);
  currentGain.gain.linearRampToValueAtTime(vol, now + CLICK_RAMP);

  const wantInfiniteLoop = state.loopMode === "one";
  const wantSoftEnd =
    (state.loopMode === "off" || state.loopMode === "count") &&
    (loopStart > 0 || forceFullLoop) &&
    !transitioning;

  if (wantInfiniteLoop || wantSoftEnd) {
    currentSource.loop = true;
    if (forceFullLoop) {
      currentSource.loopStart = 0;
      currentSource.loopEnd = duration;
      loopStart = 0;
    } else if (loopStart > 0) {
      currentSource.loopStart = loopStart;
      currentSource.loopEnd = duration;
    }
    if (offset >= duration) {
      if (forceFullLoop) {
        offset = offset % duration;
      } else if (loopStart > 0) {
        const loopLen = duration - loopStart;
        offset = loopStart + ((offset - duration) % loopLen);
      }
    }
  } else {
    currentSource.loop = false;
    offset = Math.min(offset, Math.max(0, duration - 0.01));
  }

  // iOS 27 can fire onended immediately after a bad start → rapid track skipping
  const sourceGen = playGen;
  const startedWall = performance.now();
  currentSource.onended = () => {
    if (!state.playing || transitioning) return;
    if (sourceGen !== playGen) return;
    if (performance.now() - startedWall < 500) return;
    nextTrack(true);
  };

  pauseOffset = offset;
  startTime = ctx.currentTime;
  currentSource.start(0, offset);

  if (wantSoftEnd) {
    const fadeSec = getTransitionSec();
    let loopsAfterFirst = 0;
    if (state.loopMode === "count") {
      loopsAfterFirst = Math.max(0, state.loopsRemaining);
    }
    const loopLen = forceFullLoop
      ? Math.max(0.001, duration)
      : Math.max(0.001, duration - loopStart);
    const timeToFadeStart =
      Math.max(0.05, duration - offset) + loopsAfterFirst * loopLen;

    softEndFadeAt = startTime + timeToFadeStart;
    softEndFadeSec = fadeSec;

    // Schedule only the future outro — leave fade-in alone
    if (fadeSec <= 0) {
      currentGain.gain.setValueAtTime(0, softEndFadeAt);
    } else {
      currentGain.gain.setValueAtTime(vol, softEndFadeAt);
      currentGain.gain.linearRampToValueAtTime(0, softEndFadeAt + fadeSec);
    }

    softEndStartTimer = setTimeout(() => {
      softEndStartTimer = null;
      if (!state.playing || !currentGain) return;
      if (sourceGen !== playGen) return;
      if (audioCtx && audioCtx.currentTime < softEndFadeAt - 0.05) {
        rescheduleSoftEndAfterResume();
        return;
      }
      transitioning = true;
      transitionStartedAt = softEndFadeAt;
      document.body.classList.add("is-transitioning");
      lastLoopCycle = Math.max(0, lastLoopCycle);
      if (state.loopMode === "count") {
        state.loopsRemaining = 0;
        updatePlayerUI();
      }
      updateProgressUI();
    }, timeToFadeStart * 1000);

    softEndTimer = setTimeout(() => {
      softEndTimer = null;
      if (!state.playing) return;
      if (sourceGen !== playGen) return;
      if (audioCtx && audioCtx.currentTime < softEndFadeAt + softEndFadeSec - 0.05) {
        rescheduleSoftEndAfterResume();
        return;
      }
      finishTransition();
    }, (timeToFadeStart + Math.max(0, fadeSec)) * 1000 + 40);
  }

  useMediaEl = false;
  state.playing = true;
  if (document.visibilityState !== "visible") startBgSessionKeepAlive();
  document.body.classList.add("is-playing");
  // Progress + kawarp FIRST — lyrics rebuild must not block or abort these
  updateProgressUI();
  syncKawarpPlayback();
  try {
    updatePlayerUI();
  } catch (err) {
    console.warn("[Noma] updatePlayerUI after playBuffer", err);
  }
  markPlayingTrack(getCurrentTrackId());
  bindMediaSession();
  updateMediaSession();
  if (isAndroidDevice()) {
    // Re-assert session after Web Audio start — Android often drops metadata otherwise
    try {
      bindMediaSession();
      updateMediaSession();
      navigator.mediaSession.playbackState = "playing";
    } catch (_) {}
  }
}

function startTransition() {
  if (transitioning || !audioCtx || !currentGain) return;

  clearSoftEndTimers();
  // Outro = this track is done — never leave a stale loop badge
  if (state.loopMode === "count") {
    state.loopsRemaining = 0;
    updatePlayerUI();
  }

  const sec = getTransitionSec();
  if (sec <= 0) {
    // instant advance
    finishTransition();
    return;
  }

  transitioning = true;
  transitionStartedAt = audioCtx.currentTime;
  document.body.classList.add("is-transitioning");

  const now = audioCtx.currentTime;
  currentGain.gain.cancelScheduledValues(now);
  currentGain.gain.setValueAtTime(currentGain.gain.value, now);
  currentGain.gain.linearRampToValueAtTime(0, now + sec);
}

function cancelTransition(keepPlaying = false) {
  transitionProgress = 0;
  transitioning = false;
  lastLoopCycle = -1;
  document.body.classList.remove("is-transitioning");
  if (currentGain && audioCtx) {
    const now = audioCtx.currentTime;
    currentGain.gain.cancelScheduledValues(now);
    if (keepPlaying) {
      currentGain.gain.setValueAtTime(effectiveVolume(), now);
    }
  }
}

function finishTransition() {
  clearSoftEndTimers();
  if (currentGain && audioCtx) {
    const now = audioCtx.currentTime;
    currentGain.gain.cancelScheduledValues(now);
    currentGain.gain.setValueAtTime(0, now);
  }
  try {
    if (currentSource) {
      currentSource.onended = null;
      currentSource.stop();
    }
  } catch (_) {}

  cancelTransition(false);

  // BFSTM is done — stop Web Audio fully, then briefly warm HTMLAudio for next stream track
  stopSource();
  if (isIOS() || isMobileLike()) {
    unlockMediaElement().catch(() => {});
  }

  if (sleepMode === "end") {
    fireSleepTimer();
    return;
  }

  setTimeout(() => {
    nextTrack(true);
  }, 30);
}

const VOLUME_RAMP = 0.05; // ~40ms — soft step, no click

function setVolume(value) {
  masterVolume = Math.min(1, Math.max(0, value));

  const slider = $("#volume-slider");
  if (slider && Number(slider.value) !== masterVolume) {
    slider.value = masterVolume;
  }

  const wrap = $("#volume-wrap");
  const muted = masterVolume <= 0.001;
  wrap?.classList.toggle("is-muted", muted);

  const level = effectiveVolume();
  settings.volume = masterVolume;
  saveSettings();

  // HTMLAudio: short stepped ramp (can't use AudioParam)
  const rampMedia = (el, target) => {
    if (!el) return;
    const from = Number(el.volume) || 0;
    if (Math.abs(from - target) < 0.001) {
      el.volume = target;
      return;
    }
    const steps = 6;
    let i = 0;
    const tick = () => {
      i++;
      el.volume = from + (target - from) * (i / steps);
      if (i < steps) requestAnimationFrame(tick);
      else el.volume = target;
    };
    requestAnimationFrame(tick);
  };

  if (mediaA) rampMedia(mediaA, mediaActive === "A" ? level : 0);
  if (mediaB) rampMedia(mediaB, mediaActive === "B" ? level : 0);
  if (mediaEl && !mediaA) rampMedia(mediaEl, level);

  if (!currentGain || !audioCtx) return;

  const now = audioCtx.currentTime;
  const g = currentGain.gain;

  if (transitioning) {
    const elapsed = Math.max(0, now - transitionStartedAt);
    const progress = Math.min(1, elapsed / getTransitionSec());
    const remaining = Math.max(0.05, getTransitionSec() - elapsed);
    const levelNow = level * (1 - progress);

    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(levelNow, now + VOLUME_RAMP);
    g.linearRampToValueAtTime(0, now + remaining);
  } else {
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(level, now + VOLUME_RAMP);

    // Re-arm soft-end after the volume ramp
    if (
      state.playing &&
      softEndFadeAt > now + VOLUME_RAMP &&
      softEndFadeSec >= 0 &&
      !bufferCtxSuspended
    ) {
      if (softEndFadeSec <= 0) {
        g.setValueAtTime(0, softEndFadeAt);
      } else {
        g.setValueAtTime(level, softEndFadeAt);
        g.linearRampToValueAtTime(0, softEndFadeAt + softEndFadeSec);
      }
    }
  }
}

let trackGain = 1; // per-track multiplier (peak normalize or JSON)

function effectiveVolume() {
  return Math.min(1, Math.max(0, masterVolume * trackGain));
}

/** Smooth HTMLAudio volume (avoids the 6-step crackle). */
let mediaVolRampGen = 0;
function rampMediaVolume(el, target, ms) {
  if (!el) return Promise.resolve();
  const durationMs = Math.max(20, (ms != null ? ms : CLICK_RAMP * 1000));
  const from = Number(el.volume) || 0;
  const to = Math.min(1, Math.max(0, target));
  if (Math.abs(from - to) < 0.004) {
    try {
      el.volume = to;
    } catch (_) {}
    return Promise.resolve();
  }
  const myGen = ++mediaVolRampGen;
  const t0 = performance.now();
  return new Promise((resolve) => {
    const tick = (now) => {
      if (myGen !== mediaVolRampGen) {
        resolve();
        return;
      }
      const p = Math.min(1, (now - t0) / durationMs);
      // ease-out — softer than linear steps
      const e = 1 - (1 - p) * (1 - p);
      try {
        el.volume = from + (to - from) * e;
      } catch (_) {}
      if (p < 1) requestAnimationFrame(tick);
      else {
        try {
          el.volume = to;
        } catch (_) {}
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });
}

/** Peak-based gain so quieter songs sit near the same level (buffer path). */
function computePeakGain(audioBuffer) {
  if (!audioBuffer) return 1;
  let peak = 0;
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
  }
  if (!(peak > 0.001)) return 1;
  // target ~0.9 peak; never boost above 4×
  return Math.min(4, 0.9 / peak);
}

function setTrackGainForPlay(track, audioBuffer) {
  // Always on — setting removed from UI
  // Optional per-track override in games.json: "volume": 0.5–2
  const jsonVol = Number(track?.volume);
  if (Number.isFinite(jsonVol) && jsonVol > 0) {
    trackGain = Math.min(4, Math.max(0.05, jsonVol));
    return;
  }
  if (audioBuffer) {
    trackGain = computePeakGain(audioBuffer);
    return;
  }
  trackGain = 1;
}

function bindVolume() {
  const wrap = $("#volume-wrap");
  const slider = $("#volume-slider");
  if (!wrap || !slider) return;

  slider.value = masterVolume;

  slider.addEventListener("input", () => {
    setVolume(Number(slider.value));
  });

  function onVolumeWheel(e) {
    // only vertical scroll — don’t fight horizontal trackpads
    if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    const step = e.deltaMode === 1 ? 0.08 : 0.05; // line vs pixel
    const delta = e.deltaY > 0 ? -step : step;
    setVolume(masterVolume + delta);
    showVolumeSlider();
  }

  wrap.addEventListener("wheel", onVolumeWheel, { passive: false });

  // Bottom player: cover + title + game
  document
    .querySelector(".player-left")
    ?.addEventListener("wheel", onVolumeWheel, { passive: false });

  // Fullscreen: cover + song + game name
  ["#fs-cover", "#fs-title", "#fs-game"].forEach((sel) => {
    $(sel)?.addEventListener("wheel", onVolumeWheel, { passive: false });
  });
}

function bindHotkeys() {
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || e.target.isContentEditable) return;

    // Volume: allow hold-to-repeat
    if (e.code === "ArrowUp" || e.code === "ArrowDown") {
      e.preventDefault();
      setVolume(masterVolume + (e.code === "ArrowUp" ? 0.05 : -0.05));
      showVolumeSlider();
      return;
    }

    if (e.repeat) return;

    let handled = false;
    switch (e.code) {
      case "Space":
        e.preventDefault();
        togglePlay();
        handled = true;
        break;
      case "KeyF":
        e.preventDefault();
        toggleFullscreen();
        handled = true;
        break;
      case "ShiftLeft":
      case "ShiftRight":
        e.preventDefault();
        if (document.body.classList.contains("fs-open")) {
          // fullscreen only has the big queue — nothing to toggle
        } else {
          toggleGameHeaderCollapse();
        }
        handled = true;
        break;
      case "Escape":
        e.preventDefault();
        // Confirm dialogs first
        if (!$("#confirm-overlay")?.classList.contains("hidden")) {
          closeConfirmOverlay?.() || closeClearQueueConfirm?.();
          handled = true;
          break;
        }
        if (!$("#pl-meta-overlay")?.classList.contains("hidden") && $("#pl-meta-overlay")) {
          void closeSheetOverlay($("#pl-meta-overlay"));
          handled = true;
          break;
        }
        if (!$("#add-to-pl-overlay")?.classList.contains("hidden")) {
          closeAddToPlMenu?.();
          handled = true;
          break;
        }
        // Settings wins over search / category / game back
        if (!$("#settings-view")?.classList.contains("hidden")) {
          closeSettings();
          handled = true;
          break;
        }
        if (!$("#profile-view")?.classList.contains("hidden")) {
          closeProfile();
          handled = true;
          break;
        }
        if (plEdit.active) {
          exitPlaylistEditMode(true);
          handled = true;
          break;
        }
        if (state.currentPlaylist && gameDetail?.classList.contains("active")) {
          $("#back-to-games")?.click();
          handled = true;
          break;
        }
        if (globalSearchOpen) {
          closeGlobalSearch();
          handled = true;
          break;
        }
        if (document.body.classList.contains("games-cat-open")) {
          closeCategoryFullscreen();
          handled = true;
          break;
        }
        if (!$("#fullscreen-player")?.classList.contains("hidden")) {
          toggleFullscreen();
          handled = true;
          break;
        }
        if (state.currentGame && gameDetail.classList.contains("active")) {
          $("#back-to-games")?.click();
          handled = true;
          break;
        }
        handled = true;
        break;
      case "KeyQ":
        e.preventDefault();
        $("#btn-queue")?.click();
        handled = true;
        break;
      case "KeyT": {
        e.preventDefault();
        if (!document.body.classList.contains("fs-open")) {
          handled = true;
          break;
        }
        const lyricsBtn = $("#btn-fs-lyrics");
        // No lyrics → same as grey mic: toggle prefer-open for next song
        if (!currentTrackHasLyrics()) {
          lyricsPreferOpen = !lyricsPreferOpen;
          lyricsBtn?.classList.toggle("active", !!lyricsPreferOpen);
          lyricsBtn?.setAttribute(
            "aria-pressed",
            lyricsPreferOpen ? "true" : "false"
          );
          showToast?.(
            lyricsPreferOpen
              ? "Lyrics: an — öffnen sich bei nächster Gelegenheit"
              : "Lyrics: aus — bleiben geschlossen"
          );
          handled = true;
          break;
        }
        setFsLyricsOpen(!document.body.classList.contains("fs-lyrics-open"), {
          fromUser: true,
        });
        handled = true;
        break;
      }
      case "KeyL":
        e.preventDefault();
        toggleLoop();
        handled = true;
        break;
      case "KeyS":
        e.preventDefault();
        toggleShuffle();
        handled = true;
        break;
      case "ArrowLeft":
        e.preventDefault();
        prevTrack();   // same as ← button
        handled = true;
        break;
      case "ArrowRight":
        e.preventDefault();
        nextTrack();   // same as → button
        handled = true;
        break;
      default:
        break;
    }

    if (handled && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

let volumeHideTimer = null;

function showVolumeSlider() {
  const wrap = $("#volume-wrap");
  if (!wrap) return;
  wrap.classList.add("force-open");
  clearTimeout(volumeHideTimer);
  volumeHideTimer = setTimeout(() => {
    wrap.classList.remove("force-open");
  }, 1200);
}

function toggleFullscreen() {
  closeSleepPanel();
  if (typeof hideContextMenu === "function") hideContextMenu();
  if (typeof closeLoopMenu === "function") closeLoopMenu();

  const fs = $("#fullscreen-player");
  const btnFs = $("#btn-fullscreen");
  const btnMin = $("#btn-minimize");
  if (!fs) return;

  const open = fs.classList.contains("hidden");
  if (open) {
    if (!$("#settings-view")?.classList.contains("hidden")) {
      closeSettings();
    }
    if (!$("#profile-view")?.classList.contains("hidden")) {
      closeProfile();
    }

    const item = state.queue[state.queueIndex];
    const game = item ? LIBRARY.find((g) => g.id === item.gameId) : null;
    const track = item?.track;

    const nowTitle =
      track?.title || $("#now-title")?.textContent?.trim() || "Nichts läuft";
    const nowGame = track
      ? trackAlbumLabelFs(game, track)
      : $("#now-game")?.textContent?.trim() || "Keinen Song ausgewählt";
    const nowCover =
      (track && trackCoverUrl(game, track)) ||
      $("#now-cover")?.getAttribute("src") ||
      PLACEHOLDER;

    const fsTitle = $("#fs-title");
    const fsGame = $("#fs-game");
    const fsCover = $("#fs-cover");
    if (fsTitle) fsTitle.textContent = nowTitle;
    if (fsGame) fsGame.textContent = nowGame;
    if (fsCover) fsCover.src = nowCover;

    updateFsLyricsButton();

    // Snapshot: was the normal queue open outside FS?
    queueOpenOutsideFs = isQueuePanelOpen();

    // Snap layout to center (or side) BEFORE the panel is visible again
    document.body.classList.remove("fs-leaving", "fs-closing-layout", "fs-queue-open", "fs-lyrics-open");
    fs.classList.remove("hidden", "is-closing");
    // force a reflow so the centered layout is applied before paint
    void fs.offsetWidth;
    document.body.classList.add("fs-open");
    $("#btn-fs-queue-chip")?.classList.remove("hidden");

    // Only auto-open a queue in FS if it was open in the player bar
    if (queueOpenOutsideFs && state.queue.length > 0 && state.queueIndex >= 0) {
      closeQueuePanel({ animate: false });
      setFsQueueOpen(true);
    } else {
      setFsQueueOpen(false);
      closeQueuePanel({ animate: false });
    }

    // Lyrics: reopen if they were open last time in FS
    if (lyricsPreferOpen && currentTrackHasLyrics()) {
      setFsLyricsOpen(true);
    } else {
      setFsLyricsOpen(false);
    }

    btnFs?.classList.add("hidden");
    btnMin?.classList.remove("hidden");
  } else {
    if (fs.classList.contains("is-closing")) return;

    const hadExpanded = isFsExpandedOpen();
    const hadFloating = isQueuePanelOpen();
    const anyQueueOpen = hadExpanded || hadFloating;

    // Remember mode for next FS open
    if (hadExpanded) fsQueuePreferOpen = true;
    else if (hadFloating) fsQueuePreferOpen = false;

    fs.classList.add("is-closing");

    // Freeze side-panel layout for the whole exit anim (queue OR lyrics).
    // Cover stays where it was; center snap happens only on next open.
    const hadLyrics = document.body.classList.contains("fs-lyrics-open");
    // Remember lyrics panel for next FS open
    if (hadLyrics) lyricsPreferOpen = true;
    if (hadExpanded || hadLyrics) {
      document.body.classList.add("fs-closing-layout");
    }
    // Keep fs-queue-open / fs-lyrics-open until layout freeze is on, then strip open
    document.body.classList.remove("fs-open");
    document.body.classList.remove("fs-queue-open");
    setFsLyricsOpen(false); // does not clear lyricsPreferOpen (fromUser=false)
    document.body.classList.remove("fs-lyrics-open");
    document.body.classList.add("fs-leaving");
    $("#btn-fs-queue-chip")?.classList.add("hidden");
    $("#btn-fs-queue-chip")?.setAttribute("aria-pressed", "false");
    $("#btn-fs-queue-chip")?.classList.remove("is-active");

    const fsQ = $("#fs-queue");
    if (fsQ) fsQ.setAttribute("aria-hidden", "true");

    // Outside FS: expanded doesn't exist — open normal floating if any was open
    closeQueuePanel({ animate: false });

    btnMin?.classList.add("hidden");
    btnFs?.classList.remove("hidden");

    // Desktop/tablet: restore floating queue if it was open in FS.
    // Phone: leave closed (no floating queue after FS).
    const isPhone = window.matchMedia("(max-width: 720px)").matches;
    if (!isPhone && anyQueueOpen && state.queue.length > 0) {
      openQueuePanel();
    }

    setTimeout(() => {
      fs.classList.add("hidden");
      fs.classList.remove("is-closing");
      document.body.classList.remove("fs-leaving", "fs-closing-layout");
    }, 340);
  }
}

function cloneQueue(q) {
  return q.map((item) => ({
    gameId: item.gameId,
    track: item.track,
    insert: item.insert ?? null,
    linkId: item.linkId ?? null,
  }));
}

function toggleShuffle() {
  if (!state.shuffle) {
    // Save current order, then shuffle under current song (link groups stay together)
    unshuffledQueue = cloneQueue(state.queue);

    // Re-stamp linkIds from current playlist if missing (older queue items)
    if (state.playingPlaylistId) {
      const pl = getPlaylist(state.playingPlaylistId);
      if (pl?.tracks?.length) {
        const byKey = new Map(
          (pl.tracks || []).map((r) => [`${r.gameId}::${r.trackId}`, r.linkId || null])
        );
        state.queue.forEach((item) => {
          if (item.linkId) return;
          const k = `${item.gameId}::${item.track?.id}`;
          const lid = byKey.get(k);
          if (lid) item.linkId = lid;
        });
      }
    }

    if (state.queue.length > 1 && state.queueIndex >= 0) {
      const pl =
        state.playingPlaylistId && getPlaylist(state.playingPlaylistId);
      const units = groupQueueByLink(state.queue);
      let startUnit = 0;
      let offset = 0;
      for (let u = 0; u < units.length; u++) {
        if (offset + units[u].length > state.queueIndex) {
          startUnit = u;
          break;
        }
        offset += units[u].length;
      }
      const playUnit = units[startUnit];
      const pinStart =
        pl?.shuffleAnchorStart &&
        playlistAnchorMatchesEdge(pl, pl.shuffleAnchorStart, "start")
          ? units[0]
          : null;
      const pinEnd =
        pl?.shuffleAnchorEnd &&
        playlistAnchorMatchesEdge(pl, pl.shuffleAnchorEnd, "end")
          ? units[units.length - 1]
          : null;
      const rest = units.filter(
        (u) => u !== playUnit && u !== pinStart && u !== pinEnd
      );
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      const out = [];
      if (pinStart && playUnit !== pinStart) out.push(...pinStart);
      out.push(...playUnit);
      for (const u of rest) out.push(...u);
      if (pinEnd && playUnit !== pinEnd) out.push(...pinEnd);
      state.queue = out;
      state.queueIndex = 0;
    }
    state.shuffle = true;
  } else {
    // Restore exact saved order (includes play-next / end adds / moves)
    if (unshuffledQueue && unshuffledQueue.length) {
      const currentId = getCurrentTrackId();
      state.queue = cloneQueue(unshuffledQueue);
      const idx = state.queue.findIndex((i) => i.track?.id === currentId);
      state.queueIndex = idx >= 0 ? idx : 0;
    }
    unshuffledQueue = null;
    state.shuffle = false;
  }

  updatePlayerUI();
  renderQueue();

  // If queue panel is open, keep the playing row in view after reorder
  const panel = $("#queue-panel");
  if (panel && !panel.classList.contains("hidden")) {
    requestAnimationFrame(() => {
      const current = $("#queue-list .queue-item.current");
      current?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }

  if (document.body.classList.contains("fs-queue-open")) {
    requestAnimationFrame(() => {
      $("#fs-queue-list .queue-item.current")?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  }
}

function releaseDecodedBuffer() {
  stopSource(); // was: keepMediaAlive on iOS
  decodedBuffer = null;
  if (typeof window.gc === "function") {
    try { window.gc(); } catch (_) {}
  }
}

async function decodeBfstm(url, isStale = () => false) {
  const hit = decodeCacheGet(url);
  if (hit?.audioBuffer) {
    return {
      audioBuffer: hit.audioBuffer,
      loopStartSample: hit.loopStartSample,
      sampleRate: hit.sampleRate,
      loopFlag: !!hit.loopFlag,
    };
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  const arrayBuffer = await res.arrayBuffer();
  if (isStale()) throw new DOMException("stale", "AbortError");
  const bfstm = new Bfstm(arrayBuffer);
  const meta = bfstm.metadata;

  const ctx = ensureAudioContext();
  // Native BFSTM rate — Web Audio resamples; manual 48k resample was the slowdown
  const audioBuffer = ctx.createBuffer(
    meta.numberChannels,
    meta.totalSamples,
    meta.sampleRate
  );

  // Decode straight into the AudioBuffer (no Int16 copies kept in memory)
  const outChannels = [];
  for (let c = 0; c < meta.numberChannels; c++) {
    outChannels.push(audioBuffer.getChannelData(c));
  }
  bfstm.decodeIntoFloat32(outChannels, 0.98 / 32768);

  // Free the downloaded file right away instead of waiting for GC (iPad)
  try {
    if (typeof arrayBuffer.transfer === "function") arrayBuffer.transfer(0);
  } catch (_) {}

  const out = {
    audioBuffer,
    loopStartSample: meta.loopFlag ? meta.loopStartSample : 0,
    sampleRate: meta.sampleRate,
    loopFlag: !!meta.loopFlag,
  };
  decodeCacheSet(url, out);
  return out;
}

let prefetchTimer = null;
let prefetchRunning = false;
const warmStreamUrls = new Set();

/** ~GB RAM if browser reports it (Chrome/Android). iOS usually undefined. */
function deviceMemGB() {
  const n = Number(navigator.deviceMemory);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Stream warm: load only the start into browser cache — never play. */
function warmStreamUrl(url) {
  if (!url || warmStreamUrls.has(url)) return;
  warmStreamUrls.add(url);
  try {
    const a = new Audio();
    a.preload = "auto";
    // only set CORS for absolute cross-origin URLs — same-origin vite needs none
    if (/^https?:\/\//i.test(url) && !url.startsWith(location.origin)) {
      a.crossOrigin = "anonymous";
    }
    a.src = url;
    a.load();
    // optional: see it in console while testing
    // console.debug("[Noma prefetch stream]", url);
  } catch (e) {
    console.warn("[Noma prefetch stream failed]", url, e);
  }
}

function queueItemUrl(item) {
  const t = item?.track;
  if (!t) return "";
  return (
    (typeof getTrackUrl === "function" ? getTrackUrl(t) : null) ||
    t.url ||
    t.file ||
    t.src ||
    ""
  );
}

/** Next always; previous only if deviceMemory ≥ 4 (or desktop with no report). */
function prefetchNearbyBfstm() {
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void runPrefetchNearby();
  }, 1200);
}

async function runPrefetchNearby() {
  /**console.log("[Noma prefetch]", {
    mem: deviceMemGB(),
    idx: state.queueIndex,
    len: state.queue.length,
    next: queueItemUrl(state.queue[state.queueIndex + 1]),
    prev: queueItemUrl(state.queue[state.queueIndex - 1]),
  });*/
  if (prefetchRunning) return;
  prefetchRunning = true;
  try {
    const mem = deviceMemGB();
    // iOS/unknown: next only. ≥4GB (or desktop with no report): next + prev
    const isDesktop =
      !("ontouchstart" in window) &&
      !/iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const allowPrev = mem >= 4 || (mem === 0 && isDesktop);

    const idxs = [state.queueIndex + 1];
    if (allowPrev) idxs.push(state.queueIndex - 1);

    for (const i of idxs) {
      if (i < 0 || i >= state.queue.length) continue;
      const url = queueItemUrl(state.queue[i]);
      if (!url) continue;

      if (isWebAudioFile(url)) {
        // opus / m4a / mp3 — warm network start only
        warmStreamUrl(url);
        continue;
      }
      // BFSTM
      if (decodeCacheGet(url)?.audioBuffer) continue;
      try {
        await decodeBfstm(url);
      } catch (_) {}
    }
  } finally {
    prefetchRunning = false;
  }
}

/* ── Custom tooltips: floating #noma-tip (no clip, no flash) ── */
const TIP_SHOW_DELAY_MS = 1000;
const TIP_GRACE_MS = 1000;
let _tipShowTimer = null;
let _tipGraceUntil = 0;
let _tipAnchor = null;

function getNomaTipEl() {
  let tip = document.getElementById("noma-tip");
  if (tip) return tip;
  tip = document.createElement("div");
  tip.id = "noma-tip";
  tip.className = "noma-tip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");
  document.body.appendChild(tip);
  return tip;
}

function hideAllTips() {
  const tip = document.getElementById("noma-tip");
  if (tip) {
    tip.classList.remove("is-visible", "is-below");
    tip.setAttribute("aria-hidden", "true");
  }
  _tipAnchor = null;
}

function promoteTitleToDataTip(el) {
  if (!el || el.nodeType !== 1) return null;
  if (el.hasAttribute("data-tip")) return el;
  const t = el.getAttribute("title");
  if (t == null || t === "") return null;
  el.setAttribute("data-tip", t);
  el.removeAttribute("title");
  return el;
}

function placeNomaTip(anchor) {
  if (settings.showTooltips === false) {
    hideAllTips();
    return;
  }
  const tip = getNomaTipEl();
  const text = anchor.getAttribute("data-tip") || "";
  if (!text) {
    hideAllTips();
    return;
  }
  tip.textContent = text;
  tip.classList.remove("is-visible", "is-below");

  // measure after text set
  tip.style.left = "0px";
  tip.style.top = "0px";
  const ar = anchor.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  const gap = 10;
  const pad = 8;

  let below =
    !!anchor.closest(".topbar, .sleep-wrap") || ar.top < tr.height + gap + pad;

  let top = below ? ar.bottom + gap : ar.top - tr.height - gap;
  let left = ar.left + ar.width / 2 - tr.width / 2;

  // clamp horizontally
  left = Math.max(pad, Math.min(left, window.innerWidth - tr.width - pad));

  // if above would still clip top, force below
  if (!below && top < pad) {
    below = true;
    top = ar.bottom + gap;
  }
  // if below would clip bottom, try above
  if (below && top + tr.height > window.innerHeight - pad) {
    const aboveTop = ar.top - tr.height - gap;
    if (aboveTop >= pad) {
      below = false;
      top = aboveTop;
    }
  }

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.classList.toggle("is-below", below);
  tip.classList.add("is-visible");
  tip.setAttribute("aria-hidden", "false");
  _tipAnchor = anchor;
}

function bindCustomTips() {
  // PC only
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

  getNomaTipEl();

  document.addEventListener(
    "pointerover",
    (e) => {
      if (settings.showTooltips === false) {
        hideAllTips();
        return;
      }
      const raw = e.target?.closest?.("[data-tip], [title]");
      if (!raw) return;
      const el = promoteTitleToDataTip(raw) || (raw.hasAttribute("data-tip") ? raw : null);
      if (!el || !el.hasAttribute("data-tip")) return;

      const from = e.relatedTarget?.closest?.("[data-tip]");
      if (from === el) return;

      clearTimeout(_tipShowTimer);
      const delay = performance.now() < _tipGraceUntil ? 0 : TIP_SHOW_DELAY_MS;
      _tipShowTimer = setTimeout(() => placeNomaTip(el), delay);
    },
    true
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      const el = e.target?.closest?.("[data-tip]");
      if (!el) return;
      const to = e.relatedTarget?.closest?.("[data-tip]");
      if (to === el) return;

      clearTimeout(_tipShowTimer);
      // Grace only if tip was actually visible → hop to next is instant.
      // Leave before show → full delay again.
      const wasShown = _tipAnchor != null;
      hideAllTips();
      _tipGraceUntil = wasShown ? performance.now() + TIP_GRACE_MS : 0;
    },
    true
  );

  document.addEventListener(
    "focusout",
    (e) => {
      const el = e.target?.closest?.("[data-tip]");
      if (!el) return;
      clearTimeout(_tipShowTimer);
      const wasShown = _tipAnchor != null;
      hideAllTips();
      _tipGraceUntil = wasShown ? performance.now() + TIP_GRACE_MS : 0;
    },
    true
  );

  document.addEventListener(
    "focusin",
    (e) => {
      const el = promoteTitleToDataTip(e.target?.closest?.("[data-tip], [title]"));
      if (!el?.hasAttribute("data-tip")) return;
      clearTimeout(_tipShowTimer);
      const delay = performance.now() < _tipGraceUntil ? 0 : TIP_SHOW_DELAY_MS;
      _tipShowTimer = setTimeout(() => placeNomaTip(el), delay);
    },
    true
  );

  // keep tip glued while scrolling / resizing
  window.addEventListener(
    "scroll",
    () => {
      if (_tipAnchor) placeNomaTip(_tipAnchor);
    },
    true
  );
  window.addEventListener(
    "resize",
    () => {
      if (_tipAnchor) placeNomaTip(_tipAnchor);
    },
    { passive: true }
  );
}

// ─── App UI ────────────────────────────────────────────────────

async function init() {
  try {
      const res = await fetch(`/Assets/games.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(res.status);
    LIBRARY = await res.json();
  } catch (err) {
    console.error("[Noma] Failed to load games.json:", err);
    LIBRARY = [];
  }
  try {
    const oRes = await fetch(`/Assets/other.json?t=${Date.now()}`, {
      cache: "no-cache",
    });
    if (oRes.ok) {
      OTHER_RAW = await oRes.json();
      mergeOtherIntoLibrary();
    }
  } catch (e) {
    console.warn("[Noma] other.json", e);
  }
  renderGames();
  bindGamesViewToggle();
  bindGlobalSearchUI();
  bindGamesLocalSearch();
  bindOtherLocalSearch();
  bindOtherViewToggle();
  bindTabs();
  bindPlayerChrome();
  bindMediaSession();
  bindQueuePanel();
  bindClearQueueConfirm();
  bindFullscreen();
  bindContextMenu();
  bindLoopMenu();
  bindGameHeaderToggle();
  bindVolume();
  bindHotkeys();
  bindPressMinHold();
  loadSettings();
  loadUserLibrary(); // BEFORE renderLibrary
  bindProfileAuth();
  initCloudAuth();
  bindLibraryUI();
  bindAddToPlaylistUI()
  renderLibrary({ animate: false });
  bindPlaylistEditChrome()
  await loadLyricsDb();
  bindFsLyrics();
  updatePlayerUI();
  masterVolume = settings.volume ?? 1;
  // Phone / small touch layout: always start at full volume
  if (
    (typeof isMobileLike === "function" && isMobileLike()) ||
    window.matchMedia("(max-width: 720px)").matches
  ) {
    masterVolume = 1;
    settings.volume = 1;
  }
  const volSlider = $("#volume-slider");
  if (volSlider) volSlider.value = String(masterVolume);
  $("#volume-wrap")?.classList.toggle("is-muted", masterVolume <= 0.001);
  if (typeof setVolume === "function") setVolume(masterVolume);
  window.addEventListener("resize", onBgResize, { passive: true });
  bindSettings();
  bindCustomTips();
  bindSleepTimer();
  bindCopyLinkMenu();
  updateSleepUI();
  $("#now-cover").src = PLACEHOLDER;
  $("#fs-cover").src = PLACEHOLDER;
  setMarqueeText($("#now-title"), "Nichts läuft");
  $("#now-game").textContent = "Keinen Song ausgewählt";
  const _fsT = $("#fs-title"); 
  if (_fsT) _fsT.textContent = "Nichts läuft";
  await initKawarp();
  applyBgModeClass();
  lastBgUrl = ""; // force idle paint
  await setAmbientBackground(PLACEHOLDER, { force: true });
  window.addEventListener("resize", onBgResize, { passive: true });
  document.addEventListener("dragstart", (e) => {
    if (e.target instanceof HTMLImageElement) {
      e.preventDefault();
    }
  });
  mountDurationDevTool();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      // Do NOT freeze soft-end timers — on iOS the gain ramp keeps running in
      // background; if we clear timeouts, finishTransition only runs on return.
      syncSoftEndFromClock();
      try {
        kawarp?.stop();
      } catch (_) {}
      if (state.playing) {
        try {
          navigator.mediaSession.playbackState = "playing";
        } catch (_) {}
        // Always hold the session with silent shield (fixes media-only first leave)
        startSilentShield().catch(() => {});
        if (useMediaEl) {
          try {
            if (audioCtx && audioCtx.state === "running") {
              audioCtx.suspend().catch(() => {});
            }
          } catch (_) {}
          const cur =
            (typeof activeMedia === "function" && activeMedia()) || mediaEl;
          if (cur) {
            try {
              cur.volume = effectiveVolume();
            } catch (_) {}
            cur.play().catch(() => {});
          }
        }
        startBgSessionKeepAlive();
      }
      // Listening stats: stamp / flush on hide
      if (state.playing && listenClock.trackKey) {
        flushListenTime({ force: true });
        // Don't keep the clock running while hidden unless media is still audibly going
        let mediaAlive = false;
        try {
          if (useMediaEl && mediaEl && !mediaEl.paused && !mediaEl.ended) mediaAlive = true;
          if (!useMediaEl && decodedBuffer && state.playing) mediaAlive = true;
        } catch (_) {}
        if (mediaAlive) listenClock.lastTs = Date.now();
        else {
          listenClock.lastTs = 0;
          stopListenHeartbeat?.();
        }
      }

      // keep current song; drop the rest of decode cache
      const curUrl = state.queue[state.queueIndex]?.track
        ? getTrackUrl(state.queue[state.queueIndex].track)
        : null;
      for (const url of [...decodeCache.keys()]) {
        if (url !== curUrl) decodeCache.delete(url);
      }
      return;
    }

    // ── Foreground ──
    clearBgSessionKeepAlive();
    ensurePlaybackAudioSession();
    // Resume / recreate audio context (teardown may have closed it)
    if (!audioCtx || audioCtx.state === "closed") {
      try {
        audioCtx = null;
        ensureAudioContext();
      } catch (_) {}
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    syncSoftEndFromClock();
    if (
      state.playing &&
      !useMediaEl &&
      softEndFadeAt > 0 &&
      !transitioning &&
      audioCtx &&
      audioCtx.currentTime < softEndFadeAt - 0.05
    ) {
      rescheduleSoftEndAfterResume();
    }
    if (transitioning && state.loopMode === "count" && state.loopsRemaining !== 0) {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }

    // Listening stats
    if (state.playing && listenClock.trackKey) {
      flushListenTime({ force: true });
      listenClock.lastTs = Date.now();
      startListenHeartbeat();
    }

    if (!state.playing) {
      if (state.queueIndex < 0) {
        clearMediaSessionHard();
      } else {
        bindMediaSession();
        updateMediaSession();
      }
      stopSilentShield();
      try {
        if (persistentMediaEl && !useMediaEl) {
          persistentMediaEl.pause();
        }
      } catch (_) {}
    } else {
      if (!useMediaEl && decodedBuffer) startSilentShield();
      if (useMediaEl && mediaEl) {
        const cur =
          (typeof activeMedia === "function" && activeMedia()) || mediaEl;
        if (cur) {
          try {
            cur.volume = effectiveVolume();
          } catch (_) {}
          if (cur.paused) {
            // Try resume without gesture (often fails on iOS after background)
            cur
              .play()
              .then(() => {
                // play() can resolve while still paused on iOS — verify
                if (cur.paused) {
                  state.playing = false;
                  document.body.classList.remove("is-playing");
                  updatePlayerUI();
                } else {
                  if (mediaA && mediaB) bindStreamProgress();
                  else updateMediaProgress();
                }
              })
              .catch(() => {
                // No gesture → show Play so the next tap is a real resume
                state.playing = false;
                document.body.classList.remove("is-playing");
                updatePlayerUI();
              });
          } else {
            if (mediaA && mediaB) bindStreamProgress();
            else updateMediaProgress();
          }
        }
      }
      if (decodedBuffer && !scrubbing) updateProgressUI();
      bindMediaSession();
      updateMediaSession();
      try {
        navigator.mediaSession.playbackState = "playing";
      } catch (_) {}
    }

    syncKawarpPlayback();

    // After lock / sleep-timer: credit any open listen slice, then push if dirty
    try {
      if (listenClock.trackKey) {
        flushListenTime({ force: true });
        if (!state.playing) listenClock.lastTs = 0;
      }
    } catch (_) {}
    try {
      const meta = typeof loadSyncMeta === "function" ? loadSyncMeta() : null;
      if (meta?.localDirtyAt && typeof flushCloudSyncNow === "function") {
        void flushCloudSyncNow();
      }
    } catch (_) {}
  });

  // pagehide fires on iOS app-switch AND real close. Full teardown here was
  // killing non-BFSTM (fade/stop) and leaving BFSTM dead until double-tap.
  // Only tear down when the page is NOT entering bfcache (persisted).
  window.addEventListener("pagehide", (e) => {
    if (e && e.persisted) return; // app switch / lock path on some iOS versions
    // Still avoid hard kill while we believe audio should keep running
    if (state.playing) {
      // Soft: flush stats only — do NOT destroy media/AudioContext
      try {
        if (listenClock.trackKey) flushListenTime({ force: true });
      } catch (_) {}
      return;
    }
    teardownOnAppKill();
  });
  window.addEventListener("beforeunload", () => {
    teardownOnAppKill();
  });
  // freeze = Chrome lifecycle, not "app killed" — never full teardown
  document.addEventListener("freeze", () => {
    try {
      if (state.playing && listenClock.trackKey) {
        flushListenTime({ force: true });
      }
    } catch (_) {}
  });
  if (Array.isArray(userLib.libraryAlbums) && LIBRARY.length) {
    const before = userLib.libraryAlbums.length;
    userLib.libraryAlbums = userLib.libraryAlbums.filter((gid) =>
      LIBRARY.some((g) => g.id === gid)
    );
    if (userLib.libraryAlbums.length !== before) saveUserLibrary();
  }
  // Deep link after CFP password redirect still has ?song= on this full page load
  tryConsumeSongDeepLink();
}

function gameCardHtml(g) {
  const n = g.tracks?.length || 0;
  const standalone = isStandaloneSong(g);
  const track0 = standalone ? g.tracks[0] : null;
  const durSec = track0 ? Number(track0.duration) : NaN;
  const durLabel =
    standalone && Number.isFinite(durSec) && durSec > 0
      ? formatTime(durSec)
      : standalone
        ? "—"
        : `${n} Titel`;
  const subLabel = standalone
    ? g.album || g.short || g.fullscreenName || ""
    : g.composer && g.composer !== "undefined"
      ? g.composer
      : "";
  const title = standalone
    ? g.title || track0?.title || g.short || g.id
    : g.short || g.title || "";

  // Order: games → "N Titel · Composer" | songs → "Album · 3:21"
  const metaParts = [];
  if (standalone) {
    if (subLabel) metaParts.push(subLabel);
    metaParts.push(durLabel);
  } else {
    metaParts.push(durLabel);
    if (subLabel) metaParts.push(subLabel);
  }
  const meta = metaParts.join(" · ");

  return `
    <article class="game-card${standalone ? " is-standalone-song" : ""}" data-id="${escapeHtml(g.id)}"${standalone ? ' data-standalone="1"' : ""}>
      <div class="game-card-art">
        <img src="${escapeHtml(g.cover || PLACEHOLDER)}" alt="${escapeHtml(title)}" loading="lazy" draggable="false">
        <span class="game-card-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <div class="card-hover-actions">
          <button type="button" class="card-hover-menu" data-menu-game="${escapeHtml(g.id)}" title="Mehr" aria-label="Mehr">⋮</button>
          <button type="button" class="card-hover-play${standalone ? " is-icon-only" : ""}" data-play-game="${escapeHtml(g.id)}" title="${standalone ? "Abspielen" : "Alles abspielen"}" aria-label="${standalone ? "Abspielen" : "Alles abspielen"}">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          </button>
        </div>
      </div>
      <div class="card-body">
        <h3>${escapeHtml(title)}</h3>
        <p class="game-card-meta">${escapeHtml(meta)}</p>
      </div>
    </article>`;
}

function groupGamesBy(mode) {
  const metaMap = mode === "franchise" ? FRANCHISE_META : CONSOLE_META;
  const field = mode === "franchise" ? "franchise" : "console";
  const buckets = new Map();

  for (const g of LIBRARY) {
    if (albumKind(g) !== "game") continue;
    const key = (g[field] || "").toLowerCase();
    if (!key || !metaMap[key]) continue; // skip unknown / missing
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(g);
  }

  // stable order = order of keys in meta maps
  const rows = [];
  for (const key of Object.keys(metaMap)) {
    const games = buckets.get(key);
    if (!games || !games.length) continue; // empty category → hide
    rows.push({ key, meta: metaMap[key], games });
  }
  return rows;
}

function albumKind(g) {
  return (g?.kind || "game").toLowerCase();
}

function libraryGames() {
  return LIBRARY.filter((g) => albumKind(g) === "game");
}
function libraryMovies() {
  return LIBRARY.filter((g) => albumKind(g) === "movie");
}
function libraryShows() {
  return LIBRARY.filter((g) => albumKind(g) === "show");
}
function librarySongs() {
  return LIBRARY.filter((g) => albumKind(g) === "song");
}

function normalizeOtherEntry(g, kind) {
  const out = {
    ...g,
    kind,
    console: g.console || kind,
    franchise: g.franchise || kind,
  };
  let tracks = out.tracks;
  if (!tracks && out.track) {
    tracks = Array.isArray(out.track) ? out.track : [out.track];
  }
  tracks = (tracks || []).map((t, i) => ({
    ...t,
    id: t.id || `${out.id}_t${i}`,
    title: t.title || out.title || out.id,
    cover: t.cover || out.cover,
    album: t.album || out.album || out.short || out.title,
    short: t.short || out.short,
    fullscreenName:
      t.fullscreenName || out.fullscreenName || out.album || out.short,
  }));
  out.tracks = tracks;
  delete out.track;
  return out;
}

/** Single-track "song" entries play on click; multi-track = album. */
function isStandaloneSong(g) {
  return albumKind(g) === "song" && (g.tracks?.length || 0) === 1;
}

function mergeOtherIntoLibrary() {
  const pack = (arr, kind) =>
    (arr || []).map((g) => normalizeOtherEntry(g, kind));
  const extras = [
    ...pack(OTHER_RAW.movies, "movie"),
    ...pack(OTHER_RAW.shows, "show"),
    ...pack(OTHER_RAW.songs, "song"),
  ];
  // Drop previous other entries, keep pure games, re-append
  LIBRARY = LIBRARY.filter((g) => albumKind(g) === "game").concat(extras);
}

function animateGamesRowsEnter(browse) {
  if (!browse) return;
  const rows = browse.querySelectorAll(".games-row");
  rows.forEach((row, i) => {
    row.classList.remove("is-entering", "is-leaving");
    row.style.animationDelay = `${i * 40}ms`;
    void row.offsetWidth;
    row.classList.add("is-entering");
    const clear = () => {
      row.classList.remove("is-entering");
      row.style.animationDelay = "";
    };
    row.addEventListener("animationend", clear, { once: true });
    setTimeout(clear, 450 + i * 40);
  });
}

function fadeOutGamesBrowse(browse, then) {
  if (!browse) {
    then?.();
    return;
  }
  const rows = [...browse.querySelectorAll(".games-row, .games-cat-inline")];
  if (!rows.length) {
    then?.();
    return;
  }
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    then?.();
  };
  rows.forEach((el) => el.classList.add("is-leaving"));
  rows[0].addEventListener("animationend", done, { once: true });
  setTimeout(done, 240);
}

function bindGameCardInteractions(root) {
  if (!root) return;
  root.querySelectorAll(".game-card").forEach((card) => {
    if (card.dataset.ctxBound === "1") return;
    card.dataset.ctxBound = "1";

    card.addEventListener("click", (e) => {
      if (e.target.closest(
        ".card-hover-actions, .card-hover-play, .card-hover-menu, [data-play-game], [data-menu-game]"
      )) {
        return;
      }
      if (card.dataset.suppressClick === "1") {
        delete card.dataset.suppressClick;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (
        typeof suppressNextClickUntil === "number" &&
        performance.now() < suppressNextClickUntil
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const game = LIBRARY.find((x) => x.id === card.dataset.id);
      if (!game) return;
      if (isStandaloneSong(game)) {
        const tr = game.tracks[0];
        unlockMediaElement().catch(() => {});
        state.queue = [{ gameId: game.id, track: tr, insert: null }];
        state.queueIndex = 0;
        unshuffledQueue = cloneQueue(state.queue);
        state.playingPlaylistId = null;
        playCurrent();
        renderQueue();
        updatePlayerUI();
        return;
      }
      openGame(card.dataset.id);
    });

    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const game = LIBRARY.find((g) => g.id === card.dataset.id);
      if (!game) return;
      if (isStandaloneSong(game)) {
        showContextMenu(e.clientX, e.clientY, {
          game,
          track: game.tracks[0],
          fromQueue: false,
        });
      } else {
        showContextMenu(e.clientX, e.clientY, { game, album: true });
      }
    });

    let lpTimer = null;
    let lpMoved = false;
    card.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse") return;
        if (e.target.closest(".card-hover-play, .card-hover-menu, .card-hover-actions")) return;
        lpMoved = false;
        const x = e.clientX;
        const y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          const game = LIBRARY.find((g) => g.id === card.dataset.id);
          if (!game) return;
          card.dataset.suppressClick = "1";
          if (typeof armClickSuppress === "function") armClickSuppress(600);
          if (isStandaloneSong(game)) {
            showContextMenu(x, y, {
              game,
              track: game.tracks[0],
              fromQueue: false,
            });
          } else {
            showContextMenu(x, y, { game, album: true });
          }
        }, 480);
      },
      { passive: true }
    );
    card.addEventListener(
      "pointermove",
      (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      },
      { passive: true }
    );

    const playBtn = card.querySelector("[data-play-game]");
    const menuBtn = card.querySelector("[data-menu-game]");
    playBtn?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        card.dataset.suppressClick = "1";
        if (typeof armClickSuppress === "function") armClickSuppress(400);
        const game = LIBRARY.find((x) => x.id === card.dataset.id);
        if (!game) return;
        unlockMediaElement().catch(() => {});
        state.queue = (game.tracks || []).map((t) => ({
          gameId: game.id,
          track: t,
          insert: null,
        }));
        state.queueIndex = 0;
        playCurrent();
        renderQueue();
        updatePlayerUI();
      },
      true
    );
    menuBtn?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        card.dataset.suppressClick = "1";
        if (typeof armClickSuppress === "function") armClickSuppress(400);
        const game = LIBRARY.find((x) => x.id === card.dataset.id);
        if (!game) return;
        const r = menuBtn.getBoundingClientRect();
        if (isStandaloneSong(game)) {
          showContextMenu(
            r.left,
            r.bottom + 4,
            { game, track: game.tracks[0], fromQueue: false },
            menuBtn
          );
        } else {
          showContextMenu(r.left, r.bottom + 4, { game, album: true }, menuBtn);
        }
      },
      true
    );

    const cancelLp = () => {
      clearTimeout(lpTimer);
      lpTimer = null;
    };
    card.addEventListener("pointerup", cancelLp);
    card.addEventListener("pointercancel", cancelLp);
  });
}

/** Vertical wheel over a horizontal row → scroll the games page */
function bindGamesRowWheel(scrollEl) {
  if (!scrollEl || scrollEl.dataset.wheelBound === "1") return;
  scrollEl.dataset.wheelBound = "1";
  scrollEl.addEventListener(
    "wheel",
    (e) => {
      // Prefer vertical page scroll when the gesture is mostly vertical
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const parent =
        scrollEl.closest("#games-browse") ||
        scrollEl.closest(".games-cat-scroll") ||
        $("#games-browse");
      if (!parent) return;
      parent.scrollTop += e.deltaY;
      e.preventDefault();
    },
    { passive: false }
  );
}

function renderGames(opts = {}) {
  const browse = $("#games-browse");
  if (!browse) return;

  const rows = groupGamesBy(gamesViewMode);
  if (!rows.length) {
    browse.innerHTML = `<p class="muted">Keine Spiele für diese Ansicht.</p>`;
    return;
  }

  browse.innerHTML = rows
    .map((row) => {
      const cards = row.games.map(gameCardHtml).join("");
      return `
      <section class="games-row" data-cat="${escapeHtml(row.key)}" data-mode="${gamesViewMode}">
        <div class="games-row-head">
          <div class="games-row-title">
            <img class="games-row-logo" src="${escapeHtml(row.meta.logo)}" alt="" draggable="false">
            <h2>${escapeHtml(row.meta.label)}</h2>
            <button type="button" class="games-row-expand" data-cat="${escapeHtml(row.key)}" title="Alle anzeigen" aria-label="Kategorie erweitern">
              <img src="Assets/Common/Back1.png" alt="" class="games-row-expand-icon">
            </button>
          </div>
        </div>
        <div class="games-row-scroll">
          <div class="games-row-track">
            ${cards}
          </div>
        </div>
      </section>`;
    })
    .join("");

  bindGameCardInteractions(browse);

browse.querySelectorAll(".games-row-scroll").forEach((el) => {
  const needsX = el.scrollWidth > el.clientWidth + 2;
  el.classList.toggle("needs-x-scroll", needsX);
  if (needsX) bindScrollFadeX(el);
  else {
    el.style.removeProperty("--fade-left");
    el.style.removeProperty("--fade-right");
    el.style.removeProperty("-webkit-mask-image");
    el.style.removeProperty("mask-image");
  }
});

  // was: only .games-row-expand
  browse.querySelectorAll(".games-row-title").forEach((title) => {
    const cat =
      title.querySelector("[data-cat]")?.dataset.cat ||
      title.closest(".games-row")?.dataset.cat;
    if (!cat) return;

    title.addEventListener("click", (e) => {
      e.preventDefault();
      openCategoryFullscreen(cat, gamesViewMode);
    });
  });

  markPlayingGameCards();

  if (opts.animate) {
    animateGamesRowsEnter(browse);
  }

   // was: bindPressMinHold(gamesGrid);
  bindPressMinHold(browse);
  applyGamesLocalFilter();
  syncGamesViewToggle();
}

function otherListForTab() {
  if (otherViewTab === "shows") return libraryShows();
  if (otherViewTab === "songs") return librarySongs();
  return libraryMovies();
}

function renderOther(opts = {}) {
  const browse = $("#other-browse");
  if (!browse) return;
  const q = norm(otherLocalQuery);
  let items = otherListForTab();
  if (q) {
    items = items.filter(
      (g) =>
        norm(g.title).includes(q) ||
        norm(g.short).includes(q) ||
        norm(g.composer).includes(q)
    );
  }
  if (!items.length) {
    browse.innerHTML = `<p class="muted games-filter-empty">Keine Treffer.</p>`;
    return;
  }
  browse.innerHTML = `
    <section class="games-row" data-cat="${escapeHtml(otherViewTab)}">
      <div class="games-row-scroll">
        <div class="games-row-track">
          ${items.map(gameCardHtml).join("")}
        </div>
      </div>
    </section>`;
  bindGameCardInteractions(browse);
  bindPressMinHold(browse);
  // Andere is vertical grid — never use horizontal scroll/fades
  browse.querySelectorAll(".games-row-scroll").forEach((el) => {
    el.classList.remove("needs-x-scroll");
    el.style.removeProperty("--fade-left");
    el.style.removeProperty("--fade-right");
  });
  if (typeof bindScrollFadeY === "function") bindScrollFadeY(browse);
  if (opts.animate) {
    animateGamesRowsEnter(browse);
  }
  markPlayingGameCards();
}

function bindOtherViewToggle() {
  document.querySelectorAll("[data-other-view]").forEach((btn) => {
    if (btn.dataset.otherBound === "1") return;
    btn.dataset.otherBound = "1";
    btn.addEventListener("click", () => {
      const next = btn.dataset.otherView || "movies";
      if (next === otherViewTab) return;
      if (otherNavLocked) return;

      otherNavLocked = true;
      setTimeout(() => {
        otherNavLocked = false;
      }, 480);

      otherViewTab = next;
      document.querySelectorAll("[data-other-view]").forEach((b) => {
        b.classList.toggle("active", b.dataset.otherView === otherViewTab);
      });

      const browse = $("#other-browse");
      fadeOutGamesBrowse(browse, () => {
        renderOther({ animate: true });
      });
    });
  });
}

function bindOtherLocalSearch() {
  const input = $("#other-local-search");
  const clearBtn = $("#other-local-search-clear");
  if (!input || input.dataset.bound === "1") return;
  input.dataset.bound = "1";
  input.addEventListener("input", () => {
    otherLocalQuery = input.value.trim();
    clearBtn?.classList.toggle("hidden", !otherLocalQuery);
    renderOther();
  });
  clearBtn?.addEventListener("click", () => {
    input.value = "";
    otherLocalQuery = "";
    clearBtn.classList.add("hidden");
    renderOther();
    input.focus();
  });
}

function markPlayingGameCards() {
  const item = state.queue[state.queueIndex];
  const gameId = item?.gameId || null;

  document.querySelectorAll(".game-card").forEach((card) => {
    const on = !!(gameId && card.dataset.id === gameId);
    card.classList.toggle("playing", on);

    const eqBars = card.querySelectorAll(".game-card-eq i");
    if (!on) {
      card.classList.remove("audio-on");
      eqBars.forEach((bar) => {
        bar.style.transition = "";
        bar.style.transform = "";
        bar.style.animation = "";
      });
      return;
    }

    if (state.playing) {
      eqBars.forEach((bar) => {
        bar.style.transition = "";
        bar.style.transform = "";
        bar.style.animation = "";
      });
      card.classList.add("audio-on");
    } else {
      // smooth → resting size (same as track list)
      eqBars.forEach((bar) => {
        const current = getComputedStyle(bar).transform;
        bar.style.animation = "none";
        bar.style.transform =
          current === "none" ? "scaleY(0.35)" : current;
        requestAnimationFrame(() => {
          bar.style.transition =
            "transform 0.35s cubic-bezier(0.22, 1, 0.36, 1)";
          bar.style.transform = "scaleY(0.35)";
        });
      });
      card.classList.remove("audio-on");
    }
  });
}

function renderPlaylistCoverHTML(pl) {
  const src = playlistCoverSrc(pl);
  if (Array.isArray(src)) {
    if (src.length === 1) {
      return `<img class="pl-card-cover" src="${escapeHtml(src[0])}" alt="">`;
    }
    const cells = [0, 1, 2, 3]
      .map((i) => {
        const u = src[i] || src[src.length - 1] || PLACEHOLDER;
        return `<img src="${escapeHtml(u)}" alt="">`;
      })
      .join("");
    return `<div class="pl-cover-mosaic">${cells}</div>`;
  }
  return `<img class="pl-card-cover" src="${escapeHtml(src)}" alt="">`;
}

function sortedLibraryItems() {
  const q = (libPrefs.query || "").trim().toLowerCase();
  let items = [];

  if (libPrefs.filter === "playlists" || libPrefs.filter === "all") {
    for (const pl of userLib.playlists) {
      if (q && !pl.name.toLowerCase().includes(q)) continue;
      items.push({ kind: "playlist", pl });
    }
  }
  if (
    libPrefs.filter === "games" ||
    libPrefs.filter === "media" ||
    libPrefs.filter === "all"
  ) {
    for (const gid of userLib.libraryAlbums) {
      const g = LIBRARY.find((x) => x.id === gid);
      if (!g) continue;
      const k = albumKind(g);
      if (libPrefs.filter === "games" && k !== "game") continue;
      if (libPrefs.filter === "media" && k !== "movie" && k !== "show") continue;
      if (libPrefs.filter === "all" && !["game", "movie", "show", "song"].includes(k))
        continue;
      if (
        q &&
        !(g.title || "").toLowerCase().includes(q) &&
        !(g.short || "").toLowerCase().includes(q)
      )
        continue;
      items.push({ kind: "game", game: g });
    }
  }

  const dir = libPrefs.dir === "asc" ? 1 : -1;
  items.sort((a, b) => {
    // Lieblingssongs always first
    const aFav = a.kind === "playlist" && a.pl.id === FAVORITES_ID ? 1 : 0;
    const bFav = b.kind === "playlist" && b.pl.id === FAVORITES_ID ? 1 : 0;
    if (aFav !== bFav) return bFav - aFav;

    // other pinned playlists next
    const ap = a.kind === "playlist" && a.pl.pinned ? 1 : 0;
    const bp = b.kind === "playlist" && b.pl.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;

    const ta =
      a.kind === "playlist"
        ? libPrefs.sort === "az"
          ? a.pl.name
          : libPrefs.sort === "added"
            ? a.pl.createdAt
            : a.pl.lastPlayedAt || a.pl.updatedAt
        : libPrefs.sort === "az"
          ? a.game.title
          : 0;
    const tb =
      b.kind === "playlist"
        ? libPrefs.sort === "az"
          ? b.pl.name
          : libPrefs.sort === "added"
            ? b.pl.createdAt
            : b.pl.lastPlayedAt || b.pl.updatedAt
        : libPrefs.sort === "az"
          ? b.game.title
          : 0;

    if (typeof ta === "string") {
      return ta.localeCompare(tb, "de") * (libPrefs.dir === "asc" ? 1 : -1);
    }
    return (ta - tb) * dir;
  });
  return items;
}

function syncLibToolbar() {
  document.querySelectorAll("[data-lib-filter]").forEach((b) => {
    b.classList.toggle("active", b.dataset.libFilter === libPrefs.filter);
  });
  document.querySelectorAll("[data-lib-sort]").forEach((b) => {
    b.classList.toggle("active", b.dataset.libSort === libPrefs.sort);
  });
  document.querySelectorAll("[data-lib-dir]").forEach((b) => {
    b.classList.toggle("active", b.dataset.libDir === libPrefs.dir);
  });
  $("#lib-view-icon-grid")?.classList.toggle("hidden", libPrefs.view !== "grid");
  $("#lib-view-icon-list")?.classList.toggle("hidden", libPrefs.view !== "list");
}

function renderLibrary({ animate = true } = {}) {
  const browse = $("#lib-browse");
  if (!browse) return;

  const paint = () => {
    browse.classList.toggle("lib-view-grid", libPrefs.view === "grid");
    browse.classList.toggle("lib-view-list", libPrefs.view === "list");
    syncLibToolbar();

    const items = sortedLibraryItems();
    if (!items.length) {
      browse.innerHTML = `<p class="muted games-filter-empty">Keine Treffer.</p>`;
      return;
    }

        if (libPrefs.view === "list") {
      browse.innerHTML = items
        .map((it) => {
          if (it.kind === "playlist") {
            const pl = it.pl;
            const resolved = resolvePlaylistTracks(pl);
            const n = resolved.length;
            const totalSec = resolved.reduce(
              (s, x) => s + (Number.isFinite(Number(x.track?.duration)) ? Number(x.track.duration) : 0),
              0
            );
            const dur = formatAlbumDuration(totalSec);
            const sub = dur ? `${n} Titel · ${dur}` : `${n} Titel`;
            const pin = pl.pinned
              ? `<span class="pl-pin-inline" title="Angepinnt" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg></span>`
              : "";
            return `<div class="pl-list-row" data-pl-id="${escapeHtml(pl.id)}" data-kind="playlist">
              ${playlistCoverHtml(pl, "pl-list-cover")}
              <div class="pl-list-meta">
                <div class="pl-card-title">${escapeHtml(pl.name)}${pin}</div>
                <div class="pl-card-sub">${sub}</div>
              </div>
              <span class="pl-list-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
              <button type="button" class="pl-list-menu" data-pl-menu="${escapeHtml(pl.id)}" aria-label="Menü">⋮</button>
            </div>`;
          }
          const g = it.game;
          const n = g.tracks?.length || 0;
          const totalSec = (g.tracks || []).reduce(
            (s, t) => s + (Number.isFinite(Number(t.duration)) ? Number(t.duration) : 0),
            0
          );
          const dur = formatAlbumDuration(totalSec);
          const sub = dur ? `Album · ${n} Titel · ${dur}` : `Album · ${n} Titel`;
          return `<div class="pl-list-row" data-game-id="${escapeHtml(g.id)}" data-kind="game">
            <img class="pl-list-cover" src="${escapeHtml(g.cover || PLACEHOLDER)}" alt="" draggable="false">
            <div class="pl-list-meta">
              <div class="pl-card-title">${escapeHtml(g.title)}</div>
              <div class="pl-card-sub">${sub}</div>
            </div>
            <span class="pl-list-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
            <button type="button" class="pl-list-menu" data-menu-game="${escapeHtml(g.id)}" aria-label="Menü">⋮</button>
          </div>`;
        })
        .join("");
    } else {
      browse.innerHTML = items
        .map((it) => {
          if (it.kind === "playlist") {
            const pl = it.pl;
            const resolved = resolvePlaylistTracks(pl);
            const n = resolved.length;
            const totalSec = resolved.reduce(
              (s, x) => s + (Number.isFinite(Number(x.track?.duration)) ? Number(x.track.duration) : 0),
              0
            );
            const dur = formatAlbumDuration(totalSec);
            const sub = dur ? `${n} Titel · ${dur}` : `${n} Titel`;
            return `<div class="pl-card" data-pl-id="${escapeHtml(pl.id)}" data-kind="playlist" role="button" tabindex="0">
              <div class="pl-card-cover-wrap">
                ${renderPlaylistCoverHTML(pl)}
                ${pl.pinned ? `<span class="pl-pin" title="Angepinnt"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg></span>` : ""}
                <span class="pl-card-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
                <div class="card-hover-actions">
                  <button type="button" class="card-hover-menu" data-pl-menu="${escapeHtml(pl.id)}" title="Mehr" aria-label="Mehr">⋮</button>
                  <button type="button" class="card-hover-play" data-play-pl="${escapeHtml(pl.id)}" title="Abspielen" aria-label="Abspielen">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                  </button>
                </div>
              </div>
              <div class="pl-card-title">${escapeHtml(pl.name)}</div>
              <div class="pl-card-sub">${sub}</div>
            </div>`;
          }
          const g = it.game;
          const n = g.tracks?.length || 0;
          const totalSec = (g.tracks || []).reduce(
            (s, t) => s + (Number.isFinite(Number(t.duration)) ? Number(t.duration) : 0),
            0
          );
          const dur = formatAlbumDuration(totalSec);
          const sub = dur ? `Album · ${n} Titel · ${dur}` : `Album · ${n} Titel`;
          return `<div class="pl-card" data-game-id="${escapeHtml(g.id)}" data-kind="game" role="button" tabindex="0">
            <div class="pl-card-cover-wrap">
               <img class="pl-card-cover" src="${escapeHtml(g.cover || PLACEHOLDER)}" alt="" draggable="false">
               <span class="pl-card-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
              <div class="card-hover-actions">
                <button type="button" class="card-hover-menu" data-menu-game="${escapeHtml(g.id)}" title="Mehr" aria-label="Mehr">⋮</button>
                <button type="button" class="card-hover-play" data-play-game="${escapeHtml(g.id)}" title="Alles abspielen" aria-label="Alles abspielen">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </button>
              </div>
            </div>
            <div class="pl-card-title">${escapeHtml(g.title)}</div>
            <div class="pl-card-sub">${sub}</div>
          </div>`;
        })
        .join("");
    }

    browse.querySelectorAll("[data-kind='playlist']").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (el.dataset.suppressClick === "1") {
          delete el.dataset.suppressClick;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.target.closest(".card-hover-actions, [data-pl-menu], .pl-list-menu, .card-hover-play, .card-hover-menu")) return;
        openPlaylistDetail(el.dataset.plId);
      });
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showPlaylistContextMenu(e.clientX, e.clientY, el.dataset.plId);
      });
      // long-press → context menu (mobile)
      let lpTimer = null, lpMoved = false;
      el.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse") return;
        if (e.target.closest("button, .card-hover-actions")) return;
        lpMoved = false;
        const x = e.clientX, y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          el.dataset.suppressClick = "1";
          armClickSuppress?.(600);
          showPlaylistContextMenu(x, y, el.dataset.plId);
        }, 480);
      }, { passive: true });
      el.addEventListener("pointermove", (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      }, { passive: true });
      const cancelLp = () => { clearTimeout(lpTimer); lpTimer = null; };
      el.addEventListener("pointerup", cancelLp);
      el.addEventListener("pointercancel", cancelLp);
    });

    browse.querySelectorAll("[data-kind='game']").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest(".card-hover-actions, .pl-list-menu, [data-menu-game], .card-hover-play, .card-hover-menu")) return;
        searchReturn = { type: "library" };
        openGame(el.dataset.gameId);
      });
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const game = LIBRARY.find((g) => g.id === el.dataset.gameId);
        if (!game) return;
        if (isStandaloneSong(game)) {
          showContextMenu(e.clientX, e.clientY, {
            game,
            track: game.tracks[0],
            fromQueue: false,
          });
        } else {
          showContextMenu(e.clientX, e.clientY, { game, album: true });
        }
      });
      // long-press
      let lpTimer = null, lpMoved = false;
      el.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse") return;
        if (e.target.closest("button, .card-hover-actions")) return;
        lpMoved = false;
        const x = e.clientX, y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          const game = LIBRARY.find((g) => g.id === el.dataset.gameId);
          if (!game) return;
          el.dataset.suppressClick = "1";
          armClickSuppress?.(600);
          if (isStandaloneSong(game)) {
            showContextMenu(x, y, {
              game,
              track: game.tracks[0],
              fromQueue: false,
            });
          } else {
            showContextMenu(x, y, { game, album: true });
          }
        }, 480);
      }, { passive: true });
      el.addEventListener("pointermove", (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      }, { passive: true });
      const cancelLp = () => { clearTimeout(lpTimer); lpTimer = null; };
      el.addEventListener("pointerup", cancelLp);
      el.addEventListener("pointercancel", cancelLp);
    });

    browse.querySelectorAll("[data-play-pl]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const pl = getPlaylist(btn.getAttribute("data-play-pl"));
        if (!pl) return;
        const items = resolvePlaylistTracks(pl);
        if (!items.length) {
          showToast?.("Playlist ist leer");
          return;
        }
        unlockMediaElement().catch(() => {});
        state.queue = items.map((it) => ({
          gameId: it.gameId,
          track: it.track,
          insert: null,
        }));
        state.queueIndex = 0;
        state.shuffle = false;
        pl.lastPlayedAt = Date.now();
        saveUserLibrary();
        setPlayingPlaylist(pl.id);
        playCurrent();
        renderQueue();
        updatePlayerUI();
      });
    });
    browse.querySelectorAll("[data-play-game]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const game = LIBRARY.find((x) => x.id === btn.getAttribute("data-play-game"));
        if (!game) return;
        unlockMediaElement().catch(() => {});
        state.queue = (game.tracks || []).map((t) => ({ gameId: game.id, track: t, insert: null }));
        state.queueIndex = 0;
        clearPlayingPlaylist();
        playCurrent();
        renderQueue();
        updatePlayerUI();
      });
    });
    browse.querySelectorAll("[data-pl-menu]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const r = btn.getBoundingClientRect();
        showPlaylistContextMenu(r.left, r.bottom + 4, btn.getAttribute("data-pl-menu"));
      });
    });
    browse.querySelectorAll("[data-menu-game]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const game = LIBRARY.find((x) => x.id === btn.getAttribute("data-menu-game"));
        if (!game) return;
        const r = btn.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, { game, album: true }, btn);
      });
    });

    if (typeof bindPressMinHold === "function") {
      bindPressMinHold(browse);
      markPlayingLibraryCards();
    }
  };

  if (animate) {
    if (libNavLocked) {
      paint();
      return;
    }
    libNavLocked = true;
    browse.classList.remove("is-entering");
    browse.classList.add("is-leaving");
    const go = () => {
      browse.classList.remove("is-leaving");
      paint();
      browse.classList.add("is-entering");
      setTimeout(() => {
        browse.classList.remove("is-entering");
        libNavLocked = false;
      }, 400);
    };
    setTimeout(go, 180);
  } else {
    paint();
  }

  bindAllScrollFades();
}

function resolvePlaylistTracks(pl) {
  const items = [];
  for (const ref of pl.tracks || []) {
    const g = LIBRARY.find((x) => x.id === ref.gameId);
    const t = g?.tracks?.find((x) => x.id === ref.trackId);
    if (g && t) items.push({ gameId: g.id, game: g, track: t });
  }
  return items;
}

/** True if this track has an internal loop point (X-count loops make sense). */
function trackSupportsXLoops(track) {
  if (!track) return false;
  // Explicit games.json flag wins (from DEV scan / hand-authored)
  const xl = track.xLoops;
  if (xl === false || xl === 0 || xl === "false" || xl === "0") return false;
  if (xl === true || xl === 1 || xl === "true" || xl === "1") return true;
  if (track.LoopFromStoE) return true;
  if (Number.isFinite(Number(track.loopStart)) && Number(track.loopStart) > 0) return true;
  if (track.loopFlag === true || track.loopFlag === 1) return true;
  // Already-decoded BFSTM: use file loop meta from cache (no full re-decode)
  const path = String(track.file || track.url || track.src || "").toLowerCase();
  if (/\.(bfstm|bcstm)(\?|$)/.test(path) && typeof decodeCacheGet === "function") {
    try {
      const url =
        typeof getTrackUrl === "function" ? getTrackUrl(track) : track.file || track.url || "";
      const hit = decodeCacheGet(url);
      if (hit) return !!(hit.loopFlag && hit.loopStartSample > 0);
    } catch (_) {}
  }
  // Unscanned BFSTM with no flag → not X-loopable until games.json says so
  return false;
}

/** Live current queue item: also use decoded loop state when known. */
function currentTrackSupportsXLoops() {
  const item = state.queue[state.queueIndex];
  const track = item?.track;
  if (trackSupportsXLoops(track)) return true;
  if (!useMediaEl && (loopStartSample > 0 || forceFullLoop)) return true;
  if (useMediaEl && ((typeof mediaLoopStart === "number" && mediaLoopStart > 0) || mediaForceFullLoop)) {
    return true;
  }
  return false;
}

function getPlaylistTrackLoops(pl, gameId, trackId) {
  const ref = (pl.tracks || []).find(
    (t) => t.gameId === gameId && t.trackId === trackId
  );
  if (!ref || ref.loops === undefined || ref.loops === null || ref.loops === "") {
    return null; // use settings default
  }
  const n = Number(ref.loops);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(99, Math.max(0, Math.floor(n))); // 0 = play once, no re-loop
}

function setPlaylistTrackLoops(pl, gameId, trackId, value) {
  if (!pl) return;
  const ref = (pl.tracks || []).find(
    (t) => t.gameId === gameId && t.trackId === trackId
  );
  if (!ref) return;
  if (value == null || value === "") {
    delete ref.loops;
  } else {
    ref.loops = clampInt(value, 0, 99, 0); // 0 allowed
  }
  pl.updatedAt = Date.now();
}

/** Effective X-count when starting a track (playlist override or settings). */
function resolveLoopsForQueueItem(item) {
  const fallback = Number(settings.loopTimes) || DEFAULT_SETTINGS.loopTimes;
  if (!item || !state.playingPlaylistId) return fallback;
  const pl = getPlaylist(state.playingPlaylistId);
  if (!pl?.useTrackLoops) return fallback;
  const n = getPlaylistTrackLoops(pl, item.gameId, item.track?.id);
  return n != null ? n : fallback;
}

function openPlaylistDetail(id) {
  const pl = getPlaylist(id);
  if (!pl) return;

  // Leaving library list → remember scroll
  if ($("#tab-playlists")?.classList.contains("active") && !gameDetail?.classList.contains("active")) {
    saveListScroll("library");
  }

  const items = resolvePlaylistTracks(pl);

  const wasAlreadyOpen =
    !!gameDetail &&
    !gameDetail.classList.contains("hidden") &&
    gameDetail.classList.contains("active");
  const prevPlId = state.currentPlaylist?.id || null;
  // playlist→playlist, album→playlist, etc. (same panel)
  const switchingDetail = wasAlreadyOpen && prevPlId !== id;

  state.currentPlaylist = pl;
  state.currentGame = null;
  clearGameNavStack();

  // show detail panel (same shell as album)
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  tabGames?.classList.remove("active");
  tabPlaylists?.classList.remove("active");
  gameDetail.classList.remove("hidden");
  gameDetail.classList.add("active");
  gameDetail.classList.add("is-playlist-detail");

  if (switchingDetail) {
    gameDetail.classList.remove("game-detail-enter");
    gameDetail.classList.add("is-album-swapping");
    gameDetail.style.pointerEvents = "none";
  } else {
    gameDetail.classList.remove("is-album-swapping");
    gameDetail.style.pointerEvents = "";
  }

  // Header
  const coverSrc = playlistCoverSrc(pl);
  const coverUrl = Array.isArray(coverSrc) ? coverSrc[0] || PLACEHOLDER : coverSrc || PLACEHOLDER;
  const coverEl = $("#game-cover");
  if (coverEl) coverEl.src = coverUrl;

  const titleEl = $("#game-title");
  if (titleEl) {
    titleEl.dataset.full = pl.name || "Playlist";
    titleEl.dataset.short = pl.name || "Playlist";
    titleEl.textContent = pl.name || "Playlist";
    titleEl.contentEditable = "false";
    titleEl.classList.remove("pl-title-editing");
    titleEl.style.outline = "";
  }

  // Hide album-only controls
  const libBtn = $("#album-lib-btn");
  if (libBtn) libBtn.style.display = "none";
  const composerEl = $("#game-composer");
  if (composerEl) composerEl.style.display = "none";
  const labelEl = document.querySelector(".game-label");
  if (labelEl) labelEl.textContent = "Playlist";

  // Header cover (mosaic-aware)
  const coverHost = $("#game-cover");
  if (coverHost) applyCoverToEl(coverHost, pl);
  setDetailHeroBg(playlistCoverSrc(pl));

  // Clean any leftover edit chrome state
  document.body.classList.remove("pl-editing");
  document.querySelectorAll(".pl-cover-edit-hit").forEach((n) => n.remove());

  // ── + Songs (create FIRST) ──
  let addSongsChip = document.getElementById("pl-add-songs-chip");
  if (!addSongsChip) {
    addSongsChip = document.createElement("button");
    addSongsChip.type = "button";
    addSongsChip.id = "pl-add-songs-chip";
    addSongsChip.className = "circle-btn";
    addSongsChip.title = "Songs hinzufügen";
    addSongsChip.setAttribute("aria-label", "Songs hinzufügen");
    addSongsChip.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>`;
  }
  addSongsChip.classList.remove("hidden");
  addSongsChip.onclick = () => {
    if (plEdit.active) exitPlaylistEditMode(true);
    searchReturn = { type: "playlist", playlistId: pl.id, stayInSearch: true };
    sessionQuickAddId = pl.id;
    window.__forcePlaylistSelectId = pl.id; // always add into THIS playlist
    openGlobalSearch(true);
    const input = $("#global-search-input");
    if (input) {
      try {
        input.focus({ preventScroll: true });
      } catch (_) {
        input.focus();
      }
    }
  };

  // ── Edit chrome (create SECOND) ──
  let editChrome = document.getElementById("pl-edit-chrome");
  if (!editChrome) {
    editChrome = document.createElement("div");
    editChrome.id = "pl-edit-chrome";
    editChrome.className = "pl-edit-chrome";
    editChrome.innerHTML = `
      <button type="button" id="pl-edit-btn" class="circle-btn" title="Bearbeiten" aria-label="Bearbeiten">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"/></svg>
      </button>
      <span id="pl-edit-mode-icon" class="pl-edit-mode-icon hidden" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"/></svg>
      </span>
      <button type="button" id="pl-edit-cancel" class="circle-btn pl-edit-cancel hidden" title="Abbrechen" aria-label="Abbrechen">
        <span style="color:#ff6b6b;font-size:20px;line-height:1;font-weight:700">×</span>
      </button>
      <button type="button" id="pl-edit-save" class="circle-btn pl-edit-save hidden" title="Fertig">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
      </button>
    `;
  }
  editChrome.classList.remove("hidden");
  // openGame hides these — always restore when opening a playlist
  $("#pl-edit-chrome")?.classList.remove("hidden");
  $("#pl-edit-btn")?.classList.remove("hidden");
  $("#pl-edit-cancel")?.classList.add("hidden");
  $("#pl-edit-save")?.classList.add("hidden");
  $("#pl-edit-mode-icon")?.classList.add("hidden");
  // Favorites can edit tracks / loops (name+cover still blocked in meta modal)

  // ── + / edit between shuffle and ⋯ ──
  const albumMenu = $("#album-menu-btn");
  const bar = albumMenu?.parentElement;
  if (bar && albumMenu) {
    bar.insertBefore(addSongsChip, albumMenu);
    bar.insertBefore(editChrome, albumMenu);
  }
  document.getElementById("pl-left-actions")?.remove();

  // Clean any leftover edit chrome state
  document.body.classList.remove("pl-editing");
  document.querySelectorAll(".pl-cover-edit-hit").forEach((n) => n.remove());


  const totalSec = items.reduce(
    (s, it) => s + (Number.isFinite(Number(it.track.duration)) ? Number(it.track.duration) : 0),
    0
  );
  const countEl = $("#game-track-count");
  if (countEl) {
    const dur = formatAlbumDuration(totalSec);
    countEl.textContent = dur
      ? `${items.length} Titel · ${dur}`
      : `${items.length} Titel`;
  }

  // Track list — larger rows with cover + game name
  if (!trackListEl) return;
    trackListEl.classList.add("is-playlist");
  trackListEl.innerHTML = items
    .map((it, i) => {
      const t = it.track;
      const g = it.game;
      const dur =
        Number.isFinite(Number(t.duration)) && Number(t.duration) > 0
          ? formatTime(Number(t.duration))
          : "–:––";
      const gameLabel = g.title || g.short || "";
      return `
    <div class="track-row" data-track-id="${escapeHtml(t.id)}" data-game-id="${escapeHtml(g.id)}" data-index="${i}">
      <span class="track-num">
        <span class="num">${i + 1}</span>
        <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <span class="hover-play" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        </span>
      </span>
      <img class="pl-track-cover" src="${escapeHtml(trackCoverUrl(g, t))}" alt="" draggable="false">
      <div class="track-meta">
        <span class="track-name">${escapeHtml(t.title)}</span>
        <span class="track-sub">${escapeHtml(((s) => (s && s !== "undefined" && s !== t.title ? s : ""))(t.album || t.albumTitle || trackAlbumLabelFs(g, t) || gameLabel || ""))}</span>
      </div>
      <span class="track-duration" data-track-id="${escapeHtml(t.id)}">${dur}</span>
      <button type="button" class="track-fav-btn" data-fav-track="${escapeHtml(t.id)}" data-game-id="${escapeHtml(g.id)}" aria-label="Zur Playlist">
        ${isTrackInAnyPlaylist(g.id, t.id) ? FAV_CHECK_SVG : FAV_PLUS_SVG}
      </button>
      <span class="track-actions" data-action="menu">⋮</span>
    </div>`;
    })
    .join("");

  if (!items.length) {
    trackListEl.innerHTML = `
      <div class="pl-empty">
        <p class="muted">Keine Songs in dieser Playlist.</p>
        <button type="button" class="primary-btn" id="pl-add-songs-btn">Songs hinzufügen</button>
      </div>`;
    $("#pl-add-songs-btn")?.addEventListener("click", () => {
      searchReturn = { type: "playlist", playlistId: pl.id, stayInSearch: true };
      sessionQuickAddId = pl.id;
      window.__forcePlaylistSelectId = pl.id;
      openGlobalSearch(true);
      const input = $("#global-search-input");
      if (input) {
        try {
          input.focus({ preventScroll: true });
        } catch (_) {
          input.focus();
        }
      }
    });
  }

  // + buttons
  trackListEl.querySelectorAll(".track-fav-btn").forEach((btn) => {
    const gameId = btn.dataset.gameId;
    const trackId = btn.dataset.favTrack;
    paintFavButton(btn, isTrackInAnyPlaylist(gameId, trackId));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleTrackPlusClick(gameId, trackId);
    });
  });

  // row interactions
  trackListEl.querySelectorAll(".track-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button, input, label, .pl-edit-drag, .q-drag, .pl-track-loops")) return;
      if (row.dataset.suppressClick === "1") {
        delete row.dataset.suppressClick;
        return;
      }
      // ⋮ menu — same as game album track list
      if (e.target.closest(".track-actions, [data-action='menu']")) {
        e.preventDefault();
        e.stopPropagation();
        const idx = +row.dataset.index;
        const it = items[idx];
        if (!it) return;
        const btn = e.target.closest(".track-actions, [data-action='menu']");
        const rect = btn.getBoundingClientRect();
        showContextMenu(
          rect.left,
          rect.bottom + 4,
          {
            game: it.game,
            track: it.track,
            fromPlaylistId: pl.id,
            fromQueue: false,
          },
          btn
        );
        return;
      }
      const idx = +row.dataset.index;
      const it = items[idx];
      if (!it) return;
      playFromPlaylist(pl, items, idx);
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const it = items[+row.dataset.index];
      if (!it) return;
      showContextMenu(e.clientX, e.clientY, {
        game: it.game,
        track: it.track,
        fromPlaylistId: pl.id,
        fromQueue: false,
      });
    });
    // long-press menu (mobile)
    let lpTimer = null, lpMoved = false;
    row.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse") return;
      if (e.target.closest("button, input, label, .pl-edit-drag, .q-drag")) return;
      lpMoved = false;
      const x = e.clientX, y = e.clientY;
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (lpMoved) return;
        const it = items[+row.dataset.index];
        if (!it) return;
        row.dataset.suppressClick = "1";
        armClickSuppress?.(600);
        showContextMenu(x, y, {
          game: it.game,
          track: it.track,
          fromPlaylistId: pl.id,
          fromQueue: false,
        });
      }, 480);
    }, { passive: true });
    row.addEventListener("pointermove", (e) => {
      if (!lpTimer) return;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
        lpMoved = true;
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    }, { passive: true });
    const cancelLp = () => { clearTimeout(lpTimer); lpTimer = null; };
    row.addEventListener("pointerup", cancelLp);
    row.addEventListener("pointercancel", cancelLp);
  });

  // Show current playing row EQ immediately
  const curId = getCurrentTrackId?.();
  if (curId && typeof markPlayingTrack === "function") markPlayingTrack(curId);

  // Play all / shuffle
  const playAllBtn = $("#play-all-btn");
  if (playAllBtn) {
    playAllBtn.onclick = () => {
      if (!items.length) return;
      unlockMediaElement().catch(() => {});
      unshuffledQueue = null;
      state.queue = items.map((it) => ({
        gameId: it.gameId,
        track: it.track,
        insert: null,
      }));
      state.queueIndex = 0;
      state.shuffle = false;
      if (state.loopMode === "count") {
        state.loopsRemaining = resolveLoopsForQueueItem(state.queue[state.queueIndex]);
      } else {
        state.loopsRemaining = 0;
      }
      pl.lastPlayedAt = Date.now();
      saveUserLibrary();
      setPlayingPlaylist(pl.id);
      playCurrent();
      renderQueue();
      updatePlayerUI();
    };
  }

  const shuffleAllBtn = $("#shuffle-all-btn");
  if (shuffleAllBtn) {
    shuffleAllBtn.onclick = () => {
      if (!items.length) return;
      unlockMediaElement().catch(() => {});
      const tracks = pl?.tracks || [];
      const q = items.map((it, i) => ({
        gameId: it.gameId,
        track: it.track,
        insert: null,
        linkId: tracks[i]?.linkId || null,
      }));
      unshuffledQueue = cloneQueue(q);
      state.queue = applyShuffleAnchors(pl, q);
      state.queueIndex = 0;
      state.shuffle = true;
      if (state.loopMode === "count") {
        state.loopsRemaining = resolveLoopsForQueueItem(state.queue[state.queueIndex]);
      } else {
        state.loopsRemaining = 0;
      }
      pl.lastPlayedAt = Date.now();
      saveUserLibrary();
      setPlayingPlaylist(pl.id);
      playCurrent();
      renderQueue();
      updatePlayerUI();
    };
  }

   // Per-track X-loops toggle (playlist only)
  let plLoopsBtn = document.getElementById("pl-loops-btn");
  if (!plLoopsBtn) {
    plLoopsBtn = document.createElement("button");
    plLoopsBtn.type = "button";
    plLoopsBtn.id = "pl-loops-btn";
    plLoopsBtn.className = "circle-btn pl-loops-btn";
    plLoopsBtn.title = "Song-Loops (X)";
    plLoopsBtn.setAttribute("aria-label", "Song-Loops");
    plLoopsBtn.innerHTML = `
      <svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
        <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
      </svg>
      <span class="loop-badge pl-loops-btn-badge">×</span>`;
  }
  plLoopsBtn.classList.toggle("is-active", !!pl.useTrackLoops);
  plLoopsBtn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    pl.useTrackLoops = !pl.useTrackLoops;
    pl.updatedAt = Date.now();
    saveUserLibrary();
    plLoopsBtn.classList.toggle("is-active", !!pl.useTrackLoops);
    // On or off: if this playlist is driving count-mode, refresh remaining now
    if (state.loopMode === "count" && state.playingPlaylistId === pl.id) {
      state.loopsRemaining = resolveLoopsForQueueItem(state.queue[state.queueIndex]);
      updatePlayerUI();
    }
  };
  const shuffleBtn = $("#shuffle-all-btn");
  const actions = document.querySelector(".game-play-actions");
  if (actions && shuffleBtn && plLoopsBtn.parentElement !== actions) {
    actions.insertBefore(plLoopsBtn, shuffleBtn.nextSibling);
  }
  plLoopsBtn.classList.remove("hidden");

  // Album menu → pin playlist
  const albumBtn = $("#album-menu-btn");
  if (albumBtn) {
    albumBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const r = albumBtn.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 6, { playlist: pl, album: false }, albumBtn);
    };
  }

  setupGameTrackSearch();
  bindTrackListFade();
  bindAllScrollFades?.();
  const currentId = getCurrentTrackId();
  if (currentId) markPlayingTrack(currentId);

    // Playlist / detail → detail: fade content in without uncovering the list
  if (switchingDetail && gameDetail) {
    gameDetail.style.pointerEvents = "";
    gameDetail.classList.remove("game-detail-enter");
    void gameDetail.offsetWidth;
    gameDetail.classList.remove("is-album-swapping");
    gameDetail.classList.add("game-detail-enter");
    const stop = () => gameDetail.classList.remove("game-detail-enter");
    gameDetail.addEventListener("animationend", stop, { once: true });
    setTimeout(stop, 420);
  }
}

function refreshOpenPlaylistDetail({ flashTrackId = null, flashType = null } = {}) {
  if (!state.currentPlaylist) return;
  const pl = getPlaylist(state.currentPlaylist.id);
  if (!pl) return;
  state.currentPlaylist = pl;

  // Re-open detail UI but keep scroll
  const scroller = $("#track-list-scroll");
  const y = scroller?.scrollTop ?? 0;
  openPlaylistDetail(pl.id);
  requestAnimationFrame(() => {
    if (scroller) scroller.scrollTop = y;
    if (flashTrackId && flashType) {
      const row = trackListEl?.querySelector(
        `.track-row[data-track-id="${CSS.escape(flashTrackId)}"]`
      );
      if (!row) return;
      row.classList.remove("pl-flash-add", "pl-flash-remove");
      void row.offsetWidth;
      row.classList.add(flashType === "add" ? "pl-flash-add" : "pl-flash-remove");
      if (flashType === "remove") {
        row.addEventListener(
          "animationend",
          () => {
            // list already refreshed by openPlaylistDetail; no-op if gone
          },
          { once: true }
        );
      }
    }
  });
}

function playFromPlaylist(pl, items, index) {
  unlockMediaElement().catch(() => {});
  const tracks = pl?.tracks || [];
  const queueItems = items.map((it, i) => ({
    gameId: it.gameId,
    track: it.track,
    insert: null,
    linkId: tracks[i]?.linkId || null,
  }));
  unshuffledQueue = cloneQueue(queueItems);

  if (state.shuffle) {
    const units = groupQueueByLink(queueItems);
    let startUnit = 0;
    let offset = 0;
    for (let u = 0; u < units.length; u++) {
      if (offset + units[u].length > index) {
        startUnit = u;
        break;
      }
      offset += units[u].length;
    }
    const playUnit = units[startUnit];
    const pinStart =
      pl?.shuffleAnchorStart && playlistAnchorMatchesEdge(pl, pl.shuffleAnchorStart, "start")
        ? units[0]
        : null;
    const pinEnd =
      pl?.shuffleAnchorEnd && playlistAnchorMatchesEdge(pl, pl.shuffleAnchorEnd, "end")
        ? units[units.length - 1]
        : null;
    const rest = units.filter(
      (u) => u !== playUnit && u !== pinStart && u !== pinEnd
    );
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    const out = [];
    // If user started on the pinned-start unit, play it first (still "at start")
    if (pinStart && playUnit !== pinStart) out.push(...pinStart);
    out.push(...playUnit);
    for (const u of rest) out.push(...u);
    if (pinEnd && playUnit !== pinEnd) out.push(...pinEnd);
    state.queue = out;
    state.queueIndex = 0;
  } else {
    unshuffledQueue = null;
    state.queue = queueItems;
    state.queueIndex = Math.max(0, index);
  }

  if (state.loopMode === "count") state.loopsRemaining = settings.loopTimes;
  else state.loopsRemaining = 0;

  if (pl) {
    pl.lastPlayedAt = Date.now();
    saveUserLibrary();
    setPlayingPlaylist(pl.id);
  }
  playCurrent();
  renderQueue();
  updatePlayerUI();
}

function showPlaylistContextMenu(x, y, plId, anchorEl = null) {
  const pl = getPlaylist(plId);
  if (!pl) return;
  showContextMenu(x, y, { playlist: pl, album: false }, anchorEl);
}

function playlistQueueItems(pl) {
  return resolvePlaylistTracks(pl).map((it) => ({
    gameId: it.gameId,
    track: it.track,
    insert: null,
  }));
}

function addPlaylistPlayNext(pl) {
  let items = stripQueueDupesForIncoming(playlistQueueItems(pl));
  if (!items.length) {
    renderQueue();
    return;
  }
  if (state.queueIndex < 0 || !state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
  } else {
    state.queue.splice(state.queueIndex + 1, 0, ...items);
  }
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue.push(...items.map((x) => ({ ...x })));
  }
  renderQueue();
  updatePlayerUI();
}

function addPlaylistToEnd(pl) {
  let items = stripQueueDupesForIncoming(playlistQueueItems(pl));
  if (!items.length) {
    renderQueue();
    return;
  }
  if (!state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
  } else {
    state.queue.push(...items);
  }
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue.push(...items.map((x) => ({ ...x })));
  }
  renderQueue();
  updatePlayerUI();
}

function shufflePlaylistIntoQueue(pl) {
  const tracks = pl?.tracks || [];
  let items = playlistQueueItems(pl).map((it, i) => ({
    ...it,
    linkId: tracks[i]?.linkId || null,
  }));
  if (!items.length) return;
  items = applyShuffleAnchors(pl, items);
  // Insert as-is (already shuffled / unit-shuffled) after current
  if (state.queueIndex < 0 || !state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
  } else {
    state.queue.splice(state.queueIndex + 1, 0, ...items);
  }
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue = cloneQueue(state.queue);
  }
  renderQueue();
  updatePlayerUI();
}

function openDeletePlaylistConfirm(plId) {
  const pl = getPlaylist(plId);
  if (!pl || pl.id === FAVORITES_ID || pl.pinLocked) {
    showToast?.("Diese Playlist kann nicht gelöscht werden");
    return;
  }
  const overlay = $("#confirm-overlay");
  const title = $("#confirm-title");
  const body = overlay?.querySelector(".confirm-text");
  const ok = $("#confirm-ok");
  const cancel = $("#confirm-cancel");
  if (title) title.textContent = "Playlist löschen?";
  if (body) body.textContent = `Willst du wirklich „${pl.name}“ löschen?`;
  if (ok) ok.textContent = "Löschen";
  openConfirmOverlay();

  const cleanup = () => {
    closeConfirmOverlay(() => {
      if (ok) ok.textContent = "Leeren";
      if (title) title.textContent = "Warteschlange leeren?";
      if (body) {
        body.textContent =
          "Alle Songs werden entfernt und die Wiedergabe gestoppt.";
      }
      ok?.removeEventListener("click", onOk);
      cancel?.removeEventListener("click", onCancel);
    });
  };

  const onOk = () => {
    const wasPlayingPl = state.playingPlaylistId === plId;
    userLib.playlists = userLib.playlists.filter((p) => p.id !== plId);
    saveUserLibrary();
    cleanup();

    // Stop audio + reset play button, progress, kawarp, media session
    if (wasPlayingPl) {
      resetPlayerToIdle();
    }

    if (state.currentPlaylist?.id === plId) {
      state.currentPlaylist = null;
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active", "is-playlist-detail");
      clearDetailHeroBg();
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-playlists")?.classList.add("active");
    }
    renderLibrary({ animate: true });
    showToast?.("Playlist gelöscht");
    ok?.removeEventListener("click", onOk);
    cancel?.removeEventListener("click", onCancel);
  };
  const onCancel = () => {
    cleanup();
    ok?.removeEventListener("click", onOk);
    cancel?.removeEventListener("click", onCancel);
  };
  ok?.addEventListener("click", onOk);
  cancel?.addEventListener("click", onCancel);
}

function openClearPlaylistLoopsConfirm(plId) {
  const pl = getPlaylist(plId);
  if (!pl) return;

  const overlay = $("#confirm-overlay");
  const title = $("#confirm-title");
  const body = overlay?.querySelector(".confirm-text");
  const ok = $("#confirm-ok");
  const cancel = $("#confirm-cancel");
  if (!overlay || !ok) return;

  if (title) title.textContent = "Song-Loops löschen?";
  if (body) {
    body.textContent = `Willst du wirklich alle Song-Loops in „${pl.name}“ zurücksetzen?`;
  }
  ok.textContent = "Zurücksetzen";

  openConfirmOverlay();

  const cleanup = () => {
    closeConfirmOverlay(() => {
      ok.textContent = "Leeren";
      if (title) title.textContent = "Warteschlange leeren?";
      if (body) {
        body.textContent =
          "Alle Songs werden entfernt und die Wiedergabe gestoppt.";
      }
      ok.removeEventListener("click", onOk);
      cancel?.removeEventListener("click", onCancel);
      overlay.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
    });
  };

  const onOk = () => {
    const live = getPlaylist(plId);
    if (live) {
      for (const ref of live.tracks || []) delete ref.loops;
      live.updatedAt = Date.now();
      saveUserLibrary();
      // Stay in edit mode — rebuild rows so inputs bind again
      if (plEdit.active && state.currentPlaylist?.id === plId) {
        state.currentPlaylist = live;
        renderPlaylistEditUI();
      }
      showToast?.("Alle Song-Loops gelöscht");
    }
    cleanup();
  };

  const onCancel = () => cleanup();
  const onBackdrop = (e) => {
    if (e.target === overlay) cleanup();
  };
  // Capture phase so ESC hits this before other handlers
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
  };

  ok.addEventListener("click", onOk);
  cancel?.addEventListener("click", onCancel);
  overlay.addEventListener("click", onBackdrop);
  document.addEventListener("keydown", onKey, true);
}

/** Add all tracks of an album or playlist into chosen playlists (reuse add-to-pl UI). */
let addCollectionTarget = null; // { type: "album"|"playlist", game?, playlist? }

function openAddCollectionToPlaylistMenu(target) {
  addCollectionTarget = target;
  // Preselect nothing; on Done, push every track into selected playlists
  addToPlTarget = { gameId: "__collection__", trackId: "__collection__" };
  addToPlSelected = new Set();
  if (window.__forcePlaylistSelectId) {
    addToPlSelected.add(window.__forcePlaylistSelectId);
  }
  const search = $("#add-to-pl-search");
  if (search) search.value = "";
  const title = $("#add-to-pl-title");
  if (title) {
    title.textContent =
      target.type === "playlist"
        ? "Playlist zu Playlist hinzufügen"
        : target.type === "tracks"
          ? target.title || "Auswahl zu Playlist hinzufügen"
          : "Album zu Playlist hinzufügen";
  }
  renderAddToPlList();
  const ov = document.getElementById("add-to-pl-overlay");
  if (ov?.parentElement !== document.body) document.body.appendChild(ov);
  closeAllPopovers();
  ov?.classList.remove("hidden");
  ov?.setAttribute("aria-hidden", "false");
}

let plEdit = {
  active: false,
  snapshot: null, // { name, coverMode, coverSrc, tracks: [...] }
  multi: false,
  selected: null, // Set of "gameId::trackId"
  selectOrder: [], // first selected = link anchor
};

function trackKey(gameId, trackId) {
  return `${gameId}::${trackId}`;
}

function newLinkId() {
  return `lnk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function getTrackLinkId(pl, index) {
  const ref = pl?.tracks?.[index];
  return ref?.linkId || null;
}

function indicesForLinkId(pl, linkId) {
  if (!pl?.tracks || !linkId) return [];
  const out = [];
  (pl.tracks || []).forEach((ref, i) => {
    if (ref.linkId === linkId) out.push(i);
  });
  return out;
}

/** Toggle multi-select key and keep first-selected order for linking. */
function togglePlEditSelect(key) {
  if (!plEdit.selected) plEdit.selected = new Set();
  if (!plEdit.selectOrder) plEdit.selectOrder = [];
  if (plEdit.selected.has(key)) {
    plEdit.selected.delete(key);
    plEdit.selectOrder = plEdit.selectOrder.filter((k) => k !== key);
  } else {
    plEdit.selected.add(key);
    plEdit.selectOrder.push(key);
  }
}

function clearPlEditSelection() {
  plEdit.selected = new Set();
  plEdit.selectOrder = [];
}

/** Cluster selected tracks around the first selected (anchor). */
function linkSelectedPlaylistTracks(pl) {
  if (!pl?.tracks?.length || (plEdit.selected?.size || 0) < 2) return false;
  const keys = plEdit.selectOrder?.length
    ? plEdit.selectOrder.filter((k) => plEdit.selected.has(k))
    : [...plEdit.selected];
  if (keys.length < 2) return false;

  const keyToIndex = new Map();
  (pl.tracks || []).forEach((ref, i) => {
    keyToIndex.set(trackKey(ref.gameId, ref.trackId), i);
  });

  const anchorKey = keys[0];
  const anchorIdx = keyToIndex.get(anchorKey);
  if (anchorIdx == null) return false;

  const selectedIdx = keys
    .map((k) => keyToIndex.get(k))
    .filter((i) => i != null)
    .sort((a, b) => a - b);
  if (selectedIdx.length < 2) return false;

  const above = selectedIdx.filter((i) => i < anchorIdx).sort((a, b) => a - b);
  const below = selectedIdx.filter((i) => i > anchorIdx).sort((a, b) => a - b);

  const movingSet = new Set(selectedIdx);
  const kept = [];
  const picked = selectedIdx.map((i) => pl.tracks[i]);
  const pickByOld = new Map(selectedIdx.map((i, n) => [i, picked[n]]));

  (pl.tracks || []).forEach((ref, i) => {
    if (!movingSet.has(i)) kept.push({ ref, old: i });
  });

  const ordered = [
    ...above.map((i) => pickByOld.get(i)),
    pickByOld.get(anchorIdx),
    ...below.map((i) => pickByOld.get(i)),
  ].filter(Boolean);

  // Insert cluster where anchor used to sit among non-selected
  let insertAt = 0;
  for (const k of kept) {
    if (k.old < anchorIdx) insertAt++;
    else break;
  }

  const lid = newLinkId();
  ordered.forEach((ref) => {
    ref.linkId = lid;
  });

  const next = [
    ...kept.slice(0, insertAt).map((k) => k.ref),
    ...ordered,
    ...kept.slice(insertAt).map((k) => k.ref),
  ];
  pl.tracks = next;
  pl.updatedAt = Date.now();
  refreshPlaylistShuffleAnchors(pl);
  return true;
}

function unlinkSelectedPlaylistTracks(pl) {
  if (!pl?.tracks || !plEdit.selected?.size) return false;
  let changed = false;
  for (const ref of pl.tracks) {
    const k = trackKey(ref.gameId, ref.trackId);
    if (plEdit.selected.has(k) && ref.linkId) {
      delete ref.linkId;
      changed = true;
    }
  }
  if (changed) {
    pl.updatedAt = Date.now();
    refreshPlaylistShuffleAnchors(pl);
  }
  return changed;
}

function selectionHasLinks(pl) {
  if (!pl?.tracks || !plEdit.selected?.size) return false;
  return (pl.tracks || []).some(
    (ref) => plEdit.selected.has(trackKey(ref.gameId, ref.trackId)) && ref.linkId
  );
}

/** Edge unit of a playlist: first or last song, or whole link if that edge is linked. */
function playlistEdgeUnit(pl, edge /* "start" | "end" */) {
  const tracks = pl?.tracks || [];
  if (!tracks.length) return null;
  const idx = edge === "start" ? 0 : tracks.length - 1;
  const ref = tracks[idx];
  if (!ref) return null;
  if (ref.linkId) {
    const indices = indicesForLinkId(pl, ref.linkId);
    return {
      kind: "link",
      linkId: ref.linkId,
      indices,
      keys: indices.map((i) => trackKey(tracks[i].gameId, tracks[i].trackId)),
    };
  }
  return {
    kind: "track",
    gameId: ref.gameId,
    trackId: ref.trackId,
    indices: [idx],
    keys: [trackKey(ref.gameId, ref.trackId)],
  };
}

function anchorsEqual(a, b) {
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === "link") return a.linkId === b.linkId;
  return a.gameId === b.gameId && a.trackId === b.trackId;
}

function playlistAnchorMatchesEdge(pl, anchor, edge) {
  if (!anchor) return false;
  const edgeUnit = playlistEdgeUnit(pl, edge);
  if (!edgeUnit) return false;
  return anchorsEqual(anchor, edgeUnit);
}

/** Clear start/end pins that no longer sit at the edge (after drag / link / delete). */
function refreshPlaylistShuffleAnchors(pl) {
  if (!pl) return false;
  let changed = false;

  for (const edge of ["start", "end"]) {
    const key = edge === "start" ? "shuffleAnchorStart" : "shuffleAnchorEnd";
    const anchor = pl[key];
    if (!anchor) continue;

    const edgeUnit = playlistEdgeUnit(pl, edge);
    if (!edgeUnit) {
      pl[key] = null;
      changed = true;
      continue;
    }

    // Still exact match (track↔track or link↔link)
    if (anchorsEqual(anchor, edgeUnit)) continue;

    // Track pin + song still at edge, but edge is now a link → upgrade to link pin
    if (anchor.kind === "track") {
      const k = trackKey(anchor.gameId, anchor.trackId);
      if (edgeUnit.keys.includes(k) && edgeUnit.kind === "link") {
        pl[key] = { kind: "link", linkId: edgeUnit.linkId };
        changed = true;
        continue;
      }
    }

    // Link pin dissolved / moved off edge → drop
    // (optional: if edge is a single track that was in the link, leave cleared)
    pl[key] = null;
    changed = true;
  }

  if (changed) pl.updatedAt = Date.now();
  return changed;
}

function togglePlaylistShuffleAnchor(pl, edge /* "start" | "end" */) {
  if (!pl) return false;
  const unit = playlistEdgeUnit(pl, edge);
  if (!unit) return false;
  const key = edge === "start" ? "shuffleAnchorStart" : "shuffleAnchorEnd";
  const next =
    unit.kind === "link"
      ? { kind: "link", linkId: unit.linkId }
      : { kind: "track", gameId: unit.gameId, trackId: unit.trackId };
  if (anchorsEqual(pl[key], next)) {
    pl[key] = null;
  } else {
    pl[key] = next;
  }
  pl.updatedAt = Date.now();
  return true;
}

function trackIsInPlaylistEdge(pl, gameId, trackId, edge) {
  const unit = playlistEdgeUnit(pl, edge);
  if (!unit) return false;
  return unit.keys.includes(trackKey(gameId, trackId));
}

/** Apply start/end anchors when building a shuffled queue from a playlist. */
function applyShuffleAnchors(pl, queueItems) {
  if (!pl || !queueItems?.length) return queueItems;
  const tracks = pl.tracks || [];
  const stamped = queueItems.map((it, i) => ({
    ...it,
    linkId: it.linkId ?? tracks[i]?.linkId ?? null,
  }));
  let units = groupQueueByLink(stamped);
  let head = [];
  let tail = [];

  if (pl.shuffleAnchorStart && playlistAnchorMatchesEdge(pl, pl.shuffleAnchorStart, "start")) {
    head = units[0] || [];
    units = units.slice(1);
  }
  if (pl.shuffleAnchorEnd && playlistAnchorMatchesEdge(pl, pl.shuffleAnchorEnd, "end")) {
    if (units.length) {
      tail = units[units.length - 1];
      units = units.slice(0, -1);
    }
  }
  return [...head, ...shuffleUnits(units), ...tail];
}

/** Shuffle array of units (each unit is a non-empty array of queue items). */
function shuffleUnits(units) {
  const u = units.slice();
  for (let i = u.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [u[i], u[j]] = [u[j], u[i]];
  }
  return u.flat();
}

/** Group consecutive queue items that share the same linkId. */
function groupQueueByLink(queue) {
  const units = [];
  let i = 0;
  const q = queue || [];
  while (i < q.length) {
    const lid = q[i]?.linkId || null;
    if (!lid) {
      units.push([q[i]]);
      i++;
      continue;
    }
    const group = [q[i]];
    i++;
    while (i < q.length && q[i]?.linkId === lid) {
      group.push(q[i]);
      i++;
    }
    units.push(group);
  }
  return units;
}

/** Build shuffle units from playlist track list (linked groups stay together). */
function playlistShuffleUnits(pl, queueItems) {
  const tracks = pl?.tracks || [];
  const units = [];
  let i = 0;
  while (i < queueItems.length) {
    const lid = tracks[i]?.linkId;
    if (!lid) {
      units.push([queueItems[i]]);
      i++;
      continue;
    }
    const group = [];
    while (i < queueItems.length && tracks[i]?.linkId === lid) {
      group.push(queueItems[i]);
      i++;
    }
    units.push(group);
  }
  return units;
}

function bindPlaylistEditChrome() {
  // Delegation: button is created later inside openPlaylistDetail
  if (document.body.dataset.plEditBound === "1") return;
  document.body.dataset.plEditBound = "1";

  document.addEventListener("click", (e) => {
    const editBtn = e.target.closest("#pl-edit-btn");
    if (editBtn) {
      e.preventDefault();
      e.stopPropagation();
      enterPlaylistEditMode();
      return;
    }
    const cancelBtn = e.target.closest("#pl-edit-cancel");
    if (cancelBtn) {
      e.preventDefault();
      e.stopPropagation();
      exitPlaylistEditMode(true);
      return;
    }
    const saveBtn = e.target.closest("#pl-edit-save");
    if (saveBtn) {
      e.preventDefault();
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (pl) {
        pl.updatedAt = Date.now();
        saveUserLibrary();
      }
      exitPlaylistEditMode(false);
    }
  });
}

function enterPlaylistEditMode() {
  const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
  if (!pl) return;
  plEdit.active = true;
  clearPlEditSelection();
  plEdit.multi = false;
  document.getElementById("pl-multi-btn")?.classList.remove("is-active");
  // Snap-hide secondary multi chips (no chip-out flash on enter)
  ["pl-multi-select-all", "pl-multi-add-pl", "pl-multi-link", "pl-multi-trash", "pl-multi-loops"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("chip-enter", "chip-out", "is-active", "is-unlink");
    el.classList.add("hidden");
  });
  plEdit.snapshot = {
    name: pl.name,
    coverMode: pl.coverMode,
    coverSrc: pl.coverSrc,
    tracks: structuredClone(pl.tracks || []),
  };
  document.body.classList.add("pl-editing");

  // Phone/edit: keep header OPEN so the playlist name stays visible
  // and put cancel/save under the title (see CSS body.pl-editing rules).
  const sticky = document.querySelector(".game-sticky-top");
  if (sticky && sticky.classList.contains("is-collapsed")) {
    toggleGameHeaderCollapse(false);
  }

  $("#pl-edit-btn")?.classList.add("hidden");
  $("#pl-add-songs-chip")?.classList.add("hidden");
  $("#pl-edit-mode-icon")?.classList.add("hidden");

  const popIn = (el) => {
    if (!el) return;
    el.classList.remove("hidden");
    el.classList.remove("chip-enter");
    void el.offsetWidth;
    el.classList.add("chip-enter");
    const done = () => {
      el.classList.remove("chip-enter");
      el.removeEventListener("animationend", done);
    };
    el.addEventListener("animationend", done);
    setTimeout(done, 320);
  };
  popIn(document.getElementById("pl-edit-cancel"));
  popIn(document.getElementById("pl-edit-save"));

  // Put edit chrome exactly where play / shuffle / ⋯ live
  const actions = document.querySelector(".game-play-actions");
  const chrome = document.getElementById("pl-edit-chrome");
  if (actions && chrome) {
    actions.appendChild(chrome);
    chrome.classList.remove("hidden");
  }
  // hide leftover host from older builds
  document.getElementById("pl-edit-by-cover")?.classList.add("hidden");

  // Cover hit via wrapper so it always tracks size (img + mosaic)
  document.querySelectorAll(".pl-cover-edit-hit, .pl-cover-hit-wrap").forEach((n) => {
    if (n.classList.contains("pl-cover-hit-wrap")) {
      const img = n.querySelector("#game-cover, .game-cover-lg, .pl-cover-mosaic");
      if (img && n.parentNode) n.parentNode.insertBefore(img, n);
    }
    if (n.classList.contains("pl-cover-edit-hit")) n.remove();
  });
  // unwrap leftover empty wraps
  document.querySelectorAll(".pl-cover-hit-wrap").forEach((n) => {
    if (!n.querySelector("#game-cover") && n.parentNode) {
      while (n.firstChild) n.parentNode.insertBefore(n.firstChild, n);
      n.remove();
    }
  });

  if (typeof bindPressMinHold === "function") {
    ["pl-edit-save", "pl-edit-cancel", "pl-multi-btn", "pl-multi-select-all", "pl-multi-add-pl", "pl-multi-link", "pl-clear-loops-btn", "pl-multi-trash"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) delete el.dataset.pressBound;
    });
    bindPressMinHold(document.getElementById("pl-edit-chrome") || document);
  }

  let coverEl = document.getElementById("game-cover");
  if (pl.id !== FAVORITES_ID && coverEl) {
    // Measure BEFORE wrapping so size doesn’t jump
    const rect = coverEl.getBoundingClientRect();
    let wrap = coverEl.closest(".pl-cover-hit-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "pl-cover-hit-wrap";
      // Lock current visual size for one frame, then release to CSS transitions
      if (rect.width > 0 && rect.height > 0) {
        wrap.style.width = `${rect.width}px`;
        wrap.style.height = `${rect.height}px`;
      }
      coverEl.parentNode.insertBefore(wrap, coverEl);
      wrap.appendChild(coverEl);
      requestAnimationFrame(() => {
        wrap.style.width = "";
        wrap.style.height = "";
      });
    }
    coverEl.classList.add("pl-cover-editable");
    coverEl.querySelectorAll("img").forEach((img) => {
      img.style.pointerEvents = "none";
    });
    // Remove old hit if re-entering
    wrap.querySelectorAll(".pl-cover-edit-hit").forEach((n) => n.remove());
    const hit = document.createElement("button");
    hit.type = "button";
    hit.className = "pl-cover-edit-hit";
    hit.title = "Name & Cover";
    hit.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"/></svg>`;
    // Start invisible → fade in (avoids snap flash)
    hit.style.opacity = "0";
    hit.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPlaylistEditMetaModal(pl);
    });
    wrap.appendChild(hit);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        hit.style.opacity = "";
      });
    });
  }

  ensureMultiSelectChrome();
  // multi wrap must be visible
  document.getElementById("pl-multi-wrap")?.classList.remove("hidden");
  document.getElementById("pl-multi-wrap")?.classList.remove("hidden");
  document.getElementById("pl-multi-btn")?.classList.remove("hidden");
  document.getElementById("pl-clear-loops-btn")?.classList.remove("hidden");
  const multiBtn = document.getElementById("pl-multi-btn");
  if (multiBtn) {
    multiBtn.classList.remove("chip-enter");
    void multiBtn.offsetWidth;
    multiBtn.classList.add("chip-enter");
  }
  // trash / select-all / add-pl stay hidden until multi is turned on
  renderPlaylistEditUI();
}

function exitPlaylistEditMode(discard) {
  const wasActive = !!plEdit.active;
  const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
  if (discard && pl && plEdit.snapshot) {
    pl.name = plEdit.snapshot.name;
    pl.coverMode = plEdit.snapshot.coverMode;
    pl.coverSrc = plEdit.snapshot.coverSrc;
    pl.tracks = plEdit.snapshot.tracks;
    saveUserLibrary();
  }
  plEdit.active = false;
  plEdit.snapshot = null;
  plEdit.multi = false;

  // Toast for every cancel / save exit (only if edit was actually open)
  if (wasActive) {
    if (discard) {
      showToast?.("Bearbeitung abgebrochen");
    } else {
      showToast?.({
        title: pl?.name || "Playlist",
        sub: "Änderungen gespeichert",
        cover: pl && typeof playlistThumbUrl === "function" ? playlistThumbUrl(pl) : undefined,
      });
    }
  }
  document.body.classList.remove("pl-editing");
  trackListEl?.classList.remove("is-editing");
  document.querySelectorAll(".pl-cover-edit-hit").forEach((n) => n.remove());
  document.querySelectorAll(".pl-cover-hit-wrap").forEach((wrap) => {
    const parent = wrap.parentNode;
    if (!parent) return;
    while (wrap.firstChild) parent.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });
  $("#game-cover")?.classList.remove("pl-cover-editable");
  document.getElementById("pl-edit-by-cover")?.classList.add("hidden");
  window.__plPlaceCoverHit = null;
  const titleEl = $("#game-title");
  if (titleEl) {
    titleEl.contentEditable = "false";
    titleEl.classList.remove("pl-title-editing");
    titleEl.removeAttribute("contenteditable");
  }
  $("#pl-edit-mode-icon")?.classList.add("hidden");
  $("#pl-edit-cancel")?.classList.add("hidden");
  $("#pl-edit-save")?.classList.add("hidden");
  $("#pl-multi-wrap")?.classList.add("hidden");
  const editBtn = $("#pl-edit-btn");
  const addChip = $("#pl-add-songs-chip");
  // Only show playlist chrome when we still are on a (non-favorites) playlist.
  // `pl?.id !== FAVORITES_ID` is TRUE when pl is null → that was re-showing + on games.
  if (pl && pl.id !== FAVORITES_ID) {
    editBtn?.classList.remove("hidden");
    addChip?.classList.remove("hidden");
    editBtn?.classList.remove("chip-enter");
    addChip?.classList.remove("chip-enter");
    void editBtn?.offsetWidth;
    editBtn?.classList.add("chip-enter");
    addChip?.classList.add("chip-enter");
  } else {
    editBtn?.classList.add("hidden");
    addChip?.classList.add("hidden");
  }
  // move chrome back into action bar (next to ⋯)
  const albumMenu = $("#album-menu-btn");
  const bar = albumMenu?.parentElement;
  const chrome = document.getElementById("pl-edit-chrome");
  if (bar && albumMenu && chrome) {
    bar.insertBefore(chrome, albumMenu);
    if (addChip) bar.insertBefore(addChip, chrome);
  }
  // soft restore — keep collapse state / scroll, no header jump
  if (pl) {
    const scroller = document.querySelector(".track-list-scroll");
    const y = scroller?.scrollTop ?? 0;
    // re-render normal track list
    state.currentPlaylist = getPlaylist(pl.id) || pl;
    // Rebuild queue from playlist so order/loops match after edit
    if (state.playingPlaylistId === pl.id) {
      const items = resolvePlaylistTracks(pl);
      const curId = state.queue[state.queueIndex]?.track?.id;
      const curGame = state.queue[state.queueIndex]?.gameId;
      state.queue = items.map((it) => ({
        gameId: it.gameId,
        track: it.track,
        insert: null,
      }));
      let idx = state.queue.findIndex(
        (q) => q.track?.id === curId && q.gameId === curGame
      );
      if (idx < 0) idx = 0;
      state.queueIndex = Math.min(idx, Math.max(0, state.queue.length - 1));
      unshuffledQueue = null;
      renderQueue?.();
      updatePlayerUI?.();
    }
    openPlaylistDetail(pl.id);
    requestAnimationFrame(() => {
      const sticky = document.querySelector(".game-sticky-top");
      const sc = document.querySelector(".track-list-scroll") || scroller;
      if (sc) sc.scrollTop = y;
      if (sticky) {
        // Same rule as normal scroll: near top → expanded, scrolled down → collapsed
        const nearTop = (sc?.scrollTop ?? y) <= 8;
        if (nearTop) {
          sticky.classList.remove("is-collapsed");
          const titleEl = $("#game-title");
          if (titleEl) titleEl.textContent = titleEl.dataset.full || titleEl.textContent;
          $("#game-header-toggle")?.setAttribute("aria-expanded", "true");
        } else {
          sticky.classList.add("is-collapsed");
          const titleEl = $("#game-title");
          if (titleEl) titleEl.textContent = titleEl.dataset.short || titleEl.textContent;
          $("#game-header-toggle")?.setAttribute("aria-expanded", "false");
        }
      }
    });
  }
}

function cancelEditIfNeeded() {
  if (plEdit.active) exitPlaylistEditMode(true);
}

function closeSheetOverlay(ov, afterMs = 200) {
  if (!ov || ov.classList.contains("hidden") || ov.classList.contains("is-closing")) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    ov.classList.add("is-closing");
    ov.setAttribute("aria-hidden", "true");
    setTimeout(() => {
      ov.classList.add("hidden");
      ov.classList.remove("is-closing");
      resolve();
    }, afterMs);
  });
}

/** Modal: name + cover mode */
function openPlaylistEditMetaModal(pl) {
  if (pl.id === FAVORITES_ID) return;
  let ov = document.getElementById("pl-meta-overlay");
  if (!ov) {
    ov = document.createElement("div");
    ov.id = "pl-meta-overlay";
    ov.className = "add-to-pl-overlay";
    ov.innerHTML = `
      <div class="add-to-pl-panel" style="max-width:420px">
        <div class="add-to-pl-sticky-top">
          <h3>Playlist bearbeiten</h3>
          <label class="muted" style="display:block;margin:8px 0 4px">Name</label>
          <input id="pl-meta-name" type="text" autocomplete="off" spellcheck="false"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);font:inherit">
          <p class="muted" style="margin:14px 0 8px">Cover</p>
          <div id="pl-meta-modes" style="display:flex;flex-direction:column;gap:8px"></div>
        </div>
        <div class="add-to-pl-sticky-bottom">
          <button type="button" id="pl-meta-cancel" class="confirm-btn confirm-cancel">Abbrechen</button>
          <button type="button" id="pl-meta-save" class="confirm-btn confirm-ok">Fertig</button>
        </div>
      </div>`;
    document.body.appendChild(ov);
  }
  const nameInput = ov.querySelector("#pl-meta-name");
  nameInput.value = pl.name || "";
  const modes = ov.querySelector("#pl-meta-modes");
  const current = pl.coverMode || "auto";
  modes.innerHTML = [
    { id: "auto", label: "Mosaik / Auto" },
    { id: "game", label: "Bestehende Albumcover…" },
    { id: "preset", label: "Preset…" },
  ]
    .map(
      (m) =>
        `<button type="button" class="lib-create-chip pl-meta-mode ${current === m.id ? "active" : ""}" data-mode="${m.id}" style="justify-content:flex-start">${m.label}</button>`
    )
    .join("");

  let pendingMode = pl.coverMode || "auto";
  let pendingSrc = pl.coverSrc;

  function modeLabel() {
    if (pendingMode === "auto") return "Mosaik / Auto";
    if (pendingMode === "game") {
      const g = LIBRARY.find((x) => x.cover === pendingSrc);
      return g ? `Cover: ${g.title}` : "Bestehende Albumcover";
    }
    if (pendingMode === "preset") {
      const name = String(pendingSrc || "").split("/").pop() || "Preset";
      return `Preset: ${name.replace(/\.[^.]+$/, "")}`;
    }
    return "";
  }

  function paintModes() {
    const modes = [
      { id: "auto", label: "Mosaik / Auto" },
      { id: "game", label: "Bestehende Albumcover…" },
      { id: "preset", label: "Preset…" },
    ];
    const preview =
      pendingMode === "auto"
        ? ""
        : pendingSrc
          ? `<div class="pl-meta-preview">${
            pendingMode === "auto"
              ? playlistThumbHtml(pl, "pl-thumb-mosaic")
              : `<img src="${escapeHtml(pendingSrc || playlistThumbUrl(pl))}" alt="">`
          }<span>${escapeHtml(modeLabel())}</span></div>`
          : "";
    modesEl.innerHTML =
      modes
        .map(
          (m) =>
            `<button type="button" class="pl-meta-mode ${pendingMode === m.id ? "is-active" : ""}" data-mode="${m.id}">${m.label}</button>`
        )
        .join("") + preview;

    modesEl.querySelectorAll(".pl-meta-mode").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.mode;
        if (mode === "auto") {
          pendingMode = "auto";
          pendingSrc = null;
          paintModes();
          return;
        }
        if (mode === "game") {
          const pick = await openCoverPickList({
            title: "Bestehende Albumcover wählen",
            items: (() => {
              const out = [];
              const seen = new Set();
              for (const g of LIBRARY) {
                const artistOrAlbum =
                  g.kind === "song"
                    ? (g.album || g.short || g.fullscreenName || "")
                    : (g.short || g.title || g.id || "");
                const gLabel =
                  g.kind === "song"
                    ? [g.title || g.id, artistOrAlbum].filter(Boolean).join(" · ")
                    : (g.short || g.title || g.id || "");
                if (g.cover && !seen.has(g.cover)) {
                  seen.add(g.cover);
                  out.push({ id: g.id, label: gLabel, cover: g.cover });
                }
                for (const tr of g.tracks || []) {
                  if (!tr?.cover || seen.has(tr.cover)) continue;
                  seen.add(tr.cover);
                  const tLabel = tr.title || tr.id || "Track";
                  // songs: track · artist (album field); movies/shows: track · collection
                  const sub =
                    g.kind === "song"
                      ? (g.album || g.short || g.fullscreenName || gLabel)
                      : (g.short || g.title || "");
                  out.push({
                    id: `${g.id}::${tr.id || tLabel}`,
                    label: sub ? `${tLabel} · ${sub}` : tLabel,
                    cover: tr.cover,
                  });
                }
              }
              return out;
            })(),
            searchable: true,
          });
          if (!pick) return;
          pendingMode = "game";
          pendingSrc = pick.cover;
          paintModes();
          return;
        }
        if (mode === "preset") {
          const known = ["FavSongsCover.png"];
          const files = (window.__PLAYLIST_PRESETS || []).filter((f) => !known.includes(f));
          const items = files.map((f) => ({
            id: f,
            label: f.replace(/\.[^.]+$/, ""),
            cover: `Assets/PlaylistCovers/${f}`,
          }));
          if (!items.length) {
            showToast?.("Keine Presets in Assets/PlaylistCovers");
            return;
          }
          const pick = await openCoverPickList({
            title: "Preset wählen",
            items,
            searchable: true,
          });
          if (!pick) return;
          pendingMode = "preset";
          pendingSrc = pick.cover;
          paintModes();
        }
      });
    });
  }
  const modesEl = ov.querySelector("#pl-meta-modes");
  paintModes();
  const close = () => {
    void closeSheetOverlay(ov);
  };
  ov.querySelector("#pl-meta-cancel").onclick = close;
  ov.querySelector("#pl-meta-save").onclick = () => {
    const name = (nameInput.value || "").trim() || pl.name;
    pl.name = name;
    pl.coverMode = pendingMode;
    pl.coverSrc = pendingSrc;
    pl.updatedAt = Date.now();
    saveUserLibrary();
    const t = $("#game-title");
    if (t) t.textContent = pl.name;
    applyCoverToEl(document.getElementById("game-cover"), pl);
    setDetailHeroBg(playlistCoverSrc(pl));
    close();
  };
  ov.onclick = null; // only Abbrechen / Fertig close it
  ov.classList.remove("hidden", "is-closing");
  ov.setAttribute("aria-hidden", "false");
  void ov.offsetWidth;
}

function openCoverPickList({ title, items, searchable }) {
  return new Promise((resolve) => {
    let ov = document.getElementById("pl-cover-pick-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "pl-cover-pick-overlay";
      ov.className = "add-to-pl-overlay";
      ov.innerHTML = `
        <div class="add-to-pl-panel">
          <div class="add-to-pl-sticky-top">
            <h3 id="pl-cover-pick-title"></h3>
            <div class="add-to-pl-search-wrap">
              <input id="pl-cover-pick-search" type="search" placeholder="Suchen…" autocomplete="off">
            </div>
          </div>
          <ul id="pl-cover-pick-list" class="add-to-pl-list"></ul>
          <div class="add-to-pl-sticky-bottom">
            <button type="button" id="pl-cover-pick-cancel" class="confirm-btn confirm-cancel">Abbrechen</button>
          </div>
        </div>`;
      document.body.appendChild(ov);
    }
    ov.querySelector("#pl-cover-pick-title").textContent = title;
    const list = ov.querySelector("#pl-cover-pick-list");
    const search = ov.querySelector("#pl-cover-pick-search");
    search.value = "";
    search.style.display = searchable ? "" : "none";

    const paint = () => {
      const q = (search.value || "").trim().toLowerCase();
      const filtered = items.filter((it) => !q || it.label.toLowerCase().includes(q));
      list.innerHTML = filtered
        .map(
          (it) => `<li>
          <button type="button" class="add-to-pl-item" data-id="${escapeHtml(it.id)}">
            <img src="${escapeHtml(it.cover || PLACEHOLDER)}" alt="">
            <span class="add-to-pl-name">${escapeHtml(it.label)}</span>
          </button>
        </li>`
        )
        .join("");
      list.querySelectorAll(".add-to-pl-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const it = items.find((x) => x.id === btn.dataset.id);
          void closeSheetOverlay(ov).then(() => resolve(it || null));
        });
      });
    };
    paint();
    search.oninput = paint;
    ov.querySelector("#pl-cover-pick-cancel").onclick = () => {
      void closeSheetOverlay(ov).then(() => resolve(null));
    };
    ov.onclick = (e) => {
      if (e.target === ov) {
        void closeSheetOverlay(ov).then(() => resolve(null));
      }
    };
    ov.classList.remove("hidden", "is-closing");
    ov.setAttribute("aria-hidden", "false");
    void ov.offsetWidth;
  });
}

function renderPlaylistEditUI() {
  const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
  if (!pl) return;
  if (!plEdit.selected) plEdit.selected = new Set();

  const items = resolvePlaylistTracks(pl);
  trackListEl.classList.add("is-playlist", "is-editing");
  trackListEl.innerHTML = items
    .map((it, i) => {
      const t = it.track;
      const g = it.game;
      const gameLabel = g.title || g.short || "";
      const dur =
        Number.isFinite(Number(t.duration)) && Number(t.duration) > 0
          ? formatTime(Number(t.duration))
          : "–:––";
      const key = `${g.id}::${t.id}`;
      const sel = plEdit.selected.has(key) ? "is-selected" : "";
      const ref = (pl.tracks || [])[i];
      const linkId = ref?.linkId || null;
      const prevLink = i > 0 ? (pl.tracks || [])[i - 1]?.linkId : null;
      const linkBridge =
        linkId && prevLink && linkId === prevLink
          ? `<span class="pl-link-bridge" aria-hidden="true" title="Verknüpft">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>
            </span>`
          : "";
      const hasLoops = ref && ref.loops !== undefined && ref.loops !== null && ref.loops !== "";
      const loopsVal = hasLoops
        ? String(Math.min(99, Math.max(0, Math.floor(Number(ref.loops)))))
        : "";
      const qItem = state.queue[state.queueIndex];
      const isPlaying =
        qItem?.track?.id === t.id &&
        (!qItem?.gameId || qItem.gameId === g.id);
      const audioOn = isPlaying && state.playing;
      return `
    <div class="track-row ${sel}${isPlaying ? " playing" : ""}${audioOn ? " audio-on" : ""}${linkId ? " is-linked" : ""}" data-track-id="${escapeHtml(t.id)}" data-game-id="${escapeHtml(g.id)}" data-index="${i}" data-key="${escapeHtml(key)}"${linkId ? ` data-link-id="${escapeHtml(linkId)}"` : ""}>
      ${linkBridge}
      <span class="pl-edit-drag q-drag" title="Ziehen" data-drag-handle="1">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 5h2v2H9V5zm0 6h2v2H9v-2zm0 6h2v2H9v-2zm4-12h2v2h-2V5zm0 6h2v2h-2v-2zm0 6h2v2h-2v-2z"/></svg>
      </span>
      <span class="track-num">
        <span class="num">${i + 1}</span>
        <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      </span>
      <img class="pl-track-cover" src="${escapeHtml(trackCoverUrl(g, t))}" alt="" draggable="false">
      <div class="track-meta">
        <span class="track-name">${escapeHtml(t.title)}</span>
        <span class="track-sub">${escapeHtml(((s) => (s && s !== "undefined" && s !== t.title ? s : ""))(t.album || t.albumTitle || trackAlbumLabelFs(g, t) || gameLabel || ""))}</span>
      </div>
      ${
        trackSupportsXLoops(t)
          ? `<label class="pl-track-loops" title="Loops für diesen Song (X-Modus, 0 = einmal)">
        <span class="pl-track-loops-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
          </svg>
          <span class="pl-track-loops-badge">×</span>
        </span>
        <input
          type="number"
          class="settings-number pl-track-loops-input"
          min="0"
          max="99"
          step="1"
          inputmode="numeric"
          placeholder="${settings.loopTimes}"
          value="${loopsVal}"
          data-game-id="${escapeHtml(g.id)}"
          data-track-id="${escapeHtml(t.id)}"
          aria-label="Loops"
        >
      </label>`
          : `<span class="pl-track-loops-spacer" aria-hidden="true"></span>`
      }
      <span class="track-duration">${dur}</span>
      ${
        plEdit.multi
          ? `<button type="button" class="pl-ms-check ${plEdit.selected.has(key) ? "is-selected" : ""}" data-ms="${escapeHtml(key)}" aria-label="Auswählen"></button>`
          : `<button type="button" class="pl-row-trash" data-index="${i}" title="Entfernen" aria-label="Entfernen">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
      </button>`
      }
    </div>`;
    })
    .join("");

  // pop trash ↔ checkboxes
  requestAnimationFrame(() => {
    trackListEl.querySelectorAll(".pl-row-trash, .pl-ms-check").forEach((el) => {
      el.classList.remove("chip-enter");
      void el.offsetWidth;
      el.classList.add("chip-enter");
    });
  });

  trackListEl.querySelectorAll(".pl-ms-check").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const k = btn.getAttribute("data-ms");
      togglePlEditSelect(k);
      btn.classList.toggle("is-selected", plEdit.selected.has(k));
      btn.closest(".track-row")?.classList.toggle("is-selected", plEdit.selected.has(k));
      syncMultiTrash();
    });
  });

  trackListEl.querySelectorAll(".pl-row-trash").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = +btn.dataset.index;
      pl.tracks.splice(idx, 1);
      pl.updatedAt = Date.now();
      saveUserLibrary();
      renderPlaylistEditUI();
      resyncQueueAfterPlaylistChange(pl.id);
    });
  });

  trackListEl.querySelectorAll(".pl-track-loops-input").forEach((inp) => {
    const commit = () => {
      // Always resolve current playlist — stale `pl` after clear broke writes
      const live =
        (state.currentPlaylist && getPlaylist(state.currentPlaylist.id)) || pl;
      if (!live) return;

      const gameId = inp.dataset.gameId;
      const trackId = inp.dataset.trackId;
      const raw = String(inp.value || "").replace(/[^\d]/g, "").slice(0, 2);

      if (!raw) {
        inp.value = "";
        setPlaylistTrackLoops(live, gameId, trackId, null);
        saveUserLibrary();
        return;
      }
      const n = clampInt(raw, 0, 99, settings.loopTimes);
      inp.value = String(n);
      setPlaylistTrackLoops(live, gameId, trackId, n);
      // Keep playlist-level X-loops enabled when user sets a value
      if (!live.useTrackLoops) {
        live.useTrackLoops = true;
        document.getElementById("pl-loops-btn")?.classList.add("is-active");
      }
      live.updatedAt = Date.now();
      saveUserLibrary();
    };
    inp.addEventListener("click", (e) => e.stopPropagation());
    inp.addEventListener("pointerdown", (e) => e.stopPropagation());
    inp.addEventListener("change", commit);
    inp.addEventListener("blur", commit);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
        inp.blur();
      }
    });
  });

  // Row body: multi → toggle select; else → play
  trackListEl.querySelectorAll(".track-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button, input, label, .pl-edit-drag, .q-drag, .pl-track-loops")) {
        return;
      }
      if (row.dataset.suppressClick === "1") {
        delete row.dataset.suppressClick;
        return;
      }
      const key = row.dataset.key;
      if (plEdit.multi) {
        togglePlEditSelect(key);
        row.classList.toggle("is-selected", plEdit.selected.has(key));
        row.querySelector(".pl-ms-check")?.classList.toggle(
          "is-selected",
          plEdit.selected.has(key)
        );
        syncMultiTrash();
        return;
      }
      const idx = +row.dataset.index;
      const it = items[idx];
      if (!it) return;
      playFromPlaylist(pl, items, idx);
    });
  });

  // Keep playing indicator / EQ in sync after re-render
  const curId = typeof getCurrentTrackId === "function" ? getCurrentTrackId() : null;
  if (curId && typeof markPlayingTrack === "function") markPlayingTrack(curId);

  bindPlaylistTrackDrag(pl);
  ensureMultiSelectChrome();
  syncMultiTrash();
}

function ensureMultiSelectChrome() {
  let ms = document.getElementById("pl-multi-wrap");
  if (!ms) {
    ms = document.createElement("div");
    ms.id = "pl-multi-wrap";
    ms.className = "pl-multi-wrap";
    ms.innerHTML = `
      <button type="button" id="pl-clear-loops-btn" class="circle-btn pl-clear-loops-btn" title="Alle Song-Loops zurücksetzen" aria-label="Alle Song-Loops zurücksetzen">
        <span class="pl-track-loops-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>
          <span class="pl-track-loops-badge pl-clear-loops-x">×</span>
        </span>
      </button>
      <button type="button" id="pl-multi-btn" class="circle-btn" title="Mehrfachauswahl" aria-label="Mehrfachauswahl">
        <img src="Assets/Common/multiselect.svg" alt="" width="18" height="18" class="pl-ms-icon" draggable="false">
      </button>
      <button type="button" id="pl-multi-select-all" class="circle-btn hidden" title="Alle auswählen" aria-label="Alle auswählen">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5h2v2H3V5zm4 0h14v2H7V5zM3 11h2v2H3v-2zm4 0h14v2H7v-2zM3 17h2v2H3v-2zm4 0h14v2H7v-2z"/></svg>
      </button>
      <label id="pl-multi-loops" class="pl-track-loops pl-multi-loops hidden" title="Loops für Auswahl">
        <span class="pl-track-loops-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>
          <span class="pl-track-loops-badge">×</span>
        </span>
        <input type="number" id="pl-multi-loops-input" class="settings-number pl-track-loops-input" min="0" max="99" step="1" inputmode="numeric" placeholder="0–99" aria-label="Loops für Auswahl">
      </label>
      <button type="button" id="pl-multi-link" class="circle-btn hidden" title="Songs verknüpfen" aria-label="Songs verknüpfen">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>
      </button>
      <button type="button" id="pl-multi-trash" class="circle-btn pl-edit-cancel hidden" title="Auswahl löschen" aria-label="Auswahl löschen">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
      </button>
      <button type="button" id="pl-multi-add-pl" class="circle-btn hidden" title="Auswahl zu Playlist" aria-label="Auswahl zu Playlist">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
      </button>`;
    const chrome = document.getElementById("pl-edit-chrome");
    chrome?.appendChild(ms);

    document.getElementById("pl-clear-loops-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl) return;
      openClearPlaylistLoopsConfirm(pl.id);
    });
    document.getElementById("pl-multi-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      plEdit.multi = !plEdit.multi;
      if (!plEdit.multi) clearPlEditSelection();
      document.getElementById("pl-multi-btn")?.classList.toggle("is-active", plEdit.multi);
      renderPlaylistEditUI();
      syncMultiTrash();
    });

    document.getElementById("pl-multi-trash")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl || !plEdit.selected?.size) return;
      pl.tracks = (pl.tracks || []).filter(
        (ref) => !plEdit.selected.has(`${ref.gameId}::${ref.trackId}`)
      );
      pl.updatedAt = Date.now();
      saveUserLibrary();
      clearPlEditSelection();
      renderPlaylistEditUI();
      syncMultiTrash();
      resyncQueueAfterPlaylistChange(pl.id);
    });

    document.getElementById("pl-multi-select-all")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl || !plEdit.multi) return;
      const allKeys = (pl.tracks || []).map((r) => `${r.gameId}::${r.trackId}`);
      const allSelected =
        allKeys.length > 0 && allKeys.every((k) => plEdit.selected?.has(k));
      if (allSelected) {
        clearPlEditSelection();
      } else {
        plEdit.selected = new Set(allKeys);
        plEdit.selectOrder = allKeys.slice();
      }
      renderPlaylistEditUI();
      syncMultiTrash();
    });

    document.getElementById("pl-multi-add-pl")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl || (plEdit.selected?.size || 0) < 1) return;
      const tracks = [...plEdit.selected].map((key) => {
        const [gameId, trackId] = key.split("::");
        return { gameId, trackId };
      });
      openAddCollectionToPlaylistMenu({
        type: "tracks",
        tracks,
        title: "Auswahl zu Playlist hinzufügen",
      });
    });

    document.getElementById("pl-multi-link")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl || !plEdit.multi) return;
      const hasLinks = selectionHasLinks(pl);
      if (hasLinks) {
        if (unlinkSelectedPlaylistTracks(pl)) {
          saveUserLibrary();
          showToast?.("Verknüpfung entfernt");
          renderPlaylistEditUI();
          syncMultiTrash();
        }
        return;
      }
      if ((plEdit.selected?.size || 0) < 2) {
        showToast?.("Mindestens 2 Songs auswählen");
        return;
      }
      if (linkSelectedPlaylistTracks(pl)) {
        saveUserLibrary();
        showToast?.("Songs verknüpft");
        renderPlaylistEditUI();
        syncMultiTrash();
      }
    });

    const bulk = document.getElementById("pl-multi-loops-input");
    const commitBulk = () => {
      const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
      if (!pl || !plEdit.selected?.size) return;
      const raw = String(bulk.value || "").replace(/[^\d]/g, "").slice(0, 2);
      if (raw === "") return;
      const n = clampInt(raw, 0, 99, 0);
      bulk.value = String(n);
            for (const key of plEdit.selected) {
        const [gameId, trackId] = key.split("::");
        const g = LIBRARY.find((x) => x.id === gameId);
        const t = g?.tracks?.find((x) => x.id === trackId);
        if (!trackSupportsXLoops(t)) continue;
        setPlaylistTrackLoops(pl, gameId, trackId, n);
      }
      saveUserLibrary();
      renderPlaylistEditUI();
    };
    bulk?.addEventListener("click", (e) => e.stopPropagation());
    bulk?.addEventListener("change", commitBulk);
    bulk?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitBulk();
        bulk.blur();
      }
    });
  }
  ms.classList.remove("hidden");
  // openGame may have left these with .hidden — always clear when entering edit
  document.getElementById("pl-multi-btn")?.classList.remove("hidden");
  document.getElementById("pl-clear-loops-btn")?.classList.remove("hidden");
  document.getElementById("pl-multi-btn")?.classList.toggle("is-active", !!plEdit.multi);
  syncMultiTrash();
  // Re-bind press (created after first global bindPressMinHold)
  if (typeof bindPressMinHold === "function") {
    [
      "pl-multi-btn",
      "pl-multi-select-all",
      "pl-multi-add-pl",
      "pl-multi-link",
      "pl-multi-trash",
      "pl-clear-loops-btn",
      "pl-edit-save",
      "pl-edit-cancel",
      "pl-edit-btn",
      "pl-add-songs-chip",
      "pl-loops-btn",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (el) delete el.dataset.pressBound;
    });
    bindPressMinHold(document.getElementById("pl-edit-chrome") || document);
    bindPressMinHold(ms);
  }
}
function popChip(el) {
  if (!el) return;
  el.classList.remove("hidden", "chip-out");
  el.classList.remove("chip-enter");
  void el.offsetWidth;
  el.classList.add("chip-enter");
}

function hideChip(el) {
  if (!el || el.classList.contains("hidden")) return;
  el.classList.remove("chip-enter");
  el.classList.add("chip-out");
  const done = () => {
    el.classList.add("hidden");
    el.classList.remove("chip-out");
    el.removeEventListener("animationend", done);
  };
  el.addEventListener("animationend", done);
  // fallback if animationend doesn’t fire
  setTimeout(done, 280);
}

function syncMultiTrash() {
  const trash = document.getElementById("pl-multi-trash");
  const loopsWrap = document.getElementById("pl-multi-loops");
  const selectAll = document.getElementById("pl-multi-select-all");
  const addPl = document.getElementById("pl-multi-add-pl");
  const linkBtn = document.getElementById("pl-multi-link");
  const n = plEdit.selected?.size || 0;
  const show = !!(plEdit.multi && n > 0);
  const showSelectAll = !!plEdit.multi;
  const showAdd = !!(plEdit.multi && n >= 1);
  const pl = state.currentPlaylist && getPlaylist(state.currentPlaylist.id);
  const hasLinks = selectionHasLinks(pl);
  const showLink = !!(plEdit.multi && (hasLinks || n >= 2));

  if (showSelectAll) {
    if (selectAll?.classList.contains("hidden")) popChip(selectAll);
    const total = pl?.tracks?.length || 0;
    const allOn = total > 0 && n >= total;
    if (selectAll) {
      selectAll.title = allOn ? "Auswahl aufheben" : "Alle auswählen";
      selectAll.setAttribute("aria-label", selectAll.title);
      selectAll.classList.toggle("is-active", allOn);
    }
  } else if (selectAll && !selectAll.classList.contains("hidden")) {
    selectAll.classList.remove("is-active");
    hideChip(selectAll);
  }

  if (show) {
    if (trash?.classList.contains("hidden")) popChip(trash);
    if (loopsWrap?.classList.contains("hidden")) popChip(loopsWrap);
  } else {
    if (trash && !trash.classList.contains("hidden")) hideChip(trash);
    if (loopsWrap && !loopsWrap.classList.contains("hidden")) hideChip(loopsWrap);
  }

  if (showAdd) {
    if (addPl?.classList.contains("hidden")) popChip(addPl);
  } else if (addPl && !addPl.classList.contains("hidden")) {
    hideChip(addPl);
  }

  if (showLink) {
    if (linkBtn?.classList.contains("hidden")) popChip(linkBtn);
    if (linkBtn) {
      linkBtn.classList.toggle("is-unlink", hasLinks);
      linkBtn.title = hasLinks ? "Verknüpfung lösen" : "Songs verknüpfen";
      linkBtn.setAttribute("aria-label", linkBtn.title);
    }
  } else if (linkBtn && !linkBtn.classList.contains("hidden")) {
    linkBtn.classList.remove("is-unlink");
    hideChip(linkBtn);
  }
}

/** Queue-like pointer drag with ghost + drop gap */
function bindPlaylistTrackDrag(pl) {
  const list = trackListEl;
  const scroller = document.querySelector(".track-list-scroll") || list;
  if (!list) return;

  let dragIndices = [];
  let dragFrom = -1;
  let ghost = null;
  let dropIndex = -1;
  let lastDropIndex = -2;
  let lastY = 0;
  let scrollRaf = null;
  let slotEl = null;

  function selectedIndices() {
    if (!plEdit.multi || !plEdit.selected?.size) return [];
    return [...list.querySelectorAll(".track-row")]
      .map((r) => (plEdit.selected.has(r.dataset.key) ? +r.dataset.index : -1))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
  }

  function ensureSlot() {
    if (slotEl && slotEl.isConnected) return slotEl;
    slotEl = document.createElement("div");
    slotEl.className = "queue-drop-slot";
    slotEl.setAttribute("aria-hidden", "true");
    return slotEl;
  }

  function removeSlot() {
    if (slotEl?.parentNode) slotEl.parentNode.removeChild(slotEl);
    slotEl = null;
  }

  function stopAutoScroll() {
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = null;
    }
  }

  function startAutoScroll() {
    stopAutoScroll();
    const tick = () => {
      if (dragFrom < 0) {
        stopAutoScroll();
        return;
      }
      const r = scroller.getBoundingClientRect();
      const edge = 56;
      let d = 0;
      if (lastY < r.top + edge) d = -12;
      else if (lastY > r.bottom - edge) d = 12;
      if (d) {
        scroller.scrollTop += d;
        placeSlot(computeDropIndex(lastY));
      }
      scrollRaf = requestAnimationFrame(tick);
    };
    scrollRaf = requestAnimationFrame(tick);
  }

  function computeDropIndex(clientY) {
    const rows = [...list.querySelectorAll(".track-row:not(.dragging)")];
    if (!rows.length) return 0;
    let idx = +rows[rows.length - 1].dataset.index + 1;
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        idx = +row.dataset.index;
        break;
      }
    }
    const scope = list._plLinkScope;
    if (scope) {
      idx = Math.max(scope.min, Math.min(scope.max, idx));
    }
    return idx;
  }

  function placeSlot(insertBeforeIndex) {
    // identical guard to queue → no flicker
    if (insertBeforeIndex === lastDropIndex) return;

    const min = Math.min(...dragIndices);
    const max = Math.max(...dragIndices);
    if (insertBeforeIndex >= min && insertBeforeIndex <= max + 1) {
      removeSlot();
      dropIndex = insertBeforeIndex;
      lastDropIndex = insertBeforeIndex;
      return;
    }

    lastDropIndex = insertBeforeIndex;
    dropIndex = insertBeforeIndex;

    const slot = ensureSlot();
    slot.classList.add("active");

    const rows = [...list.querySelectorAll(".track-row:not(.dragging)")];
    let anchor = null;
    for (const row of rows) {
      if (+row.dataset.index >= insertBeforeIndex) {
        anchor = row;
        break;
      }
    }
    const next = anchor || null;
    // already in the right place → zero DOM writes
    if (slot.parentNode === list && slot.nextSibling === next) return;

    if (next) list.insertBefore(slot, next);
    else list.appendChild(slot);
  }

  function onMove(e) {
    if (dragFrom < 0) return;
    lastY = e.clientY;
    if (ghost) {
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
    }
    placeSlot(computeDropIndex(e.clientY));
  }

  function onUp() {
    if (dragFrom < 0) {
      document.querySelectorAll(".queue-drag-ghost").forEach((g) => g.remove());
      return;
    }
    const froms = [...dragIndices].sort((a, b) => a - b);
    let to = dropIndex;
    document.querySelectorAll(".queue-drag-ghost").forEach((g) => g.remove());
    ghost = null;
    stopAutoScroll();
    removeSlot();
    list.querySelectorAll(".track-row").forEach((r) =>
      r.classList.remove("dragging", "is-drag-dimmed")
    );
    list._plLinkScope = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    dragFrom = -1;
    dragIndices = [];
    lastDropIndex = -2;

    if (to < 0) return;
    const moving = froms.map((i) => pl.tracks[i]);
    for (let i = froms.length - 1; i >= 0; i--) pl.tracks.splice(froms[i], 1);
    const removedBefore = froms.filter((i) => i < to).length;
    to = Math.max(0, to - removedBefore);
    pl.tracks.splice(to, 0, ...moving);
    refreshPlaylistShuffleAnchors(pl);
    saveUserLibrary();
    clearPlEditSelection();
    renderPlaylistEditUI();
    requestAnimationFrame(() => {
      for (let i = 0; i < moving.length; i++) {
        const row = trackListEl?.querySelector(`.track-row[data-index="${to + i}"]`);
        if (!row) continue;
        row.classList.remove("drop-flash");
        void row.offsetWidth;
        row.classList.add("drop-flash");
      }
    });
  }

  list.querySelectorAll(".pl-edit-drag, .track-row .q-drag").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      document.querySelectorAll(".queue-drag-ghost").forEach((g) => g.remove());
      ghost = null;
      e.preventDefault();
      e.stopPropagation();
      const row = handle.closest(".track-row");
      if (!row) return;
      const idx = +row.dataset.index;
      const sel = selectedIndices();
      dragIndices = sel.length && sel.includes(idx) ? sel : [idx];
      const livePl = getPlaylist(pl.id) || pl;
      const lid = livePl.tracks?.[idx]?.linkId;
      let linkScope = null;
      list.querySelectorAll(".track-row").forEach((r) => r.classList.remove("is-drag-dimmed"));
      if (lid) {
        const groupIdx = indicesForLinkId(livePl, lid);
        const groupSet = new Set(groupIdx);
        const allGroupSelected = groupIdx.every((i) => dragIndices.includes(i));
        if (!allGroupSelected) {
          dragIndices = dragIndices.filter((i) => groupSet.has(i));
          if (!dragIndices.length) dragIndices = [idx];
          linkScope = {
            min: Math.min(...groupIdx),
            max: Math.max(...groupIdx) + 1,
          };
          list.querySelectorAll(".track-row").forEach((r) => {
            const i = +r.dataset.index;
            if (!groupSet.has(i)) r.classList.add("is-drag-dimmed");
          });
        }
      }
      list._plLinkScope = linkScope;
      dragFrom = idx;
      dropIndex = idx;
      lastDropIndex = -2;
      lastY = e.clientY;
      dragIndices.forEach((i) => {
        list.querySelector(`.track-row[data-index="${i}"]`)?.classList.add("dragging");
      });

      const t = row.querySelector(".track-name")?.textContent || "";
      const sub = row.querySelector(".track-sub")?.textContent || "";
      const cover = row.querySelector(".pl-track-cover")?.src || PLACEHOLDER;
      const extra = dragIndices.length > 1 ? ` · ${dragIndices.length}` : "";
      ghost = document.createElement("div");
      ghost.className = "queue-drag-ghost";
      ghost.innerHTML = `
        <img src="${cover}" alt="">
        <div class="ghost-meta">
          <div class="ghost-title">${escapeHtml(t)}${extra}</div>
          <div class="ghost-sub">${escapeHtml(sub)}</div>
        </div>`;
      document.body.appendChild(ghost);
      onMove(e);
      startAutoScroll();
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });
}

function openPlaylistCoverPicker(pl) {
  const games = [];
  const seen = new Set();
  for (const ref of pl.tracks || []) {
    if (seen.has(ref.gameId)) continue;
    const g = LIBRARY.find((x) => x.id === ref.gameId);
    if (g?.cover) {
      games.push(g);
      seen.add(ref.gameId);
    }
  }
  // Simple prompt UI — reuse add-to-pl overlay shell or a small custom panel
  const picks = [
    { mode: "auto", label: "Automatisch (Mosaik)", src: null },
    ...games.map((g) => ({ mode: "game", label: g.title, src: g.cover })),
  ];
  // For a quick version without new HTML:
  const choice = window.prompt(
    "Cover: 0 = Auto/Mosaik\n" +
      picks
        .slice(1)
        .map((p, i) => `${i + 1} = ${p.label}`)
        .join("\n"),
    "0"
  );
  const n = Number(choice);
  if (!Number.isFinite(n) || n < 0 || n >= picks.length) return;
  const pick = picks[n];
  pl.coverMode = pick.mode === "auto" ? "auto" : "game";
  pl.coverSrc = pick.src;
  const coverEl = $("#game-cover");
  if (coverEl) {
    const src = playlistCoverSrc(pl);
    coverEl.src = Array.isArray(src) ? src[0] || PLACEHOLDER : src;
  }
}

/** Close every floating menu except optional keep (e.g. "add-to-pl"). */
function closeAllPopovers(except) {
  if (except !== "context" && typeof hideContextMenu === "function") hideContextMenu();
  if (except !== "sleep" && typeof closeSleepPanel === "function") closeSleepPanel();
  if (except !== "loop" && typeof closeLoopMenu === "function") closeLoopMenu();

  if (except !== "gs") {
    const fp = $("#gs-filter-panel");
    const sp = $("#gs-sort-panel");
    if (fp) {
      fp.classList.add("hidden");
      fp.classList.remove("is-closing");
    }
    if (sp) {
      sp.classList.add("hidden");
      sp.classList.remove("is-closing");
    }
  }

  if (except !== "lib-sort") {
    const lp = $("#lib-sort-panel");
    if (lp) {
      lp.classList.add("hidden");
      lp.classList.remove("is-closing");
    }
  }
}

function bindLibraryUI() {
  $("#lib-create-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleLibCreatePanel();
  });

  $("#lib-create-panel")?.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-lib-create]");
    if (!opt) return;
    e.stopPropagation();
    const mode = opt.getAttribute("data-lib-create");
    closeLibCreatePanel();
    if (mode === "new") {
      const pl = createPlaylist();
      if (!pl) return;
      // Always show Playlists filter and jump to the new card
      libPrefs.filter = "playlists";
      syncLibToolbar?.();
      renderLibrary({ animate: true });
      showToast?.(`„${pl.name}“ erstellt`);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const card =
            $(`#lib-browse [data-kind="playlist"][data-pl-id="${CSS.escape(pl.id)}"]`) ||
            $(`#lib-browse [data-pl-id="${CSS.escape(pl.id)}"]`);
          const browse = getLibBrowseEl?.() || $("#lib-browse");
          if (card && browse) {
            card.scrollIntoView({ block: "center", behavior: "smooth" });
            listScrollMemory.library = browse.scrollTop;
          }
        });
      });
    } else if (mode === "import") {
      $("#lib-import-file")?.click();
    }
  });

  $("#lib-import-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await importPlaylistFromFile(file);
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest(".lib-create-wrap")) return;
    closeLibCreatePanel();
  });

  const search = $("#lib-local-search");
  const clear = $("#lib-local-search-clear");
  let libSearchScrollY = null;
  search?.addEventListener("input", () => {
    libPrefs.query = search.value || "";
    clear?.classList.toggle("hidden", !libPrefs.query);
    const browse = $("#lib-browse");
    if (libPrefs.query && libSearchScrollY == null) {
      libSearchScrollY = browse?.scrollTop ?? 0;
    }
    const y = browse?.scrollTop ?? 0;
    renderLibrary({ animate: false });
    requestAnimationFrame(() => {
      if (!browse) return;
      if (!libPrefs.query && libSearchScrollY != null) {
        browse.scrollTop = libSearchScrollY;
        libSearchScrollY = null;
      } else {
        browse.scrollTop = y;
      }
    });
  });
  clear?.addEventListener("click", () => {
    if (search) search.value = "";
    libPrefs.query = "";
    clear.classList.add("hidden");
    renderLibrary({ animate: false });
  });

const sortBtn = $("#lib-sort-btn");
  const sortPanel = $("#lib-sort-panel");

  function closeLibSortPanel() {
    if (!sortPanel || sortPanel.classList.contains("hidden")) return;
    sortPanel.classList.add("is-closing");
    setTimeout(() => {
      sortPanel.classList.add("hidden");
      sortPanel.classList.remove("is-closing");
    }, 180);
  }

  let ignoreViewClickUntil = 0;

  sortBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const open = sortPanel && !sortPanel.classList.contains("hidden");
    if (open) {
      closeLibSortPanel();
    } else {
      closeAllPopovers("lib-sort");
      sortPanel?.classList.remove("hidden", "is-closing");
    }
    // Opening/closing the panel sits over the view button on iPad — block ghost clicks
    ignoreViewClickUntil = performance.now() + 400;
    syncLibToolbar();
  });

  // Panel itself: stop pointer events from falling through to view btn
  sortPanel?.addEventListener(
    "pointerdown",
    (e) => {
      e.stopPropagation();
      ignoreViewClickUntil = performance.now() + 400;
    },
    { passive: true }
  );

  sortPanel?.querySelectorAll("[data-lib-sort]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      ignoreViewClickUntil = performance.now() + 400;
      libPrefs.sort = b.dataset.libSort;
      syncLibToolbar();
      // animate:false avoids layout thrash while panel is open
      renderLibrary({ animate: false });
    });
  });
  sortPanel?.querySelectorAll("[data-lib-dir]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      ignoreViewClickUntil = performance.now() + 400;
      libPrefs.dir = b.dataset.libDir;
      syncLibToolbar();
      renderLibrary({ animate: false });
    });
  });

  $("#lib-view-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    // Ignore only real ghost clicks right after a chip/sort-btn press — not intentional view taps
    if (performance.now() < ignoreViewClickUntil) return;
    // Sort menu open → close it, then still toggle the view
    if (sortPanel && !sortPanel.classList.contains("hidden")) {
      closeLibSortPanel();
    }
    libPrefs.view = libPrefs.view === "grid" ? "list" : "grid";
    syncLibToolbar();
    renderLibrary({ animate: true });
  });

  document.querySelectorAll("[data-lib-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (libPrefs.filter === btn.dataset.libFilter) return;
      if (libNavLocked) return;
      libPrefs.filter = btn.dataset.libFilter;
      syncLibToolbar();
      renderLibrary({ animate: true });
    });
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest("#lib-sort-btn") || e.target.closest("#lib-sort-panel")) return;
    closeLibSortPanel();
  });

  $("#btn-profile")?.addEventListener("click", openProfile);

  document.querySelectorAll('.tab[data-tab="playlists"]').forEach((tab) => {
    tab.addEventListener("click", () => {
      setTimeout(() => renderLibrary({ animate: false }), 0);
    });
  });

  syncLibToolbar();
}

let addToPlTarget = null; // { gameId, trackId }
let addToPlSelected = new Set();

function openAddToPlaylistMenu(gameId, trackId) {
  if (!gameId || !trackId) {
    console.warn("[Noma] openAddToPlaylistMenu: missing ids", gameId, trackId);
    return;
  }
  addToPlTarget = { gameId, trackId };
  addToPlSelected = new Set(
    userLib.playlists
      .filter((p) => isTrackInPlaylist(p.id, gameId, trackId))
      .map((p) => p.id)
  );
  // Always preselect the playlist we came from via +
  if (window.__forcePlaylistSelectId) {
    addToPlSelected.add(window.__forcePlaylistSelectId);
  }
  const search = $("#add-to-pl-search");
  if (search) search.value = "";
  renderAddToPlList();
  bindScrollFadeY(document.querySelector(".add-to-pl-list"));

  const ov = document.getElementById("add-to-pl-overlay");
  if (!ov) {
    console.warn("[Noma] #add-to-pl-overlay missing — put it as a direct child of <body>");
    return;
  }
  // Defensive: if still nested under #fullscreen-player, move to body
  if (ov.parentElement !== document.body) {
    document.body.appendChild(ov);
  }

  closeAllPopovers();
  clearTimeout(_addToPlCloseTimer);
  ov.classList.remove("hidden", "is-closing");
  ov.style.display = "";
  ov.setAttribute("aria-hidden", "false");
  void ov.offsetWidth; // restart open anim
}

let _addToPlCloseTimer = null;
function closeAddToPlMenu() {
  const ov = document.getElementById("add-to-pl-overlay");
  if (!ov || ov.classList.contains("hidden") || ov.classList.contains("is-closing")) {
    addToPlTarget = null;
    addToPlSelected.clear();
    return;
  }
  ov.classList.add("is-closing");
  ov.setAttribute("aria-hidden", "true");
  clearTimeout(_addToPlCloseTimer);
  _addToPlCloseTimer = setTimeout(() => {
    ov.classList.add("hidden");
    ov.classList.remove("is-closing");
    addToPlTarget = null;
    addToPlSelected.clear();
  }, 200);
}

function getAddCollectionTracks() {
  if (!addCollectionTarget) return null;
  if (addCollectionTarget.type === "album" && addCollectionTarget.game) {
    return (addCollectionTarget.game.tracks || []).map((t) => ({
      gameId: addCollectionTarget.game.id,
      trackId: t.id,
    }));
  }
  if (addCollectionTarget.type === "playlist" && addCollectionTarget.playlist) {
    return (addCollectionTarget.playlist.tracks || []).map((r) => ({
      gameId: r.gameId,
      trackId: r.trackId,
    }));
  }
  if (addCollectionTarget.type === "tracks" && Array.isArray(addCollectionTarget.tracks)) {
    return addCollectionTarget.tracks;
  }
  return null;
}

function collectionTracksAllInPlaylist(plId, tracks) {
  if (!tracks?.length) return false;
  return tracks.every((ref) => isTrackInPlaylist(plId, ref.gameId, ref.trackId));
}

function renderAddToPlList() {
  const list = $("#add-to-pl-list");
  if (!list) return;
  const q = ($("#add-to-pl-search")?.value || "").trim().toLowerCase();
  const pinned = userLib.playlists.filter((p) => p.pinned);
  const rest = userLib.playlists.filter((p) => !p.pinned);
  const ordered = [...pinned, ...rest].filter(
    (p) => !q || p.name.toLowerCase().includes(q)
  );

  // Collection mode: lock playlists that already contain every source track
  const colTracks = getAddCollectionTracks();
  const sourcePlId =
    addCollectionTarget?.type === "playlist"
      ? addCollectionTarget.playlist?.id
      : addCollectionTarget?.type === "tracks" && state.currentPlaylist
        ? state.currentPlaylist.id
        : null;

  list.innerHTML = ordered
    .map((pl) => {
      const locked =
        !!colTracks &&
        (pl.id === sourcePlId || collectionTracksAllInPlaylist(pl.id, colTracks));
      if (locked) addToPlSelected.add(pl.id); // show check
      const sel = addToPlSelected.has(pl.id) || locked ? "is-selected" : "";
      const lockCls = locked ? "is-locked" : "";
      const pin = pl.pinned
        ? `<span class="add-to-pl-pin" title="Angepinnt"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg></span>`
        : "";
      return `<li>
        <button type="button" class="add-to-pl-item ${sel} ${lockCls}" data-pl-id="${escapeHtml(pl.id)}" ${locked ? 'aria-disabled="true"' : ""}>
          ${playlistThumbHtml(pl, "add-to-pl-cover")}
          <span class="add-to-pl-name">${escapeHtml(pl.name)}${pin}</span>
          <span class="pl-check"></span>
        </button>
      </li>`;
    })
    .join("");

  list.querySelectorAll(".add-to-pl-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.classList.contains("is-locked")) return;
      const id = btn.dataset.plId;
      if (addToPlSelected.has(id)) addToPlSelected.delete(id);
      else addToPlSelected.add(id);
      btn.classList.toggle("is-selected");
    });
  });
}

function bindAddToPlaylistUI() {
  $("#add-to-pl-cancel")?.addEventListener("click", closeAddToPlMenu);
  $("#add-to-pl-overlay")?.addEventListener("click", (e) => {
    if (e.target.id === "add-to-pl-overlay") closeAddToPlMenu();
  });
  $("#add-to-pl-search")?.addEventListener("input", renderAddToPlList);
  $("#add-to-pl-create")?.addEventListener("click", () => {
    const pl = createPlaylist();
    if (!pl) return;
    addToPlSelected.add(pl.id);
    renderAddToPlList();
    renderLibrary();
  });
    $("#add-to-pl-done")?.addEventListener("click", () => {
    if (!addToPlTarget) return closeAddToPlMenu();
    if (addCollectionTarget) {
      const selected = [...addToPlSelected];
      const tracks = getAddCollectionTracks() || [];
      const sourcePlId =
        addCollectionTarget.type === "playlist"
          ? addCollectionTarget.playlist?.id
          : addCollectionTarget.type === "tracks" && state.currentPlaylist
            ? state.currentPlaylist.id
            : null;

      // Skip locked targets (source playlist / already complete)
      const targets = selected.filter((plId) => {
        if (plId === sourcePlId) return false;
        return !collectionTracksAllInPlaylist(plId, tracks);
      });

      let totalAdded = 0;
      let totalAlready = 0;
      let toastPl = null;

      for (const plId of targets) {
        let added = 0;
        let already = 0;
        for (const ref of tracks) {
          if (isTrackInPlaylist(plId, ref.gameId, ref.trackId)) {
            already += 1;
          } else if (setTrackInPlaylist(plId, ref.gameId, ref.trackId, true)) {
            added += 1;
          }
        }
        totalAdded += added;
        totalAlready += already;
        if (!toastPl && (added > 0 || already > 0)) toastPl = getPlaylist(plId);
      }

      // Count pure “already in locked targets” for toast clarity when nothing selectable
      if (!targets.length && selected.length) {
        totalAlready = tracks.length * selected.length;
        toastPl = getPlaylist(selected[0]);
      }

      addCollectionTarget = null;
      const t = $("#add-to-pl-title");
      if (t) t.textContent = "Zu Playlist hinzufügen";
      closeAddToPlMenu();
      renderLibrary({ animate: false });

      if (plEdit.active && state.currentPlaylist) {
        const cur = getPlaylist(state.currentPlaylist.id);
        if (cur) {
          state.currentPlaylist = cur;
          if (plEdit.snapshot) {
            plEdit.snapshot.tracks = structuredClone
              ? structuredClone(cur.tracks)
              : JSON.parse(JSON.stringify(cur.tracks));
          }
          renderPlaylistEditUI();
          syncMultiTrash();
        }
      } else if (state.currentPlaylist) {
        refreshOpenPlaylistDetail();
      }

      if (typeof showToast === "function") {
        const name = toastPl?.name || "Playlist";
        const cover =
          toastPl && typeof playlistThumbUrl === "function"
            ? playlistThumbUrl(toastPl)
            : undefined;
        let sub;
        if (totalAdded > 0 && totalAlready > 0) {
          sub = `${totalAdded} hinzugefügt · ${totalAlready} bereits enthalten`;
        } else if (totalAdded > 0) {
          sub = `${totalAdded} Song${totalAdded === 1 ? "" : "s"} hinzugefügt`;
        } else if (totalAlready > 0) {
          sub = `${totalAlready} bereits in „${name}“`;
        } else {
          sub = "Keine Änderung";
        }
        showToast({ cover, title: name, sub });
      }
      return;
    }
    const { gameId, trackId } = addToPlTarget;
    for (const pl of userLib.playlists) {
      const want = addToPlSelected.has(pl.id);
      setTrackInPlaylist(pl.id, gameId, trackId, want);
    }

    // When Schnell-Hinzufügen is OFF and user picked exactly one playlist → that becomes
    // the session default for + (does NOT touch settings.quickAddPlaylistId)
    if (!settings.quickAddEnabled && addToPlSelected.size === 1) {
      sessionQuickAddId = [...addToPlSelected][0];
    }

    const game = LIBRARY.find((g) => g.id === gameId);
    const track = game?.tracks?.find((t) => t.id === trackId);
    closeAddToPlMenu();
    renderLibrary({ animate: false });
    syncTrackPlusButtons(gameId, trackId);
    if (state.currentPlaylist && !globalSearchOpen) {
      const stillIn = isTrackInPlaylist(state.currentPlaylist.id, gameId, trackId);
      refreshOpenPlaylistDetail({
        flashTrackId: trackId,
        flashType: stillIn ? "add" : "remove",
      });
    }
    if (typeof showToast === "function") {
      showToast({
        cover: game?.cover || PLACEHOLDER,
        title: track?.title || "Song",
        sub: "Playlists aktualisiert",
      });
    }
  });
}

function openCategoryFullscreen(catKey, mode, opts = {}) {
  if (gamesNavLocked && !opts.instant) return;
  if (!opts.instant) {
    gamesNavLocked = true;
    setTimeout(() => {
      gamesNavLocked = false;
    }, 450);
  }
  const metaMap = mode === "franchise" ? FRANCHISE_META : CONSOLE_META;
  const meta = metaMap[catKey];
  if (!meta) return;
  const field = mode === "franchise" ? "franchise" : "console";
  const games = LIBRARY.filter((g) => (g[field] || "").toLowerCase() === catKey);
  if (!games.length) return;

  const browse = $("#games-browse");
  if (!browse) return;

  // Remember main games list scroll before expanding a category
  if (!document.body.classList.contains("games-cat-open")) {
    saveListScroll("games");
  }

  const inject = () => {
    browse.dataset.catOpen = catKey;
    browse.dataset.catMode = mode;
    document.body.classList.add("games-cat-open");

    browse.innerHTML = `
      <div class="games-cat-inline">
        <div class="games-cat-chrome">
          <button type="button" class="back-btn" id="games-cat-back">
            <img src="Assets/Common/Back1.png" alt="" class="back-icon">
            Zurück
          </button>
          <div class="games-cat-chrome-row">
            <div class="games-cat-fs-title">
              <img src="${escapeHtml(meta.logo)}" alt="" class="games-row-logo" draggable="false">
              <h2>${escapeHtml(meta.label)}</h2>
            </div>
            <div class="games-cat-search-wrap games-local-search-wrap">
              <svg class="search-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
              </svg>
              <input
                id="games-cat-search"
                class="games-local-search-input"
                type="search"
                placeholder="Hier Suchen..."
                autocomplete="off"
                spellcheck="false"
                value="${escapeHtml(gamesLocalQuery)}"
              >
              <button type="button" id="games-cat-search-clear" class="search-clear-btn ${gamesLocalQuery ? "" : "hidden"}" title="Löschen">✕</button>
            </div>
          </div>
        </div>
        <div class="games-cat-scroll">
          <div class="games-cat-fs-grid">
            ${games.map(gameCardHtml).join("")}
          </div>
          <p id="games-filter-empty" class="games-filter-empty hidden">Keine Treffer.</p>
        </div>
      </div>
    `;

    $("#games-cat-back")?.addEventListener("click", closeCategoryFullscreen);
    bindGameCardInteractions(browse);

    // Category-local search (same filter as main page)
    const catInput = $("#games-cat-search");
    const catClear = $("#games-cat-search-clear");
    const mainInput = $("#games-local-search");
    const mainClear = $("#games-local-search-clear");

   catInput?.addEventListener("input", () => {
      gamesLocalQuery = catInput.value.trim();
      catClear?.classList.toggle("hidden", !gamesLocalQuery);
      if (mainInput && mainInput.value !== catInput.value) {
        mainInput.value = catInput.value;
      }
      mainClear?.classList.toggle("hidden", !gamesLocalQuery);
      applyGamesLocalFilter();
    });

    catClear?.addEventListener("click", () => {
      if (catInput) catInput.value = "";
      gamesLocalQuery = "";
      catClear.classList.add("hidden");
      if (mainInput) mainInput.value = "";
      mainClear?.classList.add("hidden");
      applyGamesLocalFilter();
      catInput?.focus();
    });

    markPlayingGameCards();
    bindPressMinHold(browse);
    applyGamesLocalFilter();
    bindAllScrollFades(); // add this at end of inject()
    restoreListScroll("category", `${mode}:${catKey}`);
  };

  if (opts.instant) {
    inject();
    return;
  }

  const top = document.querySelector(".games-page-top");
  let finished = false;
  const go = () => {
    if (finished) return;
    finished = true;
    inject();
  };

  if (top && !top.classList.contains("is-leaving")) {
    top.classList.remove("is-entering");
    top.classList.add("is-leaving");
    top.addEventListener(
      "animationend",
      (e) => {
        if (e.target !== top) return;
        top.classList.remove("is-leaving");
      },
      { once: true }
    );
  }

  fadeOutGamesBrowse(browse, go);
  bindAllScrollFades();
  setTimeout(go, 260);
}

function closeCategoryFullscreen() {
  if (!document.body.classList.contains("games-cat-open")) return;
  if (gamesNavLocked) return;
  gamesNavLocked = true;
  setTimeout(() => {
    gamesNavLocked = false;
  }, 450);

  const browse = $("#games-browse");
  const panel = browse?.querySelector(".games-cat-inline");
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;

    document.body.classList.remove("games-cat-open");
    if (browse) {
      delete browse.dataset.catOpen;
      delete browse.dataset.catMode;
    }

    // Sync main “Hier Suchen…” + ✕ with whatever was typed in the category
    const mainInput = $("#games-local-search");
    const mainClear = $("#games-local-search-clear");
    if (mainInput) mainInput.value = gamesLocalQuery || "";
    mainClear?.classList.toggle("hidden", !(gamesLocalQuery || "").trim());

    renderGames({ animate: true });
    restoreListScroll("games");

    // Heading + Konsole/Franchise fade in
    const top = document.querySelector(".games-page-top");
    if (top) {
      top.classList.remove("is-entering", "is-leaving");
      void top.offsetWidth;
      top.classList.add("is-entering");
      const clearTop = () => top.classList.remove("is-entering");
      top.addEventListener("animationend", clearTop, { once: true });
      setTimeout(clearTop, 400);
    }
  };

  if (!panel) {
    finish();
    return;
  }

  panel.classList.add("is-leaving");
  panel.addEventListener(
    "animationend",
    (e) => {
      if (e.target !== panel) return;
      finish();
    },
    { once: true }
  );
  setTimeout(finish, 300);
}

function syncGamesViewToggle() {
  // Only the Konsole / Franchise chips — not library filters that also use .games-view-btn
  document.querySelectorAll("[data-games-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.gamesView === gamesViewMode);
  });
}

function bindGamesViewToggle() {
  document.querySelectorAll("[data-games-view]").forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      const next = btn.dataset.gamesView;
      if (next !== "console" && next !== "franchise") return;
      if (next === gamesViewMode) return;
      if (gamesNavLocked) return;

      gamesNavLocked = true;
      setTimeout(() => {
        gamesNavLocked = false;
      }, 480);

      gamesViewMode = next;
      syncGamesViewToggle();

      if (document.body.classList.contains("games-cat-open")) {
        document.body.classList.remove("games-cat-open");
        const browse = $("#games-browse");
        if (browse) {
          delete browse.dataset.catOpen;
          delete browse.dataset.catMode;
        }
      }

      const browse = $("#games-browse");
      fadeOutGamesBrowse(browse, () => {
        renderGames({ animate: true });
      });
    });
  });
  syncGamesViewToggle();
}

function norm(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function albumTotalSec(game) {
  return (game.tracks || []).reduce((a, t) => {
    const d = Number(t.duration);
    return a + (Number.isFinite(d) && d > 0 ? d : 0);
  }, 0);
}

function openGlobalSearch(clearInput = true) {
  if (globalSearchOpen) {
    if (clearInput) {
      const input = $("#global-search-input");
      if (input) input.value = "";
      runGlobalSearch("");
    }
    return;
  }

  cancelEditIfNeeded();

  // Prefer explicit context over tab heuristics
  // If we're returning into search from a game (+ Songs flow), keep existing playlist return
  const keepPlaylistSearch =
    searchReturn?.type === "playlist" &&
    searchReturn.playlistId &&
    searchReturn.stayInSearch;

  if (keepPlaylistSearch) {
    // leave searchReturn as-is (playlistId + query + stayInSearch)
    window.__forcePlaylistSelectId =
      window.__forcePlaylistSelectId || searchReturn.playlistId;
  } else if (state.currentPlaylist) {
    searchReturn = {
      type: "playlist",
      playlistId: state.currentPlaylist.id,
      stayInSearch: !!(window.__forcePlaylistSelectId || searchReturn?.stayInSearch),
    };
  } else if (
    gameDetail?.classList.contains("active") &&
    state.currentGame &&
    searchReturn?.type === "library"
  ) {
    // keep library return when opening search from a library album
    searchReturn = { type: "library", gameId: state.currentGame.id };
  } else if (gameDetail?.classList.contains("active") && state.currentGame) {
    const k = albumKind(state.currentGame);
    const fromOther =
      searchReturn?.type === "other" ||
      $("#tab-other")?.classList.contains("active") ||
      (k !== "game" &&
        searchReturn?.type !== "library" &&
        searchReturn?.type !== "playlist");
    searchReturn = {
      type: "game",
      gameId: state.currentGame.id,
      from:
        searchReturn?.type === "library"
          ? "library"
          : searchReturn?.type === "playlist"
            ? "playlist"
            : fromOther
              ? "other"
              : null,
      tab: fromOther
        ? (searchReturn?.tab ||
            otherViewTab ||
            (k === "show" ? "shows" : k === "song" ? "songs" : "movies"))
        : null,
      playlistId: searchReturn?.playlistId || null,
    };
  } else if (document.body.classList.contains("games-cat-open")) {
    searchReturn = {
      type: "category",
      catKey: $("#games-browse")?.dataset.catOpen || null,
      catMode: $("#games-browse")?.dataset.catMode || null,
    };
  } else if (
    document.querySelector('.tab[data-tab="playlists"]')?.classList.contains("active")
  ) {
    searchReturn = { type: "playlists" };
  } else if ($("#tab-other")?.classList.contains("active")) {
    searchReturn = { type: "other", tab: otherViewTab || "movies" };
  } else {
    searchReturn = { type: "games" };
  }

  globalSearchOpen = true;
  document.body.classList.add("search-open", "search-mode");

  // Tab button = origin; panel must stay games (hosts #global-search-results)
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  let searchTab = "games";
  if (
    searchReturn?.type === "other" ||
    searchReturn?.from === "other"
  ) {
    searchTab = "other";
  } else if (
    searchReturn?.type === "playlist" ||
    searchReturn?.type === "playlists" ||
    searchReturn?.type === "library"
  ) {
    searchTab = "playlists";
  }
  document.querySelector(`.tab[data-tab="${searchTab}"]`)?.classList.add("active");
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  $("#tab-games")?.classList.add("active");

  gameDetail?.classList.add("hidden");
  gameDetail?.classList.remove("active");
  if (document.body.classList.contains("games-cat-open")) {
    document.body.classList.remove("games-cat-open");
  }

  const title = $("#games-page-title");
  if (title) title.textContent = "Suche";

  $("#gs-toolbar")?.classList.remove("hidden");
  if (typeof syncGsToolbar === "function") syncGsToolbar();
  else if (typeof window.syncGsToolbar === "function") window.syncGsToolbar();

  const input = $("#global-search-input");
  if (clearInput && input) {
    input.value = "";
    $("#global-search-clear")?.classList.add("hidden");
  }
  // Sync focus — required for mobile keyboard (rAF is too late)
  if (input) {
    try {
      input.focus({ preventScroll: true });
    } catch (_) {
      input.focus();
    }
  }

  runGlobalSearch(input?.value || "");
}

function closeGlobalSearch() {
  globalSearchOpen = false;
  document.body.classList.remove("search-open", "search-mode");
  $("#global-search-results")?.classList.add("hidden");
  if ($("#global-search-results")) $("#global-search-results").innerHTML = "";

  // keep the topbar search bar visible always
  const input = $("#global-search-input");
  if (input) {
    input.value = "";
    input.blur();
  }
  $("#global-search-clear")?.classList.add("hidden");

  const title = $("#games-page-title");
  if (title) title.textContent = "Spiele";

  $("#gs-toolbar")?.classList.add("hidden");
  $("#gs-filter-panel")?.classList.add("hidden");
  $("#gs-sort-panel")?.classList.add("hidden");

  const ret = searchReturn;
  searchReturn = null;

  // Leaving search always clears forced playlist targeting
  window.__forcePlaylistSelectId = null;

  if (ret?.type === "playlist" && ret.playlistId) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-playlists")?.classList.add("active");
    openPlaylistDetail(ret.playlistId);
    return;
  }

  if (ret?.type === "library") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-playlists")?.classList.add("active");
    if (ret.gameId) {
      searchReturn = { type: "library" };
      openGame(ret.gameId);
    } else {
      gameDetail?.classList.add("hidden");
      gameDetail?.classList.remove("active");
      state.currentGame = null;
  clearGameNavStack();
      renderLibrary({ animate: false });
    }
    return;
  }

  if (ret?.type === "game" && ret.gameId) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    const g = LIBRARY.find((x) => x.id === ret.gameId);
    const k = g ? albumKind(g) : "game";
    const fromOther =
      ret.from === "other" ||
      (ret.from == null && k !== "game");
    if (ret.from === "library") {
      document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
      searchReturn = { type: "library" };
    } else if (fromOther) {
      document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
      searchReturn = {
        type: "other",
        tab:
          ret.tab ||
          otherViewTab ||
          (k === "show" ? "shows" : k === "song" ? "songs" : "movies"),
      };
    } else {
      document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
    }
    openGame(ret.gameId);
    return;
  }

  if (ret?.type === "other") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-other")?.classList.add("active");
    gameDetail?.classList.add("hidden");
    gameDetail?.classList.remove("active");
    state.currentGame = null;
    clearGameNavStack();
    otherViewTab = ret.tab || otherViewTab || "movies";
    document.querySelectorAll("[data-other-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.otherView === otherViewTab);
    });
    renderOther({ animate: true });
    return;
  }

  if (ret?.type === "category" && ret.catKey) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
    $("#tab-games")?.classList.add("active");
    gameDetail?.classList.add("hidden");
    gameDetail?.classList.remove("active");
    openCategoryFullscreen(ret.catKey, ret.catMode || gamesViewMode, { instant: true });
    return;
  }

  if (ret?.type === "playlists") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-playlists")?.classList.add("active");
    renderLibrary({ animate: false });
    return;
  }

  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  $("#tab-games")?.classList.add("active");
  gameDetail?.classList.add("hidden");
  gameDetail?.classList.remove("active");
  renderGames({ animate: true });
}

/** Higher = better match. "under" beats "underwear" when q is "under". */
function matchScore(text, q) {
  const n = norm(text || "");
  if (!q || !n) return 0;
  if (n === q) return 10000; // exact
  if (n.startsWith(q)) return 5000 - Math.min(n.length - q.length, 400); // prefix
  // word boundary (space / start)
  const re = new RegExp(`(?:^|\\s)${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  const wm = n.search(re);
  if (wm >= 0) return 3000 - wm;
  const idx = n.indexOf(q);
  if (idx >= 0) return 1000 - idx; // substring
  return 0;
}

function runGlobalSearch(raw) {
  const box = $("#global-search-results");
  if (!box) return;
  const q = norm(raw);
  $("#global-search-clear")?.classList.toggle("hidden", !String(raw || "").trim());

  if (!q) {
    box.innerHTML = `<p class="muted gs-empty">Suche etwas, um Albums & Songs zu finden.</p>`;
    box.classList.remove("hidden");
    return;
  }

  const fieldHit = (g, t) => {
    const consoleLabel = CONSOLE_META[g.console]?.label || "";
    const franchiseLabel = FRANCHISE_META[g.franchise]?.label || "";
    const f = gsPrefs.filter;
    if (f === "game")
      return norm(g.title).includes(q) || norm(g.short).includes(q);
    if (f === "franchise") return norm(franchiseLabel).includes(q) || norm(g.franchise).includes(q);
    if (f === "console") return norm(consoleLabel).includes(q) || norm(g.console).includes(q);
    if (f === "composer") return norm(g.composer).includes(q);
    // all
    return (
      norm(g.title).includes(q) ||
      norm(g.short).includes(q) ||
      norm(g.composer).includes(q) ||
      norm(consoleLabel).includes(q) ||
      norm(franchiseLabel).includes(q) ||
      (t && norm(t.title).includes(q))
    );
  };

  const kindAllowed = (g) => {
    const k = albumKind(g);
    if (k === "game" && gsPrefs.hideGames) return false;
    if (k === "movie" && gsPrefs.hideMovies) return false;
    if (k === "show" && gsPrefs.hideShows) return false;
    if (k === "song" && gsPrefs.hideSongs) return false;
    if (gsPrefs.filter === "game" && k !== "game") return false;
    if (gsPrefs.filter === "movie" && k !== "movie") return false;
    if (gsPrefs.filter === "show" && k !== "show") return false;
    if (gsPrefs.filter === "song" && k !== "song") return false;
    return true;
  };

  let gamesHit = LIBRARY.filter((g) => kindAllowed(g) && fieldHit(g, null)).map(
    (g) => ({
      ...g,
      _score: Math.max(
        matchScore(g.title, q),
        matchScore(g.short, q),
        matchScore(g.composer, q)
      ),
    })
  );
  let tracksHit = [];
  for (const g of LIBRARY) {
    if (!kindAllowed(g)) continue;
    for (const t of g.tracks || []) {
      const tScore = matchScore(t.title, q);
      if (gsPrefs.filter === "all") {
        if (tScore > 0 || fieldHit(g, t)) {
          tracksHit.push({
            game: g,
            track: t,
            score: tScore || Math.max(matchScore(g.title, q) * 0.25, 1),
          });
        }
      } else if (
        gsPrefs.filter === "game" ||
        gsPrefs.filter === "movie" ||
        gsPrefs.filter === "show" ||
        gsPrefs.filter === "song"
      ) {
        if (fieldHit(g, null)) {
          tracksHit.push({ game: g, track: t, score: tScore || 1 });
        }
      } else {
        if (fieldHit(g, t)) {
          tracksHit.push({ game: g, track: t, score: tScore || 1 });
        }
      }
    }
  }
  // de-dupe tracks when filter=game floods
  if (gsPrefs.filter === "game") {
    tracksHit = tracksHit.filter(({ game }) => fieldHit(game, null));
  }

  const dirMul = gsPrefs.dir === "asc" ? 1 : -1;
  const yearOf = (g) => Number(g.year ?? g.releaseYear) || 0;
  const lenOf = (g) => albumTotalSec(g) || 0;
  const tLen = (t) => (Number.isFinite(t.duration) ? t.duration : 0);

  const sortGames = (arr) => {
    const a = [...arr];
    if (gsPrefs.sort === "az") {
      a.sort((x, y) => dirMul * norm(x.title).localeCompare(norm(y.title)));
    } else if (gsPrefs.sort === "length") {
      a.sort((x, y) => dirMul * (lenOf(x) - lenOf(y)));
    } else if (gsPrefs.sort === "year") {
      a.sort((x, y) => dirMul * (yearOf(x) - yearOf(y)));
    } else {
      // relevance: exact / prefix / word / substring
      a.sort((x, y) => {
        const sx = x._score ?? matchScore(x.title, q);
        const sy = y._score ?? matchScore(y.title, q);
        return (sy - sx) || norm(x.title).localeCompare(norm(y.title));
      });
      if (gsPrefs.dir === "asc") a.reverse();
    }
    return a;
  };

  const sortTracks = (arr) => {
    const a = [...arr];
    if (gsPrefs.sort === "az") {
      a.sort((x, y) => dirMul * norm(x.track.title).localeCompare(norm(y.track.title)));
    } else if (gsPrefs.sort === "length") {
      a.sort((x, y) => dirMul * (tLen(x.track) - tLen(y.track)));
    } else if (gsPrefs.sort === "year") {
      a.sort((x, y) => dirMul * (yearOf(x.game) - yearOf(y.game)));
    } else {
      a.sort((x, y) => (y.score || 0) - (x.score || 0) || norm(x.track.title).localeCompare(norm(y.track.title)));
      if (gsPrefs.dir === "asc") a.reverse();
    }
    return a;
  };

  gamesHit = sortGames(gamesHit);
  tracksHit = sortTracks(tracksHit);

  const onlyGames = gamesHit.filter((g) => albumKind(g) === "game");
  const onlyMovies = gamesHit.filter((g) => albumKind(g) === "movie");
  const onlyShows = gamesHit.filter((g) => albumKind(g) === "show");
  const showGames = onlyGames.length > 0;
  const showMovies = onlyMovies.length > 0;
  const showShows = onlyShows.length > 0;

  const mapAlbumRows = (list) =>
    list.map((g) => {
      const total = albumTotalSec(g);
      const isPlaying =
        state.queue[state.queueIndex]?.gameId === g.id && state.queueIndex >= 0;
      return `
      <div class="gs-row gs-row-game ${isPlaying ? "playing" : ""} ${
        state.playing && isPlaying ? "audio-on" : ""
      }" data-kind="game" data-game-id="${g.id}">
        <img class="gs-cover" src="${escapeHtml(g.cover || PLACEHOLDER)}" alt="" draggable="false">
       <span class="gs-indicator" aria-hidden="true">
          <span class="eq"><i></i><i></i><i></i><i></i><i></i></span>
        </span>
        <div class="gs-meta">
          <div class="gs-title">${escapeHtml(g.title)}</div>
          <div class="gs-sub">${escapeHtml(g.composer || "")}</div>
        </div>
        <span class="gs-duration">${total ? formatAlbumDuration(total) : ""}</span>
        <button type="button"
          class="gs-lib-btn ${isAlbumInLibrary(g.id) ? "is-in-lib" : ""}"
          data-game-id="${escapeHtml(g.id)}"
          aria-label="${isAlbumInLibrary(g.id) ? "Aus Bibliothek" : "Zur Bibliothek"}"
          title="${isAlbumInLibrary(g.id) ? "Aus Bibliothek" : "Zur Bibliothek"}">
          ${isAlbumInLibrary(g.id) ? FAV_CHECK_SVG : FAV_PLUS_SVG}
        </button>
        <button type="button" class="ctrl-btn gs-menu" data-action="menu" title="Mehr">⋮</button>
      </div>`;
    })
    .join("");

  const gameRows = mapAlbumRows(onlyGames);
  const movieRows = mapAlbumRows(onlyMovies);
  const showRows = mapAlbumRows(onlyShows);

  const trackRows = tracksHit
    .map(({ game, track }) => {
      const qItem = state.queue[state.queueIndex];
      const isCurrent =
        qItem?.track?.id === track.id &&
        (!qItem?.gameId || qItem.gameId === game.id);
      const dur =
        Number.isFinite(track.duration) && track.duration > 0
          ? formatTime(track.duration)
          : "–:––";
      return `
      <div class="gs-row gs-row-track ${isCurrent ? "playing" : ""} ${
        state.playing && isCurrent ? "audio-on" : ""
      }" data-kind="track" data-game-id="${game.id}" data-track-id="${track.id}">
        <img class="gs-cover" src="${escapeHtml(trackCoverUrl(game, track))}" alt="" draggable="false">
        <span class="gs-indicator" aria-hidden="true">
          <span class="eq"><i></i><i></i><i></i><i></i><i></i></span>
          <span class="hover-play"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>
        </span>
        <div class="gs-meta">
          <div class="gs-title">${escapeHtml(track.title)}</div>
          <div class="gs-sub">${escapeHtml(trackAlbumLabel(game, track))}</div>
        </div>
        <span class="gs-duration">${dur}</span>
        <button type="button" class="gs-fav-btn ${isTrackInAnyPlaylist(game.id, track.id) ? "is-fav" : ""}" data-game-id="${escapeHtml(game.id)}" data-track-id="${escapeHtml(track.id)}" aria-label="Zur Playlist" title="Zur Playlist">
          ${isTrackInAnyPlaylist(game.id, track.id) ? FAV_CHECK_SVG : FAV_PLUS_SVG}
        </button>
        <button type="button" class="ctrl-btn gs-menu" data-action="menu" title="Mehr">⋮</button>
      </div>`;
    })
    .join("");

  box.innerHTML = `
    ${
      showGames
        ? `<div class="gs-section"><h3 class="gs-section-title">Spiele</h3><div class="gs-game-list">${gameRows}</div></div>`
        : ""
    }
    ${
      showMovies
        ? `<div class="gs-section"><h3 class="gs-section-title">Filme</h3><div class="gs-game-list">${movieRows}</div></div>`
        : ""
    }
    ${
      showShows
        ? `<div class="gs-section"><h3 class="gs-section-title">Serien</h3><div class="gs-game-list">${showRows}</div></div>`
        : ""
    }
    ${
      tracksHit.length
        ? `<div class="gs-section"><h3 class="gs-section-title">Songs</h3><div class="gs-track-list">${trackRows}</div></div>`
        : ""
    }
    ${
      !showGames && !showMovies && !showShows && !tracksHit.length
        ? `<p class="muted gs-empty">Keine Treffer.</p>`
        : ""
    }
  `;
  box.classList.remove("hidden");
  bindGlobalSearchResults(box);
  bindScrollFadeY(box);
}

function bindGlobalSearchResults(box) {
  box.querySelectorAll(".gs-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (row.dataset.suppressClick === "1") {
        delete row.dataset.suppressClick;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (performance.now() < suppressNextClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.target.closest(".gs-menu")) return;
      const kind = row.dataset.kind;
      const gameId = row.dataset.gameId;
      if (kind === "game") {
        const q = $("#global-search-input")?.value?.trim() || "";
        // + Songs flow: back from game returns to search; search back returns to playlist
        if (searchReturn?.type === "playlist" && searchReturn.playlistId) {
          searchReturn = {
            type: "playlist",
            playlistId: searchReturn.playlistId,
            stayInSearch: true,
            fromPlaylistAdd: true,
            query: q,
          };
          window.__forcePlaylistSelectId = searchReturn.playlistId;
        } else if (searchReturn?.type === "library") {
          searchReturn = { type: "library", query: q };
        } else {
          searchReturn = q ? { type: "search", query: q } : null;
        }
        globalSearchOpen = false;
        document.body.classList.remove("search-open", "search-mode");
        $("#global-search-results")?.classList.add("hidden");
        openGame(gameId);
      } else if (kind === "track") {
        const game = LIBRARY.find((g) => g.id === gameId);
        const track = game?.tracks?.find((t) => t.id === row.dataset.trackId);
        if (game && track) {
          // same as selecting in album: reset queue to full album, play this track
          playFromGame?.(game, track);
        }
      }
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openSearchContextMenu(row, e.clientX, e.clientY);
    });
  });

  box.querySelectorAll(".gs-menu").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const row = btn.closest(".gs-row");
      const r = btn.getBoundingClientRect();
      openSearchContextMenu(row, r.left, r.bottom);
    });
  });

  box.querySelectorAll(".gs-lib-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const gid = btn.dataset.gameId;
    const nowIn = toggleAlbumInLibrary(gid);
    btn.classList.toggle("is-in-lib", nowIn);
    btn.innerHTML = nowIn ? FAV_CHECK_SVG : FAV_PLUS_SVG;
    btn.setAttribute("aria-label", nowIn ? "Aus Bibliothek" : "Zur Bibliothek");
    if (typeof showToast === "function") {
      const g = LIBRARY.find((x) => x.id === gid);
      showToast(
        nowIn
          ? { cover: g?.cover || PLACEHOLDER, title: g?.title || "Album", sub: "Zur Bibliothek hinzugefügt" }
          : { cover: g?.cover || PLACEHOLDER, title: g?.title || "Album", sub: "Aus Bibliothek entfernt" }
      );
    }
    renderLibrary({ animate: false });
  });
});

    box.querySelectorAll(".gs-fav-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleTrackPlusClick(btn.dataset.gameId, btn.dataset.trackId);
    });
  });

  // long-press mobile
  box.querySelectorAll(".gs-row").forEach((row) => {
    let lpTimer = null;
    let lpMoved = false;
    row.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse") return;
      if (e.target.closest(".gs-menu, .gs-fav-btn, .gs-lib-btn")) return;
      lpMoved = false;
      const x = e.clientX;
      const y = e.clientY;
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (lpMoved) return;
        row.dataset.suppressClick = "1";
        armClickSuppress(600);
        openSearchContextMenu(row, x, y);
      }, 480);
    });
    row.addEventListener("pointermove", (e) => {
      if (!lpTimer) return;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
        lpMoved = true;
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    });
    const cancelLp = () => {
      clearTimeout(lpTimer);
      lpTimer = null;
    };
    row.addEventListener("pointerup", cancelLp);
    row.addEventListener("pointercancel", cancelLp);
  });
}

function openSearchContextMenu(row, x, y) {
  if (!row) return;
  const gameId = row.dataset.gameId;
  const trackId = row.dataset.trackId || null;
  const game = LIBRARY.find((g) => g.id === gameId);
  if (!game) return;

  const track = trackId
    ? (game.tracks || []).find((t) => t.id === trackId)
    : null;

  // Use existing showContextMenu so header + actions stay consistent
  showContextMenu(
    x,
    y,
    track
      ? { game, track, fromQueue: false }
      : { game, album: true }
  );
}

function bindGlobalSearchUI() {
  const input = $("#global-search-input");

  input?.addEventListener("focus", () => {
    if (!globalSearchOpen) openGlobalSearch(false);
  });
  input?.addEventListener("input", (e) => {
    if (!globalSearchOpen) openGlobalSearch(false);
    const q = e.target.value;
    if (searchReturn?.type === "playlist" && searchReturn.stayInSearch) {
      searchReturn.query = q;
    }
    runGlobalSearch(q);
  });

  $("#global-search-clear")?.addEventListener("click", () => {
    if (input) {
      input.value = "";
      input.focus();
      runGlobalSearch("");
    }
  });
  $("#global-search-back")?.addEventListener("click", closeGlobalSearch);

  function syncGsToolbar() {
    const map = [
      ["#gs-hide-games", "hideGames"],
      ["#gs-hide-movies", "hideMovies"],
      ["#gs-hide-shows", "hideShows"],
    ];
    for (const [sel, key] of map) {
      const el = $(sel);
      if (el) el.checked = !!gsPrefs[key];
    }
    document.querySelectorAll("[data-gs-filter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.gsFilter === gsPrefs.filter);
    });
    document.querySelectorAll("[data-gs-sort]").forEach((b) => {
      b.classList.toggle("active", b.dataset.gsSort === gsPrefs.sort);
    });
    document.querySelectorAll("[data-gs-dir]").forEach((b) => {
      b.classList.toggle("active", b.dataset.gsDir === gsPrefs.dir);
    });
  }
  window.syncGsToolbar = syncGsToolbar;

  function closeGsPanel(panel) {
    if (!panel || panel.classList.contains("hidden") || panel.classList.contains("is-closing"))
      return;
    panel.classList.add("is-closing");
    panel.setAttribute("aria-hidden", "true");
    const done = () => {
      panel.classList.add("hidden");
      panel.classList.remove("is-closing");
      panel.removeEventListener("animationend", done);
    };
    panel.addEventListener("animationend", done);
    setTimeout(done, 220);
  }

  function openGsPanel(panel) {
    if (!panel) return;
    panel.classList.remove("is-closing", "hidden");
    panel.setAttribute("aria-hidden", "false");
    // restart open animation
    panel.style.animation = "none";
    void panel.offsetWidth;
    panel.style.animation = "";
  }

  function toggleGsPanel(which) {
    const filterP = $("#gs-filter-panel");
    const sortP = $("#gs-sort-panel");
    // Close other popovers
    closeAllPopovers("gs");

    if (which === "filter") {
      if (sortP && !sortP.classList.contains("hidden")) closeGsPanel(sortP);
      if (filterP?.classList.contains("hidden")) openGsPanel(filterP);
      else closeGsPanel(filterP);
    } else {
      if (filterP && !filterP.classList.contains("hidden")) closeGsPanel(filterP);
      if (sortP?.classList.contains("hidden")) openGsPanel(sortP);
      else closeGsPanel(sortP);
    }
    syncGsToolbar();
  }

  $("#gs-filter-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleGsPanel("filter");
  });
  $("#gs-sort-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleGsPanel("sort");
  });

  $("#gs-hide-games")?.addEventListener("change", (e) => {
    gsPrefs.hideGames = !!e.target.checked;
    runGlobalSearch($("#global-search-input")?.value || "");
  });
  $("#gs-hide-movies")?.addEventListener("change", (e) => {
    gsPrefs.hideMovies = !!e.target.checked;
    runGlobalSearch($("#global-search-input")?.value || "");
  });
  $("#gs-hide-shows")?.addEventListener("change", (e) => {
    gsPrefs.hideShows = !!e.target.checked;
    runGlobalSearch($("#global-search-input")?.value || "");
  });
  $("#gs-hide-songs")?.addEventListener("change", (e) => {
    gsPrefs.hideSongs = !!e.target.checked;
    runGlobalSearch($("#global-search-input")?.value || "");
  });
  document.querySelectorAll("[data-gs-filter]").forEach((b) => {
    b.addEventListener("click", () => {
      gsPrefs.filter = b.dataset.gsFilter;
      syncGsToolbar();
      runGlobalSearch($("#global-search-input")?.value || "");
    });
  });
  document.querySelectorAll("[data-gs-sort]").forEach((b) => {
    b.addEventListener("click", () => {
      gsPrefs.sort = b.dataset.gsSort;
      syncGsToolbar();
      runGlobalSearch($("#global-search-input")?.value || "");
    });
  });
  document.querySelectorAll("[data-gs-dir]").forEach((b) => {
    b.addEventListener("click", () => {
      gsPrefs.dir = b.dataset.gsDir;
      syncGsToolbar();
      runGlobalSearch($("#global-search-input")?.value || "");
    });
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest("#gs-toolbar, #gs-filter-panel, #gs-sort-panel")) return;
    closeGsPanel($("#gs-filter-panel"));
    closeGsPanel($("#gs-sort-panel"));
  });

  // press animation on filter/sort buttons
  bindPressMinHold(document.getElementById("gs-toolbar") || document);
  bindPressMinHold(document.getElementById("gs-filter-panel") || document);
  bindPressMinHold(document.getElementById("gs-sort-panel") || document);
}

function bindGamesLocalSearch() {
  const input = $("#games-local-search");
  const clearBtn = $("#games-local-search-clear");
  if (!input) return;
  if (input.dataset.bound === "1") return;
  input.dataset.bound = "1";

  input.addEventListener("input", () => {
    gamesLocalQuery = input.value.trim();
    clearBtn?.classList.toggle("hidden", !gamesLocalQuery);
    // keep category field in sync if open
    const catInput = $("#games-cat-search");
    const catClear = $("#games-cat-search-clear");
    if (catInput && catInput.value !== input.value) catInput.value = input.value;
    catClear?.classList.toggle("hidden", !gamesLocalQuery);
    applyGamesLocalFilter();
  });

  clearBtn?.addEventListener("click", () => {
    input.value = "";
    gamesLocalQuery = "";
    clearBtn.classList.add("hidden");
    const catInput = $("#games-cat-search");
    const catClear = $("#games-cat-search-clear");
    if (catInput) catInput.value = "";
    catClear?.classList.add("hidden");
    applyGamesLocalFilter();
    input.focus();
  });
}

function applyGamesLocalFilter() {
  const browse = $("#games-browse");
  if (!browse) return;
  const q = norm(gamesLocalQuery);
  if (q && gamesSearchScrollY == null) {
    gamesSearchScrollY = browse.scrollTop;
  }
  const y = browse.scrollTop;

  // Category expanded view
  if (browse.dataset.catOpen) {
    let visible = 0;
    browse.querySelectorAll(".game-card").forEach((card) => {
      const game = LIBRARY.find((g) => g.id === card.dataset.id);
      if (!game) return;
      const hit =
        !q ||
        norm(game.title).includes(q) ||
        norm(game.short).includes(q) ||
        norm(game.composer).includes(q);
      card.classList.toggle("hidden", !hit);
      if (hit) visible++;
    });
    let empty = browse.querySelector("#games-filter-empty");
    if (!empty) {
      empty = document.createElement("p");
      empty.id = "games-filter-empty";
      empty.className = "games-filter-empty";
      browse.querySelector(".games-cat-scroll")?.appendChild(empty);
    }
    empty.textContent = "Keine Treffer.";
    empty.classList.toggle("hidden", !q || visible > 0);
    if (!q && gamesSearchScrollY != null) {
      browse.scrollTop = gamesSearchScrollY;
      gamesSearchScrollY = null;
    } else {
      browse.scrollTop = y;
    }
    return;
  }

  // Main grouped rows
  let anyVisible = false;
  browse.querySelectorAll(".games-row").forEach((row) => {
    const catKey = row.dataset.cat;
    const mode = row.dataset.mode || gamesViewMode;
    const meta =
      mode === "franchise" ? FRANCHISE_META[catKey] : CONSOLE_META[catKey];
    const catHit =
      !!q &&
      (norm(meta?.label).includes(q) || norm(catKey).includes(q));

    let anyGame = false;
    row.querySelectorAll(".game-card").forEach((card) => {
      const game = LIBRARY.find((g) => g.id === card.dataset.id);
      if (!game) return;
      const gameHit =
        !q ||
        catHit ||
        norm(game.title).includes(q) ||
        norm(game.short).includes(q) ||
        norm(game.composer).includes(q);
      card.classList.toggle("hidden", !gameHit);
      if (gameHit) anyGame = true;
    });

    if (q && !catHit) {
      row.querySelectorAll(".game-card").forEach((card) => {
        const game = LIBRARY.find((g) => g.id === card.dataset.id);
        if (!game) return;
        const exactish =
          norm(game.title).includes(q) || norm(game.short).includes(q);
        if (!exactish) card.classList.add("hidden");
      });
      anyGame = [...row.querySelectorAll(".game-card")].some(
        (c) => !c.classList.contains("hidden")
      );
    }

    const showRow = !q || catHit || anyGame;
    row.classList.toggle("hidden", !showRow);
    if (showRow) anyVisible = true;
  });

  let empty = browse.querySelector("#games-browse-empty");
  if (!empty) {
    empty = document.createElement("p");
    empty.id = "games-browse-empty";
    empty.className = "games-filter-empty";
    browse.appendChild(empty);
  }
  empty.textContent = "Keine Treffer.";
  empty.classList.toggle("hidden", !q || anyVisible);
  if (!q && gamesSearchScrollY != null) {
    browse.scrollTop = gamesSearchScrollY;
    gamesSearchScrollY = null;
  } else {
    browse.scrollTop = y;
  }
}

function openGame(id, opts = {}) {
  const game = LIBRARY.find((g) => g.id === id);
  if (!game) return;
  cancelEditIfNeeded();

  // Detail already open (playlist or another album) → use swap anim
  const comingFromPlaylist = !!(
    state.currentPlaylist ||
    gameDetail?.classList.contains("is-playlist-detail")
  );
  const panelAlreadyOpen =
    !!gameDetail &&
    !gameDetail.classList.contains("hidden") &&
    gameDetail.classList.contains("active");

  // Stack previous game so Back can return (game-in-game)
  if (
    !opts.fromStack &&
    state.currentGame &&
    state.currentGame.id !== id &&
    gameDetail &&
    !gameDetail.classList.contains("hidden")
  ) {
    pushGameNav({
      gameId: state.currentGame.id,
      ret: searchReturn ? { ...searchReturn } : null,
    });
  }

  state.currentPlaylist = null;
  gameDetail?.classList.remove("is-playlist-detail");
  trackListEl?.classList.remove("is-playlist");
  // Origin for Back (only when not restoring from stack)
  if (!opts.fromStack) {
    const k0 = albumKind(game);
    const otherTab =
      (searchReturn && searchReturn.tab) ||
      otherViewTab ||
      (k0 === "show" ? "shows" : k0 === "song" ? "songs" : "movies");

    if (
      searchReturn?.type === "other" ||
      searchReturn?.from === "other" ||
      $("#tab-other")?.classList.contains("active")
    ) {
      searchReturn = { type: "other", tab: otherTab };
    } else if (
      k0 !== "game" &&
      searchReturn?.type !== "library" &&
      searchReturn?.type !== "playlist" &&
      searchReturn?.type !== "search"
    ) {
      // Movie / show / song album → always return to Andere
      searchReturn = { type: "other", tab: otherTab };
    } else if (
      $("#tab-games")?.classList.contains("active") &&
      !globalSearchOpen &&
      !document.body.classList.contains("games-cat-open") &&
      searchReturn?.type === "other"
    ) {
      searchReturn = null;
    }
  }
  const libBtn0 = $("#album-lib-btn");
  if (libBtn0) libBtn0.style.display = "";
  const labelEl0 = document.querySelector(".game-label");
  if (labelEl0) {
    const k = albumKind(game);
    labelEl0.textContent =
      game.label ||
      game.kindLabel ||
      (k === "movie"
        ? "Film"
        : k === "show"
          ? "Serie"
          : k === "song"
            ? "Song"
            : "Spiel");
  }

  // Preserve where search should return (do NOT open search here)
  const gsInput = $("#global-search-input");
  const savedSearch = gsInput?.value?.trim() || "";
  // Preserve playlist/library even if search UI was just closed by the result click
  if (searchReturn?.type === "playlist" && searchReturn.playlistId) {
    // Keep stayInSearch only if we actually came from search/+ Songs
    searchReturn = {
      type: "playlist",
      playlistId: searchReturn.playlistId,
      stayInSearch: !!searchReturn.stayInSearch,
      fromPlaylistAdd: !!searchReturn.fromPlaylistAdd,
      query: savedSearch || searchReturn.query || "",
    };
    if (searchReturn.stayInSearch) {
      window.__forcePlaylistSelectId = searchReturn.playlistId;
    }
  } else if (searchReturn?.type === "library") {
    searchReturn = {
      type: "library",
      gameId: searchReturn.gameId,
      query: savedSearch || searchReturn.query || "",
    };
  } else if (globalSearchOpen && savedSearch) {
    searchReturn = { type: "search", query: savedSearch };
  } else if (document.body.classList.contains("games-cat-open")) {
    const browse = $("#games-browse");
    searchReturn = {
      type: "category",
      catKey: browse?.dataset.catOpen || null,
      catMode: browse?.dataset.catMode || gamesViewMode,
    };
  }
  // else: leave existing searchReturn (library / playlist) alone

  // Save list scroll of the page we're leaving
  if (searchReturn?.type === "library") {
    saveListScroll("library");
  } else if (
    searchReturn?.type === "other" ||
    $("#tab-other")?.classList.contains("active")
  ) {
    saveListScroll("other");
  } else if (
    searchReturn?.type === "category" ||
    document.body.classList.contains("games-cat-open")
  ) {
    const browse = $("#games-browse");
    const catKey = browse?.dataset.catOpen;
    const catMode = browse?.dataset.catMode || gamesViewMode;
    if (catKey) saveListScroll("category", `${catMode}:${catKey}`);
    else saveListScroll("games");
  } else if (!globalSearchOpen) {
    if ($("#tab-games")?.classList.contains("active") || !searchReturn) {
      saveListScroll("games");
    }
  }

  // Remember previous album (scroll + its own search), not a global one
  const prevGameId = state.currentGame?.id || null;
  if (state.currentGame && state.currentGame.id !== id) {
    saveAlbumViewState();
  }
  state.currentGame = game;

  let keepTab = "games";
  if (searchReturn?.type === "other") {
    keepTab = "other";
  } else if (
    searchReturn?.type === "library" ||
    searchReturn?.type === "playlist" ||
    searchReturn?.type === "playlists"
  ) {
    keepTab = "playlists";
  } else if (
    albumKind(game) !== "game" &&
    searchReturn?.type !== "search" &&
    searchReturn?.type !== "category"
  ) {
    keepTab = "other";
  }
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  document.querySelector(`.tab[data-tab="${keepTab}"]`)?.classList.add("active");
  document.querySelectorAll(".tab-panel").forEach((p) => {
    if (p.id !== "game-detail") p.classList.remove("active");
  });

  const wasAlreadyOpen =
    panelAlreadyOpen || !gameDetail.classList.contains("hidden");
  // Album→album, playlist→album, or back via stack
  const switchingAlbum =
    wasAlreadyOpen &&
    ((prevGameId && prevGameId !== id) || comingFromPlaylist);
  gameDetail.classList.remove("hidden");
  gameDetail.classList.add("active");
  if (switchingAlbum) {
    gameDetail.classList.remove("game-detail-enter");
    gameDetail.classList.add("is-album-swapping");
    gameDetail.style.pointerEvents = "none";
  } else {
    gameDetail.classList.remove("is-album-swapping");
    gameDetail.style.opacity = "";
    gameDetail.style.pointerEvents = "";
  }
  exitPlaylistEditMode?.(true);
  // Hide AFTER exit — exit used to un-hide + when pl was null
  $("#pl-add-songs-chip")?.classList.add("hidden");
  $("#pl-add-songs-btn")?.classList.add("hidden");
  $("#pl-edit-btn")?.classList.add("hidden");
  $("#pl-edit-chrome")?.classList.add("hidden");
  $("#pl-multi-wrap")?.classList.add("hidden");
  $("#pl-multi-btn")?.classList.add("hidden");
  $("#pl-multi-trash")?.classList.add("hidden");
  $("#pl-multi-select-all")?.classList.add("hidden");
  $("#pl-multi-add-pl")?.classList.add("hidden");
  $("#pl-multi-link")?.classList.add("hidden");
  $("#pl-clear-loops-btn")?.classList.add("hidden");
  $("#pl-loops-btn")?.classList.add("hidden");

  // Playlist may have replaced #game-cover with a mosaic <div> — always restore <img>
  (function restoreGameCover() {
    document.querySelectorAll(".pl-cover-hit-wrap").forEach((wrap) => {
      const parent = wrap.parentNode;
      if (!parent) return;
      while (wrap.firstChild) parent.insertBefore(wrap.firstChild, wrap);
      wrap.remove();
    });
    document.querySelectorAll(".pl-cover-edit-hit").forEach((n) => n.remove());

    let el = document.getElementById("game-cover");
    const src = game.cover || PLACEHOLDER;
    if (!el) return;

    if (el.tagName !== "IMG" || el.classList.contains("pl-cover-mosaic")) {
      const img = document.createElement("img");
      img.id = "game-cover";
      img.className = "game-cover-lg";
      img.alt = "";
      img.src = src;
      el.replaceWith(img);
      return;
    }
    el.classList.remove("pl-cover-mosaic", "pl-cover-editable");
    el.src = src;
    setDetailHeroBg(game.cover || PLACEHOLDER);
  })();

  const titleEl = $("#game-title");
  if (titleEl) {
    titleEl.dataset.full = game.title || "";
    titleEl.dataset.short = game.short || game.title || "";
    const compact = document
      .querySelector(".game-sticky-top")
      ?.classList.contains("is-collapsed");
    titleEl.textContent = compact
      ? titleEl.dataset.short
      : titleEl.dataset.full;
  }

  const libBtn = $("#album-lib-btn");
  if (libBtn) {
    const inLib = isAlbumInLibrary(game.id);
    libBtn.classList.toggle("is-in-lib", inLib);
    libBtn.querySelector(".album-lib-plus")?.classList.toggle("hidden", inLib);
    libBtn.querySelector(".album-lib-check")?.classList.toggle("hidden", !inLib);
    libBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nowIn = toggleAlbumInLibrary(game.id);
      libBtn.classList.toggle("is-in-lib", nowIn);
      libBtn.querySelector(".album-lib-plus")?.classList.toggle("hidden", nowIn);
      libBtn.querySelector(".album-lib-check")?.classList.toggle("hidden", !nowIn);
      toastAlbumLib(game, nowIn);
      renderLibrary({ animate: false });
    };
  }

  const totalSec = (game.tracks || []).reduce(
    (sum, t) => sum + (Number.isFinite(t.duration) ? t.duration : 0),
    0
  );
  const countEl = $("#game-track-count");
  if (countEl) {
    const albumDur = formatAlbumDuration(totalSec);
    countEl.textContent = albumDur
      ? `${game.tracks.length} Titel · ${albumDur}`
      : `${game.tracks.length} Titel`;
  }

  const composerName = $("#game-composer-name");
  if (composerName) composerName.textContent = game.composer || "";
  const composerEl = $("#game-composer");
  if (composerEl) composerEl.style.display = game.composer ? "" : "none";

  const showTrackCover =
    albumKind(game) === "movie" || albumKind(game) === "show";
  if (showTrackCover) {
    trackListEl.classList.add("is-playlist");
  } else {
    trackListEl.classList.remove("is-playlist");
  }
  trackListEl.innerHTML = game.tracks
    .map(
      (t, i) => `
    <div class="track-row" data-track-id="${t.id}" data-index="${i}">
      <span class="track-num">
        <span class="num">${i + 1}</span>
        <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <span class="hover-play" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        </span>
      </span>
      ${
        showTrackCover
          ? `<img class="pl-track-cover" src="${escapeHtml(
              trackCoverUrl(game, t)
            )}" alt="" draggable="false">`
          : ""
      }
      ${
        showTrackCover
          ? `<div class="track-meta">
        <span class="track-name">${escapeHtml(t.title)}</span>
        <span class="track-sub">${escapeHtml(t.album || t.albumTitle || trackAlbumLabelFs(game, t))}</span>
      </div>`
          : `<span class="track-name">${escapeHtml(t.title)}</span>`
      }
      <span class="track-duration" data-track-id="${escapeHtml(t.id)}">${
        Number.isFinite(Number(t.duration)) && Number(t.duration) > 0
          ? formatTime(Number(t.duration))
          : "–:––"
      }</span>
      <button type="button" class="track-fav-btn" data-fav-track="${t.id}" aria-label="Favorit">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
      </button>
      <span class="track-actions" data-action="menu">⋮</span>
    </div>
  `
    )
    .join("");

  // Fill missing durations from file (JSON already shown above)
  game.tracks.forEach(async (t) => {
    if (Number.isFinite(Number(t.duration)) && Number(t.duration) > 0) return;
    const url = typeof getTrackUrl === "function" ? getTrackUrl(t) : t.file;
    const sec = await getTrackDuration(url, t);
    if (sec == null) return;
    const el = trackListEl.querySelector(
      `.track-duration[data-track-id="${CSS.escape(t.id)}"]`
    );
    if (el) el.textContent = formatTime(sec);
  });

  trackListEl.querySelectorAll(".track-fav-btn").forEach((btn) => {
    const trackId = btn.dataset.favTrack;
    paintFavButton(btn, isTrackInAnyPlaylist(game.id, trackId));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleTrackPlusClick(game.id, trackId);
    });
    if (typeof bindPressMinHold === "function") bindPressMinHold(btn);
  });

  bindTrackListFade();
  bindAllScrollFades();
  bindGameHeaderToggle();
  requestAnimationFrame(updateTrackFade);

  trackListEl.querySelectorAll(".track-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (row.dataset.suppressClick === "1") {
        delete row.dataset.suppressClick;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (performance.now() < suppressNextClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.target.closest(".track-actions")) {
        e.preventDefault();
        e.stopPropagation();
        const track = game.tracks[+row.dataset.index];
        const actionsBtn = e.target.closest(".track-actions");
        const rect = actionsBtn.getBoundingClientRect();
        showContextMenu(
          rect.left,
          rect.bottom + 4,
          { game, track, fromQueue: false },
          actionsBtn
        );
        return;
      }
      const track = game.tracks[+row.dataset.index];
      playFromGame(game, track);
    });

    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const track = game.tracks[+row.dataset.index];
      showContextMenu(e.clientX, e.clientY, { game, track, fromQueue: false });
    });

    let lpTimer = null;
    let lpMoved = false;
    row.addEventListener(
      "pointerdown",
      (e) => {
      if (e.pointerType === "mouse") return;
        if (e.target.closest(".track-actions, .track-fav-btn")) return;  // ← add .track-fav-btn
        lpMoved = false;
        const x = e.clientX;
        const y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          const track = game.tracks[+row.dataset.index];
          if (!track) return;
          showContextMenu(x, y, { game, track, fromQueue: false });
          row.dataset.suppressClick = "1";
        }, 480);
      },
      { passive: true }
    );
    row.addEventListener(
      "pointermove",
      (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      },
      { passive: true }
    );
    const cancelLp = () => {
      if (lpTimer) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    };
    row.addEventListener("pointerup", cancelLp);
    row.addEventListener("pointercancel", cancelLp);
  });

  const currentId = getCurrentTrackId();
  if (currentId) markPlayingTrack(currentId);

  const playAllBtn = $("#play-all-btn");
  if (playAllBtn) {
    playAllBtn.onclick = () => {
      unlockMediaElement().catch(() => {});
      unshuffledQueue = null;
      state.queue = game.tracks.map((t) => ({
        gameId: game.id,
        track: t,
        insert: null,
      }));
      state.queueIndex = 0;
      state.shuffle = false;
      clearPlayingPlaylist();
      if (state.loopMode === "count") {
        state.loopsRemaining = settings.loopTimes;
      } else {
        state.loopsRemaining = 0;
      }
      playCurrent();
      renderQueue();
      updatePlayerUI();
    };
  }

  const shuffleAllBtn = $("#shuffle-all-btn");
  if (shuffleAllBtn) {
    shuffleAllBtn.onclick = () => {
      unlockMediaElement().catch(() => {});
      unshuffledQueue = game.tracks.map((t) => ({
        gameId: game.id,
        track: t,
        insert: null,
      }));

      const items = game.tracks.map((t) => ({
        gameId: game.id,
        track: t,
        insert: null,
      }));
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      state.queue = items;
      state.queueIndex = 0;
      state.shuffle = true;
      clearPlayingPlaylist();
      if (state.loopMode === "count") {
        state.loopsRemaining = settings.loopTimes;
      } else {
        state.loopsRemaining = 0;
      }

      bindPressMinHold(
        document.querySelector(".game-sticky-top") || document
      );

      playCurrent();
      renderQueue();
      updatePlayerUI();
    };
  }

  // Album ⋯ — OUTSIDE shuffle, every time openGame runs
  const albumBtn = $("#album-menu-btn");
  if (albumBtn) {
    albumBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const r = albumBtn.getBoundingClientRect();
      showContextMenu(
        r.left,
        r.bottom + 6,
        { game, album: true },
        albumBtn
      );
    };
  }

  // ── these must run every time you open a game (NOT inside shuffle) ──
  setupGameTrackSearch();
  restoreAlbumViewState();

  // Album → album: content is ready — fade/slide in without uncovering games
  if (switchingAlbum && gameDetail) {
    gameDetail.classList.remove("hidden");
    gameDetail.classList.add("active");
    gameDetail.style.pointerEvents = "";
    // restart enter anim
    gameDetail.classList.remove("game-detail-enter");
    void gameDetail.offsetWidth;
    gameDetail.classList.remove("is-album-swapping");
    gameDetail.classList.add("game-detail-enter");
    const stop = () => {
      gameDetail.classList.remove("game-detail-enter");
      gameDetail.style.opacity = "";
    };
    gameDetail.addEventListener("animationend", stop, { once: true });
    setTimeout(stop, 420);
  }
}


function syncPhoneTabbar(name) {
  document.querySelectorAll("#phone-tabbar .phone-tab").forEach((b) => {
    if (b.dataset.tab) {
      b.classList.toggle("active", b.dataset.tab === name);
    } else {
      b.classList.remove("active");
    }
  });
  // settings / profile are not data-tab buttons
  $("#phone-btn-settings")?.classList.remove("active");
  $("#phone-btn-profile")?.classList.remove("active");
}

function markPhoneChrome(which) {
  // which: "settings" | "profile" | null
  document.querySelectorAll("#phone-tabbar .phone-tab").forEach((b) => {
    b.classList.remove("active");
  });
  if (which === "settings") $("#phone-btn-settings")?.classList.add("active");
  if (which === "profile") $("#phone-btn-profile")?.classList.add("active");
}

function bindTabs() {
  document.querySelectorAll("#phone-tabbar .phone-tab[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (typeof closeSettings === "function" &&
          !$("#settings-view")?.classList.contains("hidden")) {
        closeSettings();
      }
      if (typeof closeProfile === "function" &&
          !$("#profile-view")?.classList.contains("hidden")) {
        closeProfile();
      }
      const name = btn.dataset.tab;
      const top = document.querySelector(
        `.topbar .tab[data-tab="${name}"], header .tab[data-tab="${name}"], .tabs .tab[data-tab="${name}"]`
      );
      if (top) top.click();
      document.querySelectorAll("#phone-tabbar .phone-tab[data-tab]").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === name);
      });
    });
  });

document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      // Save list scroll of the tab we’re leaving
      if ($("#tab-games")?.classList.contains("active")) {
        if (document.body.classList.contains("games-cat-open")) {
          const catKey = $("#games-browse")?.dataset.catOpen;
          const catMode = $("#games-browse")?.dataset.catMode || "";
          if (catKey) saveListScroll("category", `${catMode}:${catKey}`);
        } else if (!gameDetail?.classList.contains("active")) {
          saveListScroll("games");
        }
      } else if ($("#tab-playlists")?.classList.contains("active")) {
        if (!gameDetail?.classList.contains("active")) {
          saveListScroll("library");
        }
      }

      // Leaving search → fully close so Playlists keeps its own search/toggles
      if (globalSearchOpen) {
        globalSearchOpen = false;
        document.body.classList.remove("search-open", "search-mode");
        $("#global-search-results")?.classList.add("hidden");
        if ($("#global-search-results")) $("#global-search-results").innerHTML = "";
        const input = $("#global-search-input");
        if (input) {
          input.value = "";
          input.blur();
        }
        $("#global-search-clear")?.classList.add("hidden");
        const title = $("#games-page-title");
        if (title) title.textContent = "Spiele";
        $("#gs-toolbar")?.classList.add("hidden");
        $("#gs-filter-panel")?.classList.add("hidden");
        $("#gs-sort-panel")?.classList.add("hidden");
        searchReturn = null;
      }

      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));

      const name = tab.dataset.tab;
      syncPhoneTabbar(name);

      // Always leave album/playlist detail when switching tabs
      if (plEdit?.active) exitPlaylistEditMode(true);
      state.currentGame = null;
  clearGameNavStack();
      state.currentPlaylist = null;
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active", "is-playlist-detail");
      clearDetailHeroBg();
      trackListEl?.classList.remove("is-playlist");
      searchReturn = null;

      const panel = $(`#tab-${name}`);
      if (panel) panel.classList.add("active");

      if (name === "playlists") {
        setTimeout(() => {
          renderLibrary({ animate: false });
          restoreListScroll("library");
        }, 0);
      }
      if (name === "games") {
        renderGames({ animate: false });
        restoreListScroll("games");
      }
      if (name === "other") {
        renderOther();
      }
    });
  });

  $("#back-to-games").addEventListener("click", () => {
        // Game→game stack: go to previous game
    if (gameNavStack.length) {
      const prev = gameNavStack.pop();
      if (prev?.gameId) {
        if (state.currentGame) saveAlbumViewState(state.currentGame.id);
        searchReturn = prev.ret || searchReturn;
        openGame(prev.gameId, { fromStack: true });
        return;
      }
    }

    // From playlist detail → library
    if (state.currentPlaylist) {
      // In edit mode: back = cancel edit, stay on playlist
      if (plEdit?.active) {
        exitPlaylistEditMode(true);
        return;
      }
      state.currentPlaylist = null;
      state.currentGame = null;
  clearGameNavStack();
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active", "is-playlist-detail");
      clearDetailHeroBg();
      trackListEl?.classList.remove("is-playlist");
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-playlists")?.classList.add("active");
      const labelEl = document.querySelector(".game-label");
      if (labelEl) labelEl.textContent = "Spiel";
      const libBtn = $("#album-lib-btn");
      if (libBtn) libBtn.style.display = "";
      renderLibrary({ animate: false });
      restoreListScroll("library");
      return;
    }

    if (state.currentGame) saveAlbumViewState(state.currentGame.id);

    // Opened from library → back to playlists tab
    if (searchReturn?.type === "library") {
      state.currentGame = null;
      clearGameNavStack();
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active");
      clearDetailHeroBg();
      trackListEl?.classList.remove("is-playlist");
      searchReturn = null;
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-playlists")?.classList.add("active");
      renderLibrary({ animate: false });
      restoreListScroll("library");
      return;
    }

    // Opened from Andere → back to Andere tab
    if (searchReturn?.type === "other") {
      const tab = searchReturn.tab || otherViewTab || "movies";
      state.currentGame = null;
      clearGameNavStack();
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active");
      clearDetailHeroBg();
      trackListEl?.classList.remove("is-playlist");
      searchReturn = null;
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-other")?.classList.add("active");
      otherViewTab = tab;
      document.querySelectorAll("[data-other-view]").forEach((b) => {
        b.classList.toggle("active", b.dataset.otherView === otherViewTab);
      });
      renderOther({ animate: true });
      restoreListScroll("other");
      return;
    }

    state.currentGame = null;
    clearGameNavStack();
    gameDetail.classList.add("hidden");
    gameDetail.classList.remove("active");
    clearDetailHeroBg();
    trackListEl?.classList.remove("is-playlist");

    // + Songs → search → open game → back: return to SEARCH (playlist is under that)
    if (
      searchReturn?.type === "playlist" &&
      searchReturn.playlistId &&
      (searchReturn.stayInSearch || searchReturn.fromPlaylistAdd)
    ) {
      const pid = searchReturn.playlistId;
      const q =
        searchReturn.query ||
        $("#global-search-input")?.value?.trim() ||
        "";
      searchReturn = {
        type: "playlist",
        playlistId: pid,
        stayInSearch: true,
        fromPlaylistAdd: true,
        query: q,
      };
      window.__forcePlaylistSelectId = pid;
      openGlobalSearch(false); // keepPlaylistSearch path preserves searchReturn
      const input = $("#global-search-input");
      if (input) {
        input.value = q;
        input.blur(); // stay on search results, do not open keyboard
        $("#global-search-clear")?.classList.toggle("hidden", !q.trim());
        runGlobalSearch(q);
      }
      return;
    }

    // Playlist origin without stay-in-search → straight back to playlist
    if (searchReturn?.type === "playlist" && searchReturn.playlistId) {
      const pid = searchReturn.playlistId;
      searchReturn = null;
      window.__forcePlaylistSelectId = null;
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-playlists")?.classList.add("active");
      openPlaylistDetail(pid);
      return;
    }

    // Fallback: left a movie/show/song with no searchReturn → Andere
    if (
      !searchReturn &&
      state.currentGame &&
      albumKind(state.currentGame) !== "game"
    ) {
      const k = albumKind(state.currentGame);
      const tab =
        k === "show" ? "shows" : k === "song" ? "songs" : "movies";
      state.currentGame = null;
      clearGameNavStack();
      gameDetail.classList.add("hidden");
      gameDetail.classList.remove("active");
      clearDetailHeroBg();
      trackListEl?.classList.remove("is-playlist");
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $("#tab-other")?.classList.add("active");
      otherViewTab = tab;
      document.querySelectorAll("[data-other-view]").forEach((b) => {
        b.classList.toggle("active", b.dataset.otherView === otherViewTab);
      });
      renderOther({ animate: true });
      restoreListScroll("other");
      return;
    }

    state.currentGame = null;
    clearGameNavStack();
    gameDetail.classList.add("hidden");
    gameDetail.classList.remove("active");
    clearDetailHeroBg();
    trackListEl?.classList.remove("is-playlist");

    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-games")?.classList.add("active");

    if (searchReturn?.type === "search" && searchReturn.query) {
      const q = searchReturn.query;
      searchReturn = null;
      openGlobalSearch(false);
      const input = $("#global-search-input");
      if (input) {
        input.value = q;
        input.blur();
        $("#global-search-clear")?.classList.toggle("hidden", !q.trim());
        runGlobalSearch(q);
      }
      return;
    }

    if (searchReturn?.type === "category" && searchReturn.catKey) {
      const key = searchReturn.catKey;
      const mode = searchReturn.catMode || gamesViewMode;
      searchReturn = null;
      openCategoryFullscreen(key, mode, { instant: true });
      return;
    }

    if (searchReturn?.type === "playlist" && searchReturn.playlistId) {
      const pid = searchReturn.playlistId;
      searchReturn = null;
      window.__forcePlaylistSelectId = null;
      openPlaylistDetail(pid);
      return;
    }

    searchReturn = null;
    renderGames({ animate: true });
    restoreListScroll("games");
  });
}

/** Deep link: ?song=gameId:trackId (survives CFP password via middleware redirect). */
function songDeepLink(gameId, trackId, opts = {}) {
  const u = new URL(location.href);
  u.hash = "";
  u.search = "";
  u.searchParams.set("song", `${gameId}:${trackId}`);
  if (opts.fs) u.searchParams.set("fs", "1");
  if (opts.lyrics) u.searchParams.set("lyrics", "1");
  return u.toString();
}

function parseSongDeepLink(raw) {
  if (!raw || typeof raw !== "string") return null;
  const i = raw.indexOf(":");
  if (i <= 0 || i >= raw.length - 1) return null;
  return { gameId: raw.slice(0, i), trackId: raw.slice(i + 1) };
}

async function copySongLink(gameId, trackId, opts = {}) {
  const url = songDeepLink(gameId, trackId, opts);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast?.("Link kopiert");
  } catch (_) {
    showToast?.("Kopieren fehlgeschlagen");
  }
}

let _copyLinkCloseTimer = null;
let _copyLinkPayload = null;

function closeCopyLinkOverlay() {
  const overlay = $("#copy-link-overlay");
  if (!overlay || overlay.classList.contains("hidden")) return;
  overlay.classList.add("is-closing");
  clearTimeout(_copyLinkCloseTimer);
  _copyLinkCloseTimer = setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("is-closing");
    overlay.setAttribute("aria-hidden", "true");
    _copyLinkPayload = null;
  }, 180);
}

function openCopyLinkMenu(game, track) {
  if (!game || !track) return;
  _copyLinkPayload = { gameId: game.id, trackId: track.id };

  const cover = $("#copy-link-cover");
  const title = $("#copy-link-title");
  const sub = $("#copy-link-sub");
  const fsCb = $("#copy-link-fs");
  const lyCb = $("#copy-link-lyrics");
  if (cover) cover.src = trackCoverUrl(game, track) || game.cover || "";
  if (title) title.textContent = track.title || "Song";
  if (sub) {
    sub.textContent =
      (typeof trackAlbumLabel === "function"
        ? trackAlbumLabel(game, track)
        : null) ||
      track.album ||
      game.short ||
      game.title ||
      "";
  }
  if (fsCb) fsCb.checked = false;
  if (lyCb) {
    lyCb.checked = false;
    const hasLy =
      typeof currentTrackHasLyrics === "function"
        ? !!window.__nomaHasLyricsFor?.(game, track)
        : true;
    // Prefer a real check if you have hasLyricsForTrack; else leave enabled
    lyCb.disabled = false;
  }

  const overlay = $("#copy-link-overlay");
  if (!overlay) {
    void copySongLink(game.id, track.id);
    return;
  }
  clearTimeout(_copyLinkCloseTimer);
  overlay.classList.remove("hidden", "is-closing");
  overlay.setAttribute("aria-hidden", "false");
  void overlay.offsetWidth;
}

function bindCopyLinkMenu() {
  $("#copy-link-lyrics")?.addEventListener("change", () => {
    if ($("#copy-link-lyrics")?.checked && $("#copy-link-fs")) {
      $("#copy-link-fs").checked = true;
    }
  });
  $("#copy-link-cancel")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeCopyLinkOverlay();
  });
  $("#copy-link-ok")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const p = _copyLinkPayload;
    if (!p) {
      closeCopyLinkOverlay();
      return;
    }
    const wantLyrics = !!$("#copy-link-lyrics")?.checked;
    const opts = {
      // lyrics option always opens FS too
      fs: !!$("#copy-link-fs")?.checked || wantLyrics,
      lyrics: wantLyrics,
    };
    closeCopyLinkOverlay();
    void copySongLink(p.gameId, p.trackId, opts);
  });
  $("#copy-link-overlay")?.addEventListener("click", (e) => {
    if (e.target === $("#copy-link-overlay")) closeCopyLinkOverlay();
  });
}

/** Call after LIBRARY is loaded (and after CFP cookie unlock → full page with ?song=). */
function tryConsumeSongDeepLink() {
  try {
    const params = new URLSearchParams(location.search);
    const raw = params.get("song");
    if (!raw) return false;
    const parsed = parseSongDeepLink(raw);
    const wantFs = params.get("fs") === "1";
    const wantLyrics = params.get("lyrics") === "1";
    // Strip from URL so refresh doesn't replay
    try {
      const clean = new URL(location.href);
      clean.searchParams.delete("song");
      clean.searchParams.delete("fs");
      clean.searchParams.delete("lyrics");
      const q = clean.searchParams.toString();
      history.replaceState(
        null,
        "",
        clean.pathname + (q ? `?${q}` : "") + clean.hash
      );
    } catch (_) {}
    if (!parsed) return false;
    const game = LIBRARY.find((g) => g.id === parsed.gameId);
    const track = game?.tracks?.find((t) => t.id === parsed.trackId);
    if (!game || !track) {
      showToast?.("Song nicht gefunden");
      return false;
    }
    playFromGame(game, track);
    if (wantFs || wantLyrics) {
      requestAnimationFrame(() => {
        if (wantFs && typeof toggleFullscreen === "function") {
          const fs = $("#fullscreen-player");
          if (fs?.classList.contains("hidden")) toggleFullscreen();
        }
        if (wantLyrics && typeof setFsLyricsOpen === "function") {
          // lyrics need FS open first
          const openLy = () => setFsLyricsOpen(true, { fromUser: false });
          if (document.body.classList.contains("fs-open")) openLy();
          else setTimeout(openLy, 120);
        }
      });
    }
    return true;
  } catch (e) {
    console.warn("[Noma] song deep link", e);
    return false;
  }
}

function playFromGame(game, track) {
  unlockMediaElement().catch(() => {});

  const albumItems = game.tracks.map((t) => ({
    gameId: game.id,
    track: t,
    insert: null,
  }));
  const idx = Math.max(
    0,
    game.tracks.findIndex((t) => t.id === track.id)
  );

  // Always keep album order as the unshuffle baseline
  unshuffledQueue = cloneQueue(albumItems);

  if (state.shuffle) {
    // Current song first, rest of THIS game shuffled after it
    const current = albumItems[idx];
    const rest = albumItems.filter((_, i) => i !== idx);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    state.queue = [current, ...rest];
    state.queueIndex = 0;
  } else {
    unshuffledQueue = null;
    state.queue = albumItems;
    state.queueIndex = idx;
  }

  if (state.loopMode === "count") {
    state.loopsRemaining = settings.loopTimes;
  } else {
    state.loopsRemaining = 0;
  }
  clearPlayingPlaylist();
  playCurrent();
  renderQueue();
  updatePlayerUI();
}

async function playCurrent() {
  const gen = ++playGen;

  // ── Cover / Kawarp FIRST (before any await / BFSTM work) ──
  const item = state.queue[state.queueIndex];
  if (!item) return;

  const game = LIBRARY.find((g) => g.id === item.gameId);
  const track = item.track;
  const coverUrl = trackCoverUrl(game, track);
  const albumLine = trackAlbumLabelFs(game, track);

  $("#now-cover").src = coverUrl;
  setMarqueeText($("#now-title"), track.title);
  $("#now-game").textContent = albumLine;
  $("#fs-cover").src = coverUrl;
  const _fsT = $("#fs-title");
  if (_fsT) _fsT.textContent = track.title;
  $("#fs-game").textContent = albumLine;
  setAmbientBackground(coverUrl, { force: true }); // start Kawarp NOW

  document.body.classList.add("is-playing");
  markPlayingTrack(track.id);

  // Android: open MediaStream + <audio>.play() in THIS gesture (before any await).
  if (isAndroidDevice()) {
    kickAndroidMediaBridgeSync();
  } else {
    // PC / iOS: start silent shield NOW (gesture). After await decode, play() is
    // often too late for Media Session — pure BFSTM then can't pause until a
    // non-BFSTM track has established the session.
    try {
      kickSilentShieldSync();
      bindMediaSession();
      updateMediaSession();
      navigator.mediaSession.playbackState = "playing";
    } catch (_) {}
  }

  // Let Kawarp paint its crossfade BEFORE decode steals the main thread.
  // (Cover img is cheap; Kawarp needs real frames — BFSTM decode blocked them → snap.)
  if (document.visibilityState === "visible") {
    await new Promise((r) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        r();
      };
      // 2 frames to kick loadImage, then ~120ms for transition to be visible
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setTimeout(finish, 120);
        });
      });
      setTimeout(finish, 200); // hard cap
    });
    if (gen !== playGen) return;
  }

  // iOS mute switch: unlock HTMLAudio + set session to "playback"
  try {
    await unlockMediaElement();
  } catch (_) {}
  if (gen !== playGen) return;

  // Android shield already kicked at top of playCurrent (user-gesture).
  // Re-assert after unlock only — do not rely on this alone.
  if (isAndroidDevice()) {
    try {
      startSilentShield().catch(() => {});
      navigator.mediaSession.playbackState = "playing";
      updateMediaSession();
    } catch (_) {}
  }

  ensurePlaybackAudioSession();
  cancelTransition(false);
  clearSoftEndTimers();

  if (state.loopMode === "count") {
    state.loopsRemaining = resolveLoopsForQueueItem(item);
  }

  flushListenTime({ force: true }); // credit the previous track before switching
  beginListenSession();

  releaseDecodedBuffer();
  // Keep is-playing chrome during load so a lyrics/UI error can't leave
  // "audio on + UI stopped". Real pause still goes through togglePlay.
  state.playing = false;
  pauseOffset = 0;
  // Do NOT flip play/pause icons here — playBuffer / playMediaUrl will set them.
  // keep previous metadata until new track is ready

  const url = typeof getTrackUrl === "function" ? getTrackUrl(track) : track.file;

  try {
    await resumeAudio();
    // mark unlock opportunity when this call is still in a click stack
    if (persistentMediaEl) persistentMediaEl.dataset.unlocked = persistentMediaEl.dataset.unlocked || "";
  } catch (_) {}

  try {
    if (typeof resumeAudio === "function") {
      await resumeAudio();
    } else {
      ensureAudioContext();
    }
    if (gen !== playGen) return; // skipped while loading

    // Debounce: if the user is skipping fast, wait before fetching/decoding
    const _now = performance.now();
    const _rapid = _now - (playCurrent._last || 0) < 600;
    playCurrent._last = _now;
    if (_rapid) {
      await new Promise((r) => setTimeout(r, 200));
      if (gen !== playGen) return;
    }

    if (typeof isWebAudioFile === "function" && isWebAudioFile(url)) {
      forceFullLoop = !!track.LoopFromStoE;
      let mode = getPlaybackMode(track);

      // opus/m4a/mp3/ogg: prefer HTMLMediaElement — decodeAudioData often fails
      const preferStream =
        /\.(opus|m4a|mp3|ogg|wav|aac|flac)($|\?)/i.test(url || "") ||
        albumKind(LIBRARY.find((g) => g.id === item.gameId)) !== "game";
      if (preferStream) mode = "stream";

      if (mode === "buffer") {
        try {
          const audioBuffer = await decodeWebAudio(url);
          if (gen !== playGen) return;

          decodedBuffer = audioBuffer;
          sampleRate = audioBuffer.sampleRate;

          if (forceFullLoop) {
            loopStartSample = 0;
          } else if (Number.isFinite(track.loopStart) && track.loopStart > 0) {
            loopStartSample = Math.floor(track.loopStart * sampleRate);
          } else {
            loopStartSample = 0;
          }

          state.duration =
            Number.isFinite(track.duration) && track.duration > 0
              ? track.duration
              : audioBuffer.duration;
          state.currentTime = 0;

          playBuffer(decodedBuffer, 0);
        } catch (err) {
          console.warn("[Noma] buffer decode failed → stream", url, err);
          if (gen !== playGen) return;
          try {
            await playMediaUrl(url, track, 0);
          } catch (err2) {
            const alt =
              track.fileIos && track.fileIos !== url
                ? track.fileIos
                : /\.opus($|\?)/i.test(url || "")
                  ? (url || "").replace(/\.opus(?=$|\?)/i, ".m4a")
                  : null;
            if (!alt) throw err2;
            await playMediaUrl(alt, track, 0);
          }
        }
      } else {
        const tryPlay = async (u) => {
          await playMediaUrl(u, track, 0);
        };
        const candidates = [];
        const push = (u) => {
          if (u && !candidates.includes(u)) candidates.push(u);
        };
        const iosFile = track.fileIos || track.fileiIos || track.fileIOS || "";
        const preferIos =
          (typeof isIOS === "function" && isIOS()) ||
          (/^((?!chrome|android).)*safari/i.test(navigator.userAgent) &&
            !/crios|fxios|edg/i.test(navigator.userAgent));
        if (preferIos && iosFile) push(iosFile);
        push(url);
        // fallback only — never preferred on desktop
        if (iosFile) push(iosFile);
        if (/\.opus($|\?)/i.test(url || "")) {
          push((url || "").replace(/\.opus(?=$|\?)/i, ".m4a"));
        }
        if (/\.m4a($|\?)/i.test(url || "")) {
          push((url || "").replace(/\.m4a(?=$|\?)/i, ".opus"));
        }

        let lastPlayErr = null;
        for (const u of candidates) {
          try {
            await tryPlay(u);
            lastPlayErr = null;
            break;
          } catch (err) {
            lastPlayErr = err;
            console.warn("[Noma] stream candidate failed", u, err);
          }
        }
        if (lastPlayErr) throw lastPlayErr;
        if (gen !== playGen) return;
      }

      if (!$("#queue-panel")?.classList.contains("hidden")) renderQueue();
      prefetchNearbyBfstm();
      return;
    }

    // BFSTM
    const decoded = await decodeBfstm(url, () => gen !== playGen);
    if (gen !== playGen) return;

    decodedBuffer = decoded.audioBuffer;
    loopStartSample = decoded.loopStartSample;
    sampleRate = decoded.sampleRate;
    forceFullLoop = !!track.LoopFromStoE;

    if (
      !forceFullLoop &&
      Number.isFinite(track.loopStart) &&
      track.loopStart > 0
    ) {
      loopStartSample = Math.floor(track.loopStart * sampleRate);
    }

    state.duration =
      Number.isFinite(track.duration) && track.duration > 0
        ? track.duration
        : decodedBuffer.duration;
    state.currentTime = 0;

    playBuffer(decodedBuffer, 0);
    if (isAndroidDevice()) {
      startAndroidMediaBridge();
      try {
        navigator.mediaSession.playbackState = "playing";
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
    } else {
      // PC / iOS: keep shield + session after Web Audio start
      try {
        kickSilentShieldSync();
      } catch (_) {}
      try {
        navigator.mediaSession.playbackState = "playing";
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
    }
    if (!$("#queue-panel")?.classList.contains("hidden")) renderQueue();
    prefetchNearbyBfstm();
  } catch (err) {
    if (gen !== playGen) return; // ignore errors from cancelled loads
    console.error("[Noma] decode/play failed:", err);
    const blocked =
      err &&
      (err.name === "NotAllowedError" ||
        /not allowed by the user agent/i.test(String(err.message || "")));
    if (!blocked) {
      alert(`Konnte Track nicht abspielen:\n${track.title}\n\n${err.message}`);
    } else {
      console.warn("[Noma] autoplay blocked — press play:", track.title, err);
    }
    document.body.classList.remove("is-playing");
    state.playing = false;
    updatePlayerUI();
  }
}

function getCurrentTrackId() {
  const item = state.queue[state.queueIndex];
  return item?.track?.id ?? null;
}

function markPlayingTrack(trackId) {
  const qItem = state.queue[state.queueIndex];
  const gameId = qItem?.gameId || null;
  const tid = trackId ?? qItem?.track?.id ?? null;

  // ── Game / playlist track list ──
  document.querySelectorAll(".track-row").forEach((row) => {
    const rowGame = row.dataset.gameId || null;
    const isCurrent =
      !!tid &&
      row.dataset.trackId === tid &&
      (!rowGame || !gameId || rowGame === gameId);
    row.classList.toggle("playing", !!isCurrent);

    if (!isCurrent) {
      row.classList.remove("audio-on");
      clearEqInline(row);
      return;
    }

    if (state.playing) {
      clearEqInline(row);
      row.classList.add("audio-on");
    } else {
      smoothPauseEq(row);
      row.classList.remove("audio-on");
    }
  });

  // ── Queue list ──
  document.querySelectorAll(".queue-item").forEach((row) => {
    const isCurrent = +row.dataset.index === state.queueIndex;
    row.classList.toggle("current", isCurrent);

    if (!isCurrent) {
      row.classList.remove("audio-on");
      clearEqInline(row);
      return;
    }

    if (state.playing) {
      clearEqInline(row);
      row.classList.add("audio-on");
    } else {
      smoothPauseEq(row);
      row.classList.remove("audio-on");
    }
  });

  markPlayingGameCards();
  markPlayingLibraryCards();

  // Global search rows: update in place (keeps smooth EQ pause)
  document.querySelectorAll("#global-search-results .gs-row").forEach((row) => {
    const kind = row.dataset.kind;
    let isCurrent = false;
    if (kind === "track") {
      isCurrent =
        !!tid &&
        row.dataset.trackId === tid &&
        (!row.dataset.gameId || !gameId || row.dataset.gameId === gameId);
    } else if (kind === "game") {
      isCurrent =
        state.queueIndex >= 0 &&
        state.queue[state.queueIndex]?.gameId === row.dataset.gameId;
    }
    row.classList.toggle("playing", isCurrent);
    if (!isCurrent) {
      row.classList.remove("audio-on");
      clearEqInline(row);
      return;
    }
    if (state.playing) {
      clearEqInline(row);
      row.classList.add("audio-on");
    } else {
      smoothPauseEq(row);
      row.classList.remove("audio-on");
    }
  });
}

function clearEqInline(row) {
  row.querySelectorAll(".eq i").forEach((bar) => {
    bar.style.transition = "";
    bar.style.transform = "";
    bar.style.animation = "";
  });
}

function smoothPauseEq(row) {
  row.querySelectorAll(".eq i").forEach((bar) => {
    const current = getComputedStyle(bar).transform;
    bar.style.animation = "none";
    bar.style.transform = current === "none" ? "scaleY(0.35)" : current;
    // next frame → transition to resting size
    requestAnimationFrame(() => {
      bar.style.transition = "transform 0.35s cubic-bezier(0.22, 1, 0.36, 1)";
      bar.style.transform = "scaleY(0.35)";
    });
  });
}


async function togglePlay() {
  if (state.queueIndex < 0 && state.queue.length === 0) return;

  // ── Pause ──
  if (state.playing) {
    if (useMediaEl && mediaEl) {
      const cur = activeMedia() || mediaEl;
      // Always pause when we think we're playing.
      // Do NOT auto-resume here: Media Session often pauses the element first,
      // then fires "pause" with state.playing=true + el.paused → old desync path
      // would call play() and flip the OS icon back to "playing".
      pauseOffset = cur ? cur.currentTime || 0 : pauseOffset;
      if (mediaRaf) {
        cancelAnimationFrame(mediaRaf);
        mediaRaf = null;
      }
      mediaVolRampGen++;

      try {
        cur?.pause();
      } catch (_) {}
      if (mediaA && mediaA !== cur) {
        try {
          mediaA.pause();
        } catch (_) {}
      }
      if (mediaB && mediaB !== cur) {
        try {
          mediaB.pause();
        } catch (_) {}
      }
      try {
        if (cur) cur.volume = effectiveVolume();
      } catch (_) {}

      // Stop near-silent keep-alive so the OS doesn't think audio is still active
      stopSilentShield();
      clearBgSessionKeepAlive();

      state.playing = false;
      document.body.classList.remove("is-playing");
      endListenSession();
      markPlayingTrack(getCurrentTrackId());
      updatePlayerUI();
      syncKawarpPlayback();
      try {
        if ("mediaSession" in navigator) {
          navigator.mediaSession.playbackState = "paused";
        }
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
      return;
    }

    if (transitioning && audioCtx) {
      // Freeze outro progress + transport position BEFORE stopping the source
      transitionProgress = Math.max(0, audioCtx.currentTime - transitionStartedAt);
      pauseOffset = getPlaybackPosition();
      clearSoftEndTimers();
      if (currentGain) {
        const now = audioCtx.currentTime;
        currentGain.gain.cancelScheduledValues(now);
        currentGain.gain.setValueAtTime(currentGain.gain.value, now);
      }
      // Stop buffer source only — keep transitioning/transitionProgress for resume
      if (currentSource) {
        try {
          currentSource.onended = null;
          currentSource.stop();
          currentSource.disconnect();
        } catch (_) {}
        currentSource = null;
      }
      if (currentGain) {
        try {
          currentGain.disconnect();
        } catch (_) {}
        currentGain = null;
      }
      if (animFrame) {
        cancelAnimationFrame(animFrame);
        animFrame = null;
      }

      state.playing = false;
      document.body.classList.remove("is-playing");
      endListenSession();
      clearBgSessionKeepAlive();
      // Same HTMLAudio kill as normal BFSTM pause (silence left after non-BFSTM)
      stopSilentShield();
      if (typeof stopAndroidMediaBridge === "function") stopAndroidMediaBridge();
      hardPausePersistentMedia();
      try {
        if (mediaEl && mediaEl !== persistentMediaEl) mediaEl.pause();
      } catch (_) {}
      try {
        mediaA?.pause();
        mediaB?.pause();
      } catch (_) {}

      markPlayingTrack(getCurrentTrackId());
      updatePlayerUI();
      syncKawarpPlayback();
      try {
        if ("mediaSession" in navigator) {
          navigator.mediaSession.playbackState = "paused";
        }
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
      const assertPaused = () => {
        if (state.playing) return;
        try {
          navigator.mediaSession.playbackState = "paused";
        } catch (_) {}
      };
      setTimeout(assertPaused, 250);
      setTimeout(assertPaused, 1000);
      return;
    }

    // BFSTM: fade out, stop source, keep context RUNNING (no suspend lag)
    pauseOffset = getPlaybackPosition();
    const myPauseGen = ++pauseStopGen;
    bufferCtxSuspended = false;

    if (animFrame) {
      cancelAnimationFrame(animFrame);
      animFrame = null;
    }

    if (softEndFadeAt > 0 && audioCtx) {
      const now = audioCtx.currentTime;
      softEndRemainMs = Math.max(0, (softEndFadeAt + softEndFadeSec - now) * 1000);
      softEndStartRemainMs = Math.max(0, (softEndFadeAt - now) * 1000);
    }
    if (softEndTimer) {
      clearTimeout(softEndTimer);
      softEndTimer = null;
    }
    if (softEndStartTimer) {
      clearTimeout(softEndStartTimer);
      softEndStartTimer = null;
    }
    softEndFadeAt = 0;
    softEndFadeSec = 0;

    const src = currentSource;
    const g = currentGain;

    if (g && audioCtx) {
      const t = audioCtx.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(g.gain.value, t);
      g.gain.linearRampToValueAtTime(0, t + CLICK_RAMP);
    }

    state.playing = false;
    document.body.classList.remove("is-playing");
    endListenSession();
    clearBgSessionKeepAlive();
    // After a non-BFSTM track, stopSource({ keepMediaAlive: true }) left
    // persistentMediaEl looping silence.m4a — Windows then flips the SMTC
    // icon back to "playing" ~1s after pause. Kill every HTMLAudio on pause.
    stopSilentShield();
    if (typeof stopAndroidMediaBridge === "function") stopAndroidMediaBridge();
    hardPausePersistentMedia();
    try {
      if (mediaEl && mediaEl !== persistentMediaEl) mediaEl.pause();
    } catch (_) {}
    try {
      mediaA?.pause();
      mediaB?.pause();
    } catch (_) {}
    markPlayingTrack(getCurrentTrackId());
    updatePlayerUI();
    syncKawarpPlayback();
    try {
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "paused";
      }
    } catch (_) {}
    updateMediaSession();
    bindMediaSession();

    // Re-assert paused after the browser settles (HTMLAudio activity lag)
    const assertPaused = () => {
      if (state.playing) return;
      try {
        navigator.mediaSession.playbackState = "paused";
      } catch (_) {}
    };
    setTimeout(assertPaused, 250);
    setTimeout(assertPaused, 1000);

    setTimeout(() => {
      if (myPauseGen !== pauseStopGen) return;
      try {
        if (src) {
          src.onended = null;
          src.stop();
          src.disconnect();
        }
        if (g) g.disconnect();
      } catch (_) {}
      if (currentSource === src) currentSource = null;
      if (currentGain === g) currentGain = null;
    }, Math.ceil(CLICK_RAMP * 1000) + 8);
    return;
  }

  // ── Resume / start ──
  if (useMediaEl && mediaEl) {
    try {
      // Only unlock when we never successfully played this element yet
      const cur = (typeof activeMedia === "function" && activeMedia()) || mediaEl;
      if (cur.dataset?.unlocked !== "1" && !cur.src) {
        unlockMediaElement().catch(() => {});
      }
      mediaVolRampGen++; // cancel any leftover ramp
      // Only seek if we're actually off
      const want = Number(pauseOffset) || 0;
      const nowT = Number(cur.currentTime) || 0;
      if (Math.abs(nowT - want) > 0.08) {
        try {
          cur.currentTime = want;
        } catch (_) {}
      }
      try {
        cur.volume = effectiveVolume();
      } catch (_) {}
      await cur.play();
      try {
        cur.dataset.unlocked = "1";
      } catch (_) {}
      state.playing = true;
      document.body.classList.add("is-playing");
      markPlayingTrack(getCurrentTrackId());
      updatePlayerUI();
      syncKawarpPlayback();
      if (mediaA && mediaB) {
        bindStreamProgress();
      } else {
        updateMediaProgress();
      }
      try {
        if ("mediaSession" in navigator) {
          navigator.mediaSession.playbackState = "playing";
        }
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
    } catch (err) {
      console.warn("[Noma] media resume failed", err);
    }
    return;
  }

  if (transitioning && decodedBuffer) {
    const sec = Math.max(0.05, getTransitionSec());
    const already = Math.min(sec, Math.max(0, transitionProgress));
    const remaining = Math.max(0.05, sec - already);

    playBuffer(decodedBuffer, pauseOffset);

    if (currentGain && audioCtx) {
      const now = audioCtx.currentTime;
      const startGain = effectiveVolume() * (1 - already / sec);
      currentGain.gain.cancelScheduledValues(now);
      currentGain.gain.setValueAtTime(Math.max(0, startGain), now);
      currentGain.gain.linearRampToValueAtTime(0, now + remaining);
      transitionStartedAt = now - already;
      transitioning = true;
      document.body.classList.add("is-transitioning");
      clearSoftEndTimers();
      softEndTimer = setTimeout(() => {
        softEndTimer = null;
        if (!state.playing) return;
        finishTransition();
      }, remaining * 1000 + 40);
    }
    updatePlayerUI();
    try {
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
    } catch (_) {}
    updateMediaSession();
    bindMediaSession();
    return;
  }

  // BFSTM resume: context still running → instant start at pauseOffset
  if (decodedBuffer) {
    pauseStopGen++; // cancel any delayed stop from pause fade
    bufferCtxSuspended = false;
    ensurePlaybackAudioSession();
    if (isAndroidDevice()) {
      kickAndroidMediaBridgeSync();
    } else {
      try {
        kickSilentShieldSync();
      } catch (_) {}
    }
    await resumeAudio();
    playBuffer(decodedBuffer, pauseOffset);
    try {
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
    } catch (_) {}
    updateMediaSession();
    bindMediaSession();

    // restore soft-end after playBuffer if we had one
    if (softEndRemainMs > 0 || softEndStartRemainMs > 0) {
      const now = audioCtx.currentTime;
      softEndFadeAt = now + softEndStartRemainMs / 1000;
      softEndFadeSec = Math.max(0, (softEndRemainMs - softEndStartRemainMs) / 1000);
      softEndRemainMs = 0;
      softEndStartRemainMs = 0;
      // playBuffer already scheduled soft-end for "off/count"; if you need exact
      // remain times, call rescheduleSoftEndAfterResume() instead of playBuffer's own —
      // simplest: let playBuffer recalculate from pauseOffset (preferred)
      softEndRemainMs = 0;
      softEndStartRemainMs = 0;
    }
    return;
  }

  await unlockMediaElement();
  playCurrent();
  updatePlayerUI();
}

function ensureLyricsCenterPadding() {
  const scroller = $("#fs-lyrics-scroll");
  const list = $("#fs-lyrics-list");
  if (!scroller || !list) return;
  // half viewport → active line can sit exactly in the middle
  const half = Math.max(0, Math.round(scroller.clientHeight / 2));
  list.style.paddingTop = `${half}px`;
  list.style.paddingBottom = `${half}px`;
}

/** Scroll every open queue list so the current row is in view. */
function scrollQueuesToCurrent() {
  if (typeof isQueueUserBusy === "function" && isQueueUserBusy()) return;
  requestAnimationFrame(() => {
    if (typeof isQueueUserBusy === "function" && isQueueUserBusy()) return;
    const panel = $("#queue-panel");
    if (panel && !panel.classList.contains("hidden")) {
      const current = $("#queue-list .queue-item.current");
      current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    if (document.body.classList.contains("fs-queue-open")) {
      $("#fs-queue-list .queue-item.current")?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }
    // Album / playlist track list — skip while user is scrolling the album
    if (!isAlbumUserScrolling()) {
      const row =
        document.querySelector("#track-list .track-row.playing") ||
        document.querySelector(".track-list-scroll .track-row.playing");
      if (row) {
        try {
          row.scrollIntoView({ block: "nearest", behavior: "smooth" });
        } catch (_) {
          row.scrollIntoView(false);
        }
      }
    }
  });
}

function nextTrack(fromNaturalEnd = false) {
  if (state.queue.length === 0) return;

  // Sleep: end of current song
  if (fromNaturalEnd && sleepMode === "end") {
    fireSleepTimer();
    return;
  }

  if (transitioning) {
    cancelTransition(false);
    stopSource();
  }

  const atLast = state.queueIndex >= state.queue.length - 1;

  // Sleep: end of queue (real end — also overrides queueLoop wrap)
  if (fromNaturalEnd && sleepMode === "queue" && atLast) {
    fireSleepTimer();
    return;
  }

  if (atLast && !settings.queueLoop) {
    // Stop after last track (no wrap)
    stopSource();
    state.playing = false;
    document.body.classList.remove("is-playing");
    pauseOffset = 0;
    markPlayingTrack(getCurrentTrackId());
    updatePlayerUI();
    if (fromNaturalEnd) {
      // stay on last track, idle
      const fill = $("#progress-fill");
      if (fill) fill.style.width = "100%";
    }
    return;
  }

  let next = (state.queueIndex + 1) % state.queue.length;

  if (queueDragging && queueDragFrom >= 0 && next === queueDragFrom) {
    if (state.queue.length <= 1) {
      next = state.queueIndex;
    } else {
      next = (next + 1) % state.queue.length;
      if (next === queueDragFrom) {
        next = (next + 1) % state.queue.length;
      }
    }
  }

  state.queueIndex = next;

  if (state.loopMode === "count") {
    state.loopsRemaining = settings.loopTimes;
  } else {
    state.loopsRemaining = 0;
  }
  playCurrent();

  // Manual skip only — not auto-advance at end of song
  if (!fromNaturalEnd) {
    scrollQueuesToCurrent();
  }
}

function prevTrack() {
  if (state.queue.length === 0) return;

  if (transitioning) {
    cancelTransition(false);
    stopSource();
  }

  const pos = getPlaybackPosition();
  const dur =
    (decodedBuffer && decodedBuffer.duration) ||
    state.duration ||
    (mediaEl && mediaEl.duration) ||
    0;

  // Restart current if far enough into the track (works for BFSTM + stream/Credits)
  if (dur > RESTART_THRESHOLD && pos > RESTART_THRESHOLD) {
    pauseOffset = 0;
    if (useMediaEl && mediaEl) {
      const cur = activeMedia() || mediaEl;
      cur.currentTime = 0;
      pauseOffset = 0;
      if (state.playing) {
        cur.play().catch(() => {});
        if (mediaA && mediaB) bindStreamProgress();
        else updateMediaProgress();
      } else {
        const fill = $("#progress-fill");
        if (fill) fill.style.width = "0%";
        const tCur = $("#time-current");
        if (tCur) tCur.textContent = "0:00";
      }
      return;
    }
    if (state.playing && decodedBuffer) {
      playBuffer(decodedBuffer, 0);
    } else {
      $("#progress-fill").style.width = "0%";
      $("#time-current").textContent = "0:00";
    }
    return;
  }

  // Near start: go to previous track
  if (state.queueIndex <= 0) {
    if (settings.queueLoop && state.queue.length > 1) {
      state.queueIndex = state.queue.length - 1;
    } else {
      // no wrap — stay on first, jump to 0:00
      pauseOffset = 0;
      if (useMediaEl && mediaEl) {
        const cur = activeMedia() || mediaEl;
        cur.currentTime = 0;
        if (state.playing) cur.play().catch(() => {});
      } else if (state.playing && decodedBuffer) {
        playBuffer(decodedBuffer, 0);
      } else {
        $("#progress-fill").style.width = "0%";
        $("#time-current").textContent = "0:00";
      }
      return;
    }
  } else {
    state.queueIndex -= 1;
  }

  if (state.loopMode === "count") {
    state.loopsRemaining = settings.loopTimes;
  } else {
    state.loopsRemaining = 0;
  }
  playCurrent();
  scrollQueuesToCurrent(); // always a user action when we reach here
}

function toggleLoop() {
  const modes = ["off", "one", "count"];
  const i = modes.indexOf(state.loopMode);
  state.loopMode = modes[(i + 1) % modes.length];

  if (state.loopMode === "count") {
    state.loopsRemaining = resolveLoopsForQueueItem(state.queue[state.queueIndex]);
  } else {
    state.loopsRemaining = 0;
  }

  updatePlayerUI();

  if (transitioning) return;

  // Stream: only flip HTMLAudio.loop
  if (useMediaEl && mediaEl) {
    mediaEl.loop = state.loopMode === "one" && !(mediaLoopStart > 0);
    lastLoopCycle = -1;
    return;
  }

  // BFSTM: change loop flags on the LIVE source — no stop/restart
  if (!decodedBuffer || !currentSource) return;

  const duration = decodedBuffer.duration;
  const loopStart = getLoopStartSec();
  const wantInfinite = state.loopMode === "one";
  const wantSoftEnd =
    (state.loopMode === "off" || state.loopMode === "count") &&
    (loopStart > 0 || forceFullLoop);

  if (wantInfinite || wantSoftEnd) {
    currentSource.loop = true;
    if (forceFullLoop) {
      currentSource.loopStart = 0;
      currentSource.loopEnd = duration;
    } else if (loopStart > 0) {
      currentSource.loopStart = loopStart;
      currentSource.loopEnd = duration;
    } else {
      currentSource.loopStart = 0;
      currentSource.loopEnd = duration;
    }
  } else {
    currentSource.loop = false;
  }

  lastLoopCycle = -1;

  // Rebuild soft-end schedule from current position (no new BufferSource)
  if (softEndTimer) {
    clearTimeout(softEndTimer);
    softEndTimer = null;
  }
  if (softEndStartTimer) {
    clearTimeout(softEndStartTimer);
    softEndStartTimer = null;
  }
  softEndFadeAt = 0;
  softEndFadeSec = 0;

  // Switching OFF soft-end (→ infinite / no loop) must cancel the already
  // scheduled gain→0 ramp, or the track keeps fading with no transition UI.
  if (!wantSoftEnd && currentGain && audioCtx) {
    const now = audioCtx.currentTime;
    try {
      currentGain.gain.cancelScheduledValues(now);
      currentGain.gain.setValueAtTime(effectiveVolume(), now);
    } catch (_) {}
  }

  if (wantSoftEnd && state.playing && audioCtx && currentGain && !bufferCtxSuspended) {
    const offset = getPlaybackPosition();
    const fadeSec = getTransitionSec();
    let loopsAfterFirst = 0;
    if (state.loopMode === "count") {
      loopsAfterFirst = Math.max(0, state.loopsRemaining);
    }
    const loopLen = forceFullLoop
      ? Math.max(0.001, duration)
      : Math.max(0.001, duration - loopStart);
    const timeToFadeStart =
      Math.max(0.01, duration - offset) + loopsAfterFirst * loopLen;

    softEndFadeAt = audioCtx.currentTime + timeToFadeStart;
    softEndFadeSec = fadeSec;

    const now = audioCtx.currentTime;
    currentGain.gain.cancelScheduledValues(now);
    currentGain.gain.setValueAtTime(effectiveVolume(), now);
    if (fadeSec <= 0) {
      currentGain.gain.setValueAtTime(0, softEndFadeAt);
    } else {
      currentGain.gain.setValueAtTime(effectiveVolume(), softEndFadeAt);
      currentGain.gain.linearRampToValueAtTime(0, softEndFadeAt + fadeSec);
    }

    softEndStartTimer = setTimeout(() => {
      softEndStartTimer = null;
      if (!state.playing || !currentGain) return;
      if (audioCtx && audioCtx.currentTime < softEndFadeAt - 0.05) {
        rescheduleSoftEndAfterResume();
        return;
      }
      transitioning = true;
      transitionStartedAt = softEndFadeAt;
      document.body.classList.add("is-transitioning");
      lastLoopCycle = Math.max(0, lastLoopCycle);
      if (state.loopMode === "count") {
        state.loopsRemaining = 0;
        updatePlayerUI();
      }
      updateProgressUI();
    }, timeToFadeStart * 1000);

    softEndTimer = setTimeout(() => {
      softEndTimer = null;
      if (!state.playing) return;
      if (audioCtx && audioCtx.currentTime < softEndFadeAt + softEndFadeSec - 0.05) {
        rescheduleSoftEndAfterResume();
        return;
      }
      finishTransition();
    }, (timeToFadeStart + Math.max(0, fadeSec)) * 1000 + 40);
  }
}

function toggleQueueLoop() {
  settings.queueLoop = !settings.queueLoop;
  saveSettings();
  updatePlayerUI();
  showToast(settings.queueLoop ? "Queue-Wiederholung an" : "Queue-Wiederholung aus");
}

// ── Loop count quick menu (right-click / long-press on #btn-loop in count mode) ──
let loopMenuCloseTimer = null;

function updateLoopMenuLabels() {
  const plus = $("#loop-menu-plus-label");
  const minus = $("#loop-menu-minus-label");
  const p = settings.loopStepPlus || 1;
  const m = settings.loopStepMinus || 1;
  if (plus) plus.textContent = `${p} Loop${p === 1 ? "" : "s"}`;
  if (minus) minus.textContent = `${m} Loop${m === 1 ? "" : "s"}`;
}

function closeLoopMenu() {
  const menu = $("#loop-menu");
  if (!menu || menu.classList.contains("hidden") || menu.classList.contains("is-closing")) return;
  menu.classList.add("is-closing");
  menu.setAttribute("aria-hidden", "true");
  clearTimeout(loopMenuCloseTimer);
  loopMenuCloseTimer = setTimeout(() => {
    menu.classList.add("hidden");
    menu.classList.remove("is-closing");
  }, 190);
}

function adjustLoopsRemaining(delta) {
  if (state.loopMode !== "count") return;
  const next = Math.min(99, Math.max(0, (state.loopsRemaining || 0) + delta));
  state.loopsRemaining = next;
  updatePlayerUI();

  // Adding loops while already fading → cancel outro and keep playing
  if (transitioning && next > 0) {
    cancelTransition(true);
  }

  // Soft-end was scheduled with the old count — rebuild from current position
  if (!decodedBuffer || !currentSource || useMediaEl) return;

  const duration = decodedBuffer.duration;
  const loopStart = getLoopStartSec();
  const wantSoftEnd =
    (loopStart > 0 || forceFullLoop) &&
    state.playing &&
    audioCtx &&
    currentGain &&
    !bufferCtxSuspended;

  // Kill wall timers + any leftover pause remain
  if (softEndTimer) {
    clearTimeout(softEndTimer);
    softEndTimer = null;
  }
  if (softEndStartTimer) {
    clearTimeout(softEndStartTimer);
    softEndStartTimer = null;
  }
  softEndFadeAt = 0;
  softEndFadeSec = 0;
  softEndRemainMs = 0;
  softEndStartRemainMs = 0;

  // ALWAYS kill old AudioParam automation (this was the bug — old ramp kept firing)
  if (audioCtx && currentGain) {
    const now = audioCtx.currentTime;
    currentGain.gain.cancelScheduledValues(now);
    currentGain.gain.setValueAtTime(effectiveVolume(), now);
  }

  if (!wantSoftEnd) return;
  if (transitioning) return; // still fading out with 0 loops left — let it finish

  // Remaining time in the *current* cycle + full loops after that
  const absoluteElapsed =
    pauseOffset + (audioCtx.currentTime - startTime);
  const loopLen = forceFullLoop
    ? Math.max(0.001, duration)
    : Math.max(0.001, duration - loopStart);

  let remainInCycle;
  if (absoluteElapsed < duration) {
    // Still in first playthrough
    remainInCycle = Math.max(0.01, duration - absoluteElapsed);
  } else {
    const intoLoop = (absoluteElapsed - duration) % loopLen;
    remainInCycle = Math.max(0.01, loopLen - intoLoop);
  }

  const loopsAfter = Math.max(0, state.loopsRemaining);
  const timeToFadeStart = remainInCycle + loopsAfter * loopLen;
  const fadeSec = getTransitionSec();

  softEndFadeAt = audioCtx.currentTime + timeToFadeStart;
  softEndFadeSec = fadeSec;

  if (fadeSec <= 0) {
    currentGain.gain.setValueAtTime(0, softEndFadeAt);
  } else {
    currentGain.gain.setValueAtTime(effectiveVolume(), softEndFadeAt);
    currentGain.gain.linearRampToValueAtTime(0, softEndFadeAt + fadeSec);
  }

  softEndStartTimer = setTimeout(() => {
    softEndStartTimer = null;
    if (!state.playing || !currentGain) return;
    if (audioCtx && audioCtx.currentTime < softEndFadeAt - 0.05) {
      rescheduleSoftEndAfterResume();
      return;
    }
    transitioning = true;
    transitionStartedAt = softEndFadeAt;
    document.body.classList.add("is-transitioning");
    lastLoopCycle = Math.max(0, lastLoopCycle);
    if (state.loopMode === "count") {
      state.loopsRemaining = 0;
      updatePlayerUI();
    }
    updateProgressUI();
  }, timeToFadeStart * 1000);

  softEndTimer = setTimeout(() => {
    softEndTimer = null;
    if (!state.playing) return;
    if (audioCtx && audioCtx.currentTime < softEndFadeAt + softEndFadeSec - 0.05) {
      rescheduleSoftEndAfterResume();
      return;
    }
    finishTransition();
  }, (timeToFadeStart + Math.max(0, fadeSec)) * 1000 + 40);
}

function showLoopMenu(x, y) {
  if (state.loopMode !== "count") return;
  if (!currentTrackSupportsXLoops()) return;
  const menu = $("#loop-menu");
  const btn = $("#btn-loop");
  if (!menu) return;

  // Only one menu on screen
  closeAllPopovers("loop");

  updateLoopMenuLabels();

  clearTimeout(loopMenuCloseTimer);
  menu.classList.remove("is-closing", "hidden");
  menu.setAttribute("aria-hidden", "false");
  menu.style.animation = "none";
  void menu.offsetWidth;
  menu.style.animation = "";

  const menuW = menu.offsetWidth || 200;
  const menuH = menu.offsetHeight || 120;
  const pad = 8;

  let left;
  let top;
  if (btn) {
    const r = btn.getBoundingClientRect();
    // Sit above the button, shifted a bit further right
    left = r.left + 28;
    top = r.top - menuH - pad;
    if (top < pad) {
      top = r.bottom + pad;
    }
  } else {
    left = x;
    top = y - menuH - pad;
    if (top < pad) top = y + pad;
  }

  left = Math.max(pad, Math.min(left, window.innerWidth - menuW - pad));
  top = Math.max(pad, Math.min(top, window.innerHeight - menuH - pad));

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  armClickSuppress?.(500);
}

function bindLoopMenu() {
  const btn = $("#btn-loop");
  const menu = $("#loop-menu");
  if (!btn || !menu || btn.dataset.loopMenuBound === "1") return;
  btn.dataset.loopMenuBound = "1";

  menu.querySelectorAll("[data-loop-delta]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (state.loopMode === "count" && !currentTrackSupportsXLoops()) return;
      if (state.loopMode !== "count") {
        closeLoopMenu();
        return;
      }
      const which = b.dataset.loopDelta;
      if (which === "plus") {
        adjustLoopsRemaining(settings.loopStepPlus || 1);
      } else if (which === "minus") {
        adjustLoopsRemaining(-(settings.loopStepMinus || 1));
      }
      // keep menu open
    });
  });

  // Desktop right-click
  btn.addEventListener("contextmenu", (e) => {
    if (state.loopMode !== "count") return;
    e.preventDefault();
    e.stopPropagation();
    showLoopMenu(e.clientX, e.clientY);
  });

  // Mobile long-press
  let lpTimer = null;
  let lpMoved = false;
  btn.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType === "mouse") return;
      if (state.loopMode !== "count") return;
      lpMoved = false;
      const x = e.clientX;
      const y = e.clientY;
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (lpMoved) return;
        showLoopMenu(x, y);
        armClickSuppress?.(600);
      }, 480);
    },
    { passive: true }
  );
  btn.addEventListener(
    "pointermove",
    (e) => {
      if (!lpTimer) return;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
        lpMoved = true;
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    },
    { passive: true }
  );
  const clearLp = () => {
    if (lpTimer) {
      clearTimeout(lpTimer);
      lpTimer = null;
    }
  };
  btn.addEventListener("pointerup", clearLp, { passive: true });
  btn.addEventListener("pointercancel", clearLp, { passive: true });
  btn.addEventListener("pointerleave", clearLp, { passive: true });

  // Outside click closes (same pattern as context menu)
  document.addEventListener("click", (e) => {
    if (performance.now() < (typeof suppressDocClickUntil !== "undefined" ? suppressDocClickUntil : 0))
      return;
    if (e.target.closest("#loop-menu")) return;
    if (e.target.closest("#btn-loop")) return;
    closeLoopMenu();
  });

  bindPressMinHold(menu);
}

function updatePlayerUI() {
  const playing = state.playing;
  const playIcon = $("#icon-play");
  const pauseIcon = $("#icon-pause");
  if (playIcon && pauseIcon) {
    playIcon.classList.toggle("hidden", playing);
    pauseIcon.classList.toggle("hidden", !playing);
  }
  const loopBtn = $("#btn-loop");
  const xLoopsOk = currentTrackSupportsXLoops();
  const countDisabled = state.loopMode === "count" && !xLoopsOk;
  loopBtn?.classList.toggle("active", state.loopMode !== "off");
  loopBtn?.classList.toggle("is-xloop-disabled", countDisabled);
  loopBtn?.setAttribute("aria-disabled", countDisabled ? "true" : "false");
  if (countDisabled) {
    loopBtn?.setAttribute("data-tip", "Dieser Song hat keinen Loop-Punkt");
    loopBtn?.removeAttribute("title");
  } else {
    loopBtn?.removeAttribute("data-tip");
    loopBtn?.removeAttribute("title");
  }
  $("#btn-shuffle")?.classList.toggle("active", state.shuffle);

  const badge = $("#loop-badge");
  if (badge) {
    if (state.loopMode === "one") {
      badge.textContent = "∞";
      badge.style.fontSize = "1rem";
      badge.classList.remove("hidden");
    } else if (state.loopMode === "count") {
      badge.textContent = String(Math.max(0, state.loopsRemaining));
      badge.style.fontSize = "";
      badge.classList.remove("hidden");
    } else {
      badge.textContent = "";
      badge.classList.add("hidden");
    }
  }

  const qLoopOn = !!settings.queueLoop;
  const qLoopBtns = [
    document.getElementById("queue-loop-btn"),
    document.getElementById("fs-queue-loop-btn"),
  ];
  qLoopBtns.forEach((b) => {
    if (!b) return;
    b.classList.toggle("active", qLoopOn);
    b.setAttribute("aria-pressed", qLoopOn ? "true" : "false");
  });

  // sync lock screen / Control Center — NOT bindMediaSession()
  updateMediaSession();
  markPlayingLibraryCards();
  updateFsLyricsButton();

  // Only react to track changes — not pause/play/loop/shuffle.
  // Defer lyrics rebuild: rich render is heavy on iPad and must NEVER throw
  // into playBuffer / playCurrent (that left audio playing with UI "stopped").
  const lyrKey = trackLyricsKey(state.queue[state.queueIndex]);
  if (lyrKey !== lastLyricsTrackKey) {
    lastLyricsTrackKey = lyrKey;
    requestAnimationFrame(() => {
      try {
        maybeAutoOpenLyrics();
      } catch (err) {
        console.warn("[Noma] maybeAutoOpenLyrics", err);
      }
    });
  }
}

function absoluteAssetUrl(path) {
  if (!path) return new URL(PLACEHOLDER, location.href).href;
  try {
    return new URL(path, location.href).href;
  } catch (_) {
    return path;
  }
}

function bindMediaSession() {
  if (!("mediaSession" in navigator)) return;

  const set = (action, handler) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (_) {}
  };

  // iOS re-enables these after background — clear, then override if it ignores null
  try {
    navigator.mediaSession.setActionHandler("seekbackward", null);
  } catch (_) {}
  try {
    navigator.mediaSession.setActionHandler("seekforward", null);
  } catch (_) {}

  // If the OS still shows ± controls, make them skip tracks (not ±10s)
  set("seekbackward", () => {
    prevTrack();
    updateMediaSession();
  });
  set("seekforward", () => {
    nextTrack();
    updateMediaSession();
  });

  set("play", () => {
    if (state.playing) {
      updateMediaSession();
      return;
    }

    // ── Stream / m4a / opus: play() must stay in this gesture ──
    if (useMediaEl && mediaEl) {
      const cur = (typeof activeMedia === "function" && activeMedia()) || mediaEl;
      try {
        const want = Number(pauseOffset) || 0;
        const nowT = Number(cur.currentTime) || 0;
        if (Math.abs(nowT - want) > 0.08) {
          cur.currentTime = want;
        }
        cur.volume = effectiveVolume();
      } catch (_) {}

      let playPromise;
      try {
        playPromise = cur.play();
      } catch (err) {
        console.warn("[Noma] media session play failed", err);
        void togglePlay();
        return;
      }

      const afterPlay = () => {
        const el = (typeof activeMedia === "function" && activeMedia()) || mediaEl;
        if (el && el.paused) {
          state.playing = false;
          document.body.classList.remove("is-playing");
          try {
            navigator.mediaSession.playbackState = "paused";
          } catch (_) {}
          updatePlayerUI();
          updateMediaSession();
          return;
        }
        state.playing = true;
        document.body.classList.add("is-playing");
        markPlayingTrack(getCurrentTrackId());
        updatePlayerUI();
        syncKawarpPlayback();
        if (mediaA && mediaB) bindStreamProgress();
        else updateMediaProgress();
        startSilentShield().catch(() => {});
        try {
          navigator.mediaSession.playbackState = "playing";
        } catch (_) {}
        updateMediaSession();
        bindMediaSession();
      };

      if (playPromise && typeof playPromise.then === "function") {
        playPromise.then(afterPlay).catch((err) => {
          console.warn("[Noma] media session play failed", err);
          void togglePlay();
        });
      } else {
        afterPlay();
      }
      return;
    }

    // ── BFSTM / Web Audio ──
    // Must resume + start inside this Media Session turn (togglePlay is async
    // and loses the gesture after a stream track left the context suspended).
    if (decodedBuffer && !useMediaEl) {
      pauseStopGen++;
      bufferCtxSuspended = false;
      useMediaEl = false;
      ensurePlaybackAudioSession();
      kickSilentShieldSync();
      try {
        mediaEl?.pause();
        mediaA?.pause();
        mediaB?.pause();
      } catch (_) {}

      const ctx = ensureAudioContext();
      const go = () => {
        try {
          // Mid-outro: restore fade from frozen transitionProgress (don't restart full track)
          if (transitioning && decodedBuffer) {
            const sec = Math.max(0.05, getTransitionSec());
            const already = Math.min(sec, Math.max(0, transitionProgress));
            const remaining = Math.max(0.05, sec - already);
            playBuffer(decodedBuffer, pauseOffset);
            if (currentGain && audioCtx) {
              const now = audioCtx.currentTime;
              const startGain = effectiveVolume() * (1 - already / sec);
              currentGain.gain.cancelScheduledValues(now);
              currentGain.gain.setValueAtTime(Math.max(0, startGain), now);
              currentGain.gain.linearRampToValueAtTime(0, now + remaining);
              transitionStartedAt = now - already;
              transitioning = true;
              document.body.classList.add("is-transitioning");
              clearSoftEndTimers();
              softEndTimer = setTimeout(() => {
                softEndTimer = null;
                if (!state.playing) return;
                finishTransition();
              }, remaining * 1000 + 40);
            }
            updatePlayerUI();
          } else {
            playBuffer(decodedBuffer, pauseOffset);
            startAndroidMediaBridge();
          }
        } catch (err) {
          console.warn("[Noma] media session BFSTM playBuffer failed", err);
          void togglePlay();
          return;
        }
        try {
          navigator.mediaSession.playbackState = "playing";
        } catch (_) {}
        updateMediaSession();
        bindMediaSession();
      };

      // Always call resume() in this handler — no-op if already running
      let resumeP;
      try {
        resumeP = ctx.resume();
      } catch (_) {
        resumeP = Promise.resolve();
      }
      if (resumeP && typeof resumeP.then === "function") {
        resumeP.then(go).catch(() => {
          try {
            go();
          } catch (_) {
            void togglePlay();
          }
        });
      } else {
        go();
      }
      return;
    }

    // Fallback (no buffer yet)
    void togglePlay().then(() => {
      try {
        navigator.mediaSession.playbackState = "playing";
      } catch (_) {}
      updateMediaSession();
      bindMediaSession();
    });
  });

  set("pause", () => {
    // OS may have paused HTMLAudio already; still force our paused state
    if (state.playing) {
      void togglePlay().then(() => {
        try {
          navigator.mediaSession.playbackState = "paused";
        } catch (_) {}
        updateMediaSession();
        bindMediaSession();
      });
      return;
    }
    // Already paused in our state — still kill every HTMLAudio so SMTC
    // doesn't flip back to "playing" (esp. after non-BFSTM → BFSTM).
    try {
      mediaEl?.pause();
      mediaA?.pause();
      mediaB?.pause();
    } catch (_) {}
    hardPausePersistentMedia();
    stopSilentShield();
    stopAndroidMediaBridge();
    clearBgSessionKeepAlive();
    try {
      navigator.mediaSession.playbackState = "paused";
    } catch (_) {}
    updateMediaSession();
  });

  set("previoustrack", () => {
    prevTrack();
    updateMediaSession();
  });

  set("nexttrack", () => {
    nextTrack();
    updateMediaSession();
  });

  set("seekto", (details) => {
    if (!details || !Number.isFinite(details.seekTime)) return;
    if (transitioning) return;
    const t = Math.max(0, details.seekTime);

    if (useMediaEl && mediaEl) {
      const cur = activeMedia() || mediaEl;
      cur.currentTime = t;
      pauseOffset = t;
      if (state.playing) {
        if (mediaA && mediaB) bindStreamProgress();
        else updateMediaProgress();
      }
    } else if (decodedBuffer) {
      if (state.playing) playBuffer(decodedBuffer, t);
      else {
        pauseOffset = t;
        const fill = $("#progress-fill");
        if (fill) fill.style.width = `${(t / decodedBuffer.duration) * 100}%`;
        const tCur = $("#time-current");
        if (tCur) tCur.textContent = formatTime(t);
      }
    }
    updateMediaSession();
  });
}

function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;

  const item = state.queue[state.queueIndex];
  if (!item || state.queueIndex < 0 || !item.track) {
    try {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.metadata = null;
    } catch (_) {}
    return;
  }

  const game = LIBRARY.find((g) => g.id === item.gameId);
  const track = item.track;
  // Always absolute https URL — iOS drops relative artwork
  const coverPath = trackCoverUrl(game, track);
  const cover = absoluteAssetUrl(coverPath);
  const albumLine = trackAlbumLabel(game, track) || game?.short || game?.title || "Noma Music";

  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || "Noma Music",
      artist: albumLine,
      album: albumLine,
      artwork: [
        { src: cover, sizes: "96x96", type: "image/jpeg" },
        { src: cover, sizes: "128x128", type: "image/jpeg" },
        { src: cover, sizes: "192x192", type: "image/jpeg" },
        { src: cover, sizes: "256x256", type: "image/jpeg" },
        { src: cover, sizes: "384x384", type: "image/jpeg" },
        { src: cover, sizes: "512x512", type: "image/jpeg" },
      ],
    });
  } catch (err) {
    console.warn("[Noma] MediaMetadata failed", err);
  }

  try {
    navigator.mediaSession.playbackState = state.playing ? "playing" : "paused";
  } catch (_) {}

  const duration = Math.max(
    0,
    Number(state.duration) ||
      decodedBuffer?.duration ||
      (mediaEl && Number.isFinite(mediaEl.duration) ? mediaEl.duration : 0) ||
      0
  );
  if (!(duration > 0.5)) return;

  let position;
  if (transitioning) {
    position = duration;
  } else if (decodedBuffer || (useMediaEl && mediaEl)) {
    position = getPlaybackPosition();
  } else {
    return;
  }
  if (!Number.isFinite(position)) return;
  position = Math.min(Math.max(0, position), duration);

  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: 1,
      position,
    });
  } catch (_) {}
}

/** Wipe lock-screen session completely (idle / after kill / desync). */
function clearMediaSessionHard() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = "none";
  } catch (_) {}
  try {
    navigator.mediaSession.metadata = null;
  } catch (_) {}
  for (const action of [
    "play",
    "pause",
    "previoustrack",
    "nexttrack",
    "seekto",
    "seekbackward",
    "seekforward",
  ]) {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch (_) {}
  }
}

let lastMediaSessionPosAt = 0;
function maybeUpdateMediaSessionPosition() {
  const now = performance.now();
  if (now - lastMediaSessionPosAt < 800) return;
  lastMediaSessionPosAt = now;
  updateMediaSession();
}

function addPlayNext(game, track) {
  let items = stripQueueDupesForIncoming([
    { gameId: game.id, track, insert: "next" },
  ]);
  if (!items.length) {
    renderQueue();
    return;
  }
  const item = items[0];

  if (state.queueIndex < 0) {
    state.queue = [item];
    state.queueIndex = 0;
    unshuffledQueue = null;
    playCurrent();
    return;
  }

  state.queue.splice(state.queueIndex + 1, 0, item);

  if (state.shuffle && unshuffledQueue) {
    const curId = getCurrentTrackId();
    let i = unshuffledQueue.findIndex((x) => x.track?.id === curId);
    if (i < 0) i = unshuffledQueue.length - 1;
    unshuffledQueue.splice(i + 1, 0, { ...item });
  }

  renderQueue();
}

function addToEnd(game, track) {
  let items = stripQueueDupesForIncoming([
    { gameId: game.id, track, insert: "end" },
  ]);
  if (!items.length) {
    renderQueue();
    return;
  }
  const item = items[0];
  state.queue.push(item);

  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue.push({ ...item });
  }

  if (state.queueIndex < 0) {
    state.queueIndex = 0;
    playCurrent();
  }
  renderQueue();
}

function queueItemKey(it) {
  const t = it?.track;
  const tid =
    t?.id ||
    t?.title ||
    t?.file ||
    t?.fileIos ||
    t?.url ||
    t?.src ||
    "";
  return `${it?.gameId || ""}::${tid}`;
}

/**
 * No-dupes = move: remove old copies (not the playing row), then insert.
 * Only skips the currently playing track from the incoming list.
 * Never clears the whole album/playlist because of one overlap.
 */
function stripQueueDupesForIncoming(incoming) {
  if (!incoming?.length) return incoming || [];
  if (!settings.queueNoDupes) return incoming;

  // unique incoming (keep first of each key)
  const seen = new Set();
  const unique = [];
  for (const it of incoming) {
    const k = queueItemKey(it);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    unique.push(it);
  }

  const keys = new Set([...seen].filter(Boolean));
  const currentKey =
    state.queueIndex >= 0 && state.queue[state.queueIndex]
      ? queueItemKey(state.queue[state.queueIndex])
      : null;

  for (let i = state.queue.length - 1; i >= 0; i--) {
    if (i === state.queueIndex) continue;
    const k = queueItemKey(state.queue[i]);
    if (!k || !keys.has(k)) continue;
    state.queue.splice(i, 1);
    if (state.queueIndex > i) state.queueIndex--;
  }

  if (currentKey && keys.has(currentKey)) {
    return unique.filter((it) => queueItemKey(it) !== currentKey);
  }
  return unique;
}

function albumQueueItems(game) {
  return (game.tracks || []).map((t) => ({
    gameId: game.id,
    track: t,
    insert: null,
  }));
}

function addAlbumPlayNext(game) {
  let items = stripQueueDupesForIncoming(albumQueueItems(game));
  if (!items.length) {
    renderQueue();
    return;
  }
  if (state.queueIndex < 0 || !state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
  } else {
    state.queue.splice(state.queueIndex + 1, 0, ...items);
  }
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue = cloneQueue(state.queue);
  }
  renderQueue();
  updatePlayerUI();
}

function addAlbumToEnd(game) {
  let items = stripQueueDupesForIncoming(albumQueueItems(game));
  if (!items.length) {
    renderQueue();
    return;
  }
  if (!state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
  } else {
    state.queue.push(...items);
  }
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue = cloneQueue(state.queue);
  }
  renderQueue();
  updatePlayerUI();
}

function shuffleAlbumIntoQueue(game) {
  const items = albumQueueItems(game);
  if (!items.length) return;
  shuffleItemsIntoQueueAfterCurrent(items);
  if (state.shuffle && unshuffledQueue) {
    unshuffledQueue = cloneQueue(state.queue);
  }
  renderQueue();
  updatePlayerUI();
}

/** Shuffle `incoming` and interleave into the tail after the current song.
 *  Softly avoids consecutive same gameId (not guaranteed impossible). */
function shuffleItemsIntoQueueAfterCurrent(incoming) {
  let items = incoming.map((x) => ({ ...x }));
  if (!items.length) return;

  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }

  items = stripQueueDupesForIncoming(items);
  if (!items.length) {
    renderQueue();
    return;
  }

  if (state.queueIndex < 0 || !state.queue.length) {
    state.queue = items;
    state.queueIndex = 0;
    playCurrent();
    return;
  }

  const head = state.queue.slice(0, state.queueIndex + 1);
  const tail = state.queue.slice(state.queueIndex + 1);
  const pool = [...tail, ...items];

  // Fisher–Yates whole pool
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  // A few passes to break adjacent same-game pairs when possible
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < pool.length - 1; i++) {
      if (pool[i].gameId !== pool[i + 1].gameId) continue;
      for (let k = i + 2; k < pool.length; k++) {
        const okPrev = i === 0 || pool[k].gameId !== pool[i - 1]?.gameId;
        const okNext = k + 1 >= pool.length || pool[k].gameId !== pool[k + 1]?.gameId;
        if (pool[k].gameId !== pool[i].gameId && okPrev && okNext) {
          [pool[i + 1], pool[k]] = [pool[k], pool[i + 1]];
          break;
        }
      }
    }
  }

  state.queue = [...head, ...pool];
}

/** FS expanded queue: search filter + multi-select (phone-friendly). */
let fsQueueQuery = "";
const fsQueueSelected = new Set(); // indices as numbers
let fsQueueMulti = false;
let queueClipboard = []; // cut songs (full queue items)

function ensureFsQueueChrome() {
  const q = $("#fs-queue");
  if (!q) return;
  const bar = q.querySelector(".fs-queue-bar");
  if (!bar) return;

  if (!bar.querySelector(".fs-queue-search-wrap")) {
    const wrap = document.createElement("div");
    wrap.className = "fs-queue-search-wrap";
    wrap.innerHTML = `
      <div class="fs-queue-search-field">
        <svg class="fs-queue-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>
        </svg>
        <input type="text" class="fs-queue-search" id="fs-queue-search"
          placeholder="In Warteschlange suchen…" autocomplete="off" enterkeyhint="search" />
        <button type="button" class="fs-queue-search-clear hidden" id="fs-queue-search-clear" data-tip="Suche löschen" aria-label="Suche löschen">×</button>
      </div>
    `;
    // Between left controls and right controls if possible
    const right = bar.querySelector(".fs-queue-bar-right");
    if (right) bar.insertBefore(wrap, right);
    else bar.appendChild(wrap);

    const input = wrap.querySelector("#fs-queue-search");
    input?.addEventListener("input", () => {
      fsQueueQuery = (input.value || "").trim().toLowerCase();
      // searching exits multi paint filter but keeps selection keys by index after re-render
      renderQueue();
    });
    input?.addEventListener("click", (e) => e.stopPropagation());
    input?.addEventListener("keydown", (e) => e.stopPropagation());

        const clearBtn = wrap.querySelector("#fs-queue-search-clear");
    const syncClear = () => {
      clearBtn?.classList.toggle("hidden", !(input?.value || "").trim());
    };
    input?.addEventListener("input", () => {
      fsQueueQuery = (input.value || "").trim().toLowerCase();
      syncClear();
      renderQueue();
    });
    // remove the old input listener that only set fsQueueQuery if you still have a duplicate
    clearBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (input) input.value = "";
      fsQueueQuery = "";
      syncClear();
      renderQueue();
      input?.focus();
    });
  }

  if (!bar.querySelector(".fs-queue-multi-bar")) {
    const multi = document.createElement("div");
    multi.className = "fs-queue-multi-bar";
    multi.innerHTML = `
      <button type="button" class="fs-queue-multi-toggle circle-btn" id="fs-queue-multi-toggle"
        data-tip="Mehrfachauswahl" aria-label="Mehrfachauswahl">
        <img src="Assets/Common/multiselect.svg" alt="" width="18" height="18" class="pl-ms-icon" draggable="false">
      </button>
      <button type="button" class="circle-btn is-out" id="fs-queue-multi-add"
        data-tip="Auswahl zu Playlist" aria-label="Auswahl zu Playlist">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
      </button>
      <button type="button" class="circle-btn pl-edit-cancel fs-queue-multi-remove is-out" id="fs-queue-multi-remove"
        data-tip="Auswahl löschen" aria-label="Auswahl löschen">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
      </button>
    `;
    const right = bar.querySelector(".fs-queue-bar-right");
    if (right) bar.insertBefore(multi, right);
    else bar.appendChild(multi);

    $("#fs-queue-multi-toggle")?.addEventListener("click", (e) => {
      e.stopPropagation();
      fsQueueMulti = !fsQueueMulti;
      if (!fsQueueMulti) fsQueueSelected.clear();
      document.body.classList.toggle("fs-queue-multi", fsQueueMulti);
      $("#fs-queue-multi-toggle")?.classList.toggle("is-on", fsQueueMulti);
      // No renderQueue() — keep DOM so checkbox / search width can animate
      document.querySelectorAll("#fs-queue-list .queue-item").forEach((row) => {
        const i = +row.dataset.index;
        row.classList.toggle("is-selected", fsQueueMulti && fsQueueSelected.has(i));
      });
      syncFsQueueMultiChrome();
    });

    $("#fs-queue-multi-remove")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fsQueueSelected.size) return;

      const n = fsQueueSelected.size;
      const title = $("#confirm-title");
      const body = $(".confirm-text") || $("#confirm-overlay .confirm-text");
      const ok = $("#confirm-ok");
      const cancel = $("#confirm-cancel");

      if (title) title.textContent = "Auswahl entfernen?";
      if (body) {
        body.textContent =
          n === 1
            ? "Diesen Song wirklich aus der Warteschlange entfernen?"
            : `${n} Songs wirklich aus der Warteschlange entfernen?`;
      }
      if (ok) ok.textContent = "Entfernen";

      openConfirmOverlay();

      const cleanup = () => {
        closeConfirmOverlay(() => {
          if (ok) ok.textContent = "Leeren";
          if (title) title.textContent = "Warteschlange leeren?";
          if (body) {
            body.textContent =
              "Alle Songs werden entfernt und die Wiedergabe gestoppt.";
          }
          ok?.removeEventListener("click", onOk);
          cancel?.removeEventListener("click", onCancel);
        });
      };

      const onOk = () => {
        const idxs = [...fsQueueSelected].sort((a, b) => b - a);
        const removedCurrent = idxs.includes(state.queueIndex);
        const removedCount = idxs.filter(
          (i) => i >= 0 && i < state.queue.length
        ).length;
        for (const i of idxs) {
          if (i < 0 || i >= state.queue.length) continue;
          state.queue.splice(i, 1);
          if (i < state.queueIndex) state.queueIndex--;
        }
        fsQueueSelected.clear();
        cleanup();
        if (removedCount > 0) {
          showToast?.(
            removedCount === 1
              ? "Song entfernt"
              : `${removedCount} Songs entfernt`
          );
        }
        if (!state.queue.length) {
          resetPlayerToIdle();
          renderQueue();
          syncFsQueueMultiChrome();
          return;
        }
        state.queueIndex = Math.max(
          0,
          Math.min(state.queueIndex, state.queue.length - 1)
        );
        if (removedCurrent) playCurrent();
        renderQueue();
        syncFsQueueMultiChrome();
      };

      const onCancel = () => cleanup();

      ok?.addEventListener("click", onOk);
      cancel?.addEventListener("click", onCancel);
    });

    $("#fs-queue-multi-add")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fsQueueSelected.size) return;
      const tracks = [...fsQueueSelected]
        .sort((a, b) => a - b)
        .map((i) => {
          const it = state.queue[i];
          return it
            ? { gameId: it.gameId, trackId: it.track?.id }
            : null;
        })
        .filter((t) => t?.gameId && t?.trackId);
      if (!tracks.length) return;
      openAddCollectionToPlaylistMenu({
        type: "tracks",
        tracks,
        title: "Auswahl zu Playlist hinzufügen",
      });
    });
  }
  document.body.classList.toggle("fs-queue-multi", fsQueueMulti);
  syncFsQueueMultiChrome();
}

function syncFsQueueMultiChrome() {
  const n = fsQueueSelected.size;
  const show = fsQueueMulti && n > 0;
  const add = $("#fs-queue-multi-add");
  const rem = $("#fs-queue-multi-remove");
  // is-out = animated collapse; never use .hidden here
  add?.classList.toggle("is-out", !show);
  rem?.classList.toggle("is-out", !show);
  add?.classList.remove("hidden");
  rem?.classList.remove("hidden");
  $("#fs-queue-multi-toggle")?.classList.toggle("is-on", fsQueueMulti);
  // search width: tighter only when action chips are visible
  document.body.classList.toggle("fs-queue-multi-actions", show);
}

function renderQueue() {
  invalidateSleepQueueEstimate?.();
  ensureFsQueueChrome();
  const lists = [$("#queue-list"), $("#fs-queue-list")].filter(Boolean);
  if (!lists.length) return;

  // While dragging: only refresh "current" / EQ classes — never destroy the DOM
  if (queueDragging) {
    lists.forEach((list) => {
      list.querySelectorAll(".queue-item").forEach((row) => {
        const i = +row.dataset.index;
        const isCurrent = i === state.queueIndex;
        row.classList.toggle("current", isCurrent);
        row.classList.toggle("audio-on", isCurrent && state.playing);
      });
    });
    return;
  }

  function queueRowHtml(item, i, useLongGameName) {
    const game = LIBRARY.find((g) => g.id === item.gameId);
    const isCurrent = i === state.queueIndex;
    const gameLabel = useLongGameName
      ? trackAlbumLabelFs(game, item.track)
      : (
          item.track?.short ||
          item.track?.albumShort ||
          game?.short ||
          trackAlbumLabel(game, item.track)
        );
    return `
      <li class="queue-item ${isCurrent ? "current" : ""} ${
        isCurrent && state.playing ? "audio-on" : ""
      }"
          data-index="${i}" data-game-id="${item.gameId}" data-track-id="${escapeHtml(
      item.track.id
    )}">
        <span class="q-drag" title="Ziehen" data-drag-handle="1">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 5h2v2H9V5zm0 6h2v2H9v-2zm0 6h2v2H9v-2zm4-12h2v2h-2V5zm0 6h2v2h-2v-2zm0 6h2v2h-2v-2z"/></svg>
        </span>
        <img class="q-cover" src="${escapeHtml(trackCoverUrl(game, item.track) || game?.cover || PLACEHOLDER)}" alt="" draggable="false">
        <span class="q-num">
          <span class="q-check" data-q-check="1" aria-hidden="true"></span>
          <span class="num">${i + 1}</span>
          <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
          <span class="q-hover-play" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          </span>
        </span>
        <div class="q-meta">
          <div class="q-title">${escapeHtml(item.track.title)}</div>
          <div class="q-game muted">${escapeHtml(gameLabel)}</div>
        </div>
        <span class="q-duration" data-track-id="${escapeHtml(item.track.id)}">${
          Number.isFinite(Number(item.track.duration)) && Number(item.track.duration) > 0
            ? formatTime(Number(item.track.duration))
            : "–:––"
        }</span>
        <span class="track-actions q-actions" data-action="menu">⋮</span>
        <button class="q-remove" type="button" data-remove="${i}" title="Entfernen" aria-label="Entfernen">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
        </button>
      </li>`;
  }

  lists.forEach((list) => {
    const useLong = list.id === "fs-queue-list";
    // Keep already-decoded covers so they don't flash on re-render
    // Pool per key so duplicate songs each keep their own <img>
    const coverCache = new Map();
    list.querySelectorAll(".queue-item").forEach((row) => {
      const key = `${row.dataset.gameId}::${row.dataset.trackId}`;
      const img = row.querySelector("img.q-cover");
      if (!key || !img) return;
      if (!coverCache.has(key)) coverCache.set(key, []);
      coverCache.get(key).push(img);
    });

    list.innerHTML = state.queue
      .map((item, i) => queueRowHtml(item, i, useLong))
      .join("");

    list.querySelectorAll(".queue-item").forEach((row) => {
      const key = `${row.dataset.gameId}::${row.dataset.trackId}`;
      const pool = coverCache.get(key);
      const oldImg = pool && pool.length ? pool.shift() : null;
      const newImg = row.querySelector("img.q-cover");
      if (oldImg && newImg && oldImg.src === newImg.src) {
        newImg.replaceWith(oldImg);
      }
    });
  });

  // Duration fill on all lists
  state.queue.forEach(async (item) => {
    if (Number.isFinite(Number(item.track.duration)) && Number(item.track.duration) > 0) return;
    const url = typeof getTrackUrl === "function" ? getTrackUrl(item.track) : item.track.file;
    const sec = await getTrackDuration(url, item.track);
    if (sec == null) return;
    document
      .querySelectorAll(`.q-duration[data-track-id="${CSS.escape(item.track.id)}"]`)
      .forEach((el) => {
        el.textContent = formatTime(sec);
      });
  });

  lists.forEach((list) => {
    // FS list only: text filter + multi selected classes
    if (list.id === "fs-queue-list") {
      const q = fsQueueQuery;
      list.querySelectorAll(".queue-item").forEach((row) => {
        const i = +row.dataset.index;
        const item = state.queue[i];
        const title = (item?.track?.title || "").toLowerCase();
        const game = LIBRARY.find((g) => g.id === item?.gameId);
        const album = (
          item?.track?.short ||
          item?.track?.album ||
          game?.short ||
          game?.title ||
          ""
        ).toLowerCase();
        const match = !q || title.includes(q) || album.includes(q);
        row.style.display = match ? "" : "none";
        row.classList.toggle("is-selected", fsQueueSelected.has(i));
      });
    }
    bindQueueItemEvents(list);
  });
  // NO scrollIntoView here — only when opening the panel / fs queue
  bindAllScrollFades();
}

function bindQueueItemEvents(list) {
  if (!list) return;

  // Click row → play / toggle (or multi-select / search jump in FS queue)
  list.querySelectorAll(".queue-item").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (row.dataset.suppressClick === "1") {
        delete row.dataset.suppressClick;
        return;
      }
      if (
        e.target.closest(".q-drag") ||
        e.target.closest(".q-remove") ||
        e.target.closest(".track-actions")
      ) {
        return;
      }
      const i = +row.dataset.index;
      const isFsList = list.id === "fs-queue-list";

      // Multi-select mode (FS queue): toggle selection, never start playback
      if (isFsList && fsQueueMulti) {
        if (fsQueueSelected.has(i)) fsQueueSelected.delete(i);
        else fsQueueSelected.add(i);
        row.classList.toggle("is-selected", fsQueueSelected.has(i));
        syncFsQueueMultiChrome();
        return;
      }

      // Search hit in FS queue: clear filter, scroll to that row — do NOT play / seek
      if (isFsList && fsQueueQuery) {
        const jumpTo = i;
        fsQueueQuery = "";
        const inp = $("#fs-queue-search");
        if (inp) inp.value = "";
        renderQueue();
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const row = document.querySelector(
              `#fs-queue-list .queue-item[data-index="${jumpTo}"]`
            );
            if (!row) return;
            const scroller = $("#fs-queue-list") || row.parentElement;
            let flashed = false;
            const startFlash = () => {
              if (flashed || !row.isConnected) return;
              flashed = true;
              row.classList.remove("q-search-flash");
              void row.offsetWidth;
              row.classList.add("q-search-flash");
              setTimeout(() => row.classList.remove("q-search-flash"), 1400);
            };
            // Prefer scrollend so flash starts when the row has arrived
            const onScrollEnd = () => {
              scroller?.removeEventListener("scrollend", onScrollEnd);
              startFlash();
            };
            scroller?.addEventListener("scrollend", onScrollEnd, { once: true });
            row.scrollIntoView({ block: "center", behavior: "smooth" });
            // Fallback: already in view / no scrollend support / stuck scroll
            setTimeout(() => {
              scroller?.removeEventListener("scrollend", onScrollEnd);
              startFlash();
            }, 500);
          });
        });
        return;
      }

      if (i === state.queueIndex) {
        togglePlay();
      } else {
        state.queueIndex = i;
        if (state.loopMode === "count") {
          state.loopsRemaining = settings.loopTimes;
        } else {
          state.loopsRemaining = 0;
        }
        playCurrent();
      }
      renderQueue();
    });

    // Right-click → same context menu as game list
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const item = state.queue[+row.dataset.index];
      if (!item) return;
      const game = LIBRARY.find((g) => g.id === item.gameId);
      if (!game) return;
      showContextMenu(e.clientX, e.clientY, {
        game,
        track: item.track,
        fromQueue: true,
        queueIndex: +row.dataset.index,
      });
    });

    // Long-press → context menu (mobile)
    let lpTimer = null;
    let lpMoved = false;

    row.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse") return;
        if (e.button != null && e.button !== 0) return;
        if (
          e.target.closest(".q-drag") ||
          e.target.closest(".q-remove") ||
          e.target.closest(".track-actions")
        ) {
          return;
        }
        lpMoved = false;
        const x = e.clientX;
        const y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          const item = state.queue[+row.dataset.index];
          if (!item) return;
          const game = LIBRARY.find((g) => g.id === item.gameId);
          if (!game) return;
          showContextMenu(x, y, {
            game,
            track: item.track,
            fromQueue: true,
            queueIndex: +row.dataset.index,
          });
          row.dataset.suppressClick = "1";
        }, 480);
      },
      { passive: true }
    );

    row.addEventListener(
      "pointermove",
      (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      },
      { passive: true }
    );

    const cancelLp = () => {
      if (lpTimer) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    };
    row.addEventListener("pointerup", cancelLp);
    row.addEventListener("pointercancel", cancelLp);
    row.addEventListener("lostpointercapture", cancelLp);
  });

  // ⋮ button (toggle)
  list.querySelectorAll(".track-actions").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const row = btn.closest(".queue-item");
      const item = state.queue[+row.dataset.index];
      if (!item) return;
      const game = LIBRARY.find((g) => g.id === item.gameId);
      if (!game) return;
      const rect = btn.getBoundingClientRect();
      showContextMenu(
        rect.left,
        rect.bottom + 4,
        { game, track: item.track, fromQueue: true, queueIndex: +row.dataset.index },
        btn
      );
    });
  });

  // Remove
  list.querySelectorAll(".q-remove").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeFromQueue(+btn.dataset.remove);
    });
  });

  // Pointer drag (desktop + mobile)
  bindQueuePointerDrag(list);
}

function bindQueuePointerDrag(list) {
  let dragFrom = -1;
  let draggingEl = null;
  let ghost = null;
  let startY = 0;
  let moved = false;
  let lastClientY = 0;
  let lastClientX = 0;
  let dropIndex = -1; // insert-before index in state.queue
  let lastDropIndex = -2;
  let scrollRaf = null;
  let slotEl = null;

  function makeGhost(row) {
    const item = state.queue[+row.dataset.index];
    if (!item) return null;
    const game = LIBRARY.find((g) => g.id === item.gameId);
    const el = document.createElement("div");
    el.className = "queue-drag-ghost";
    el.innerHTML = `
      <img src="${game?.cover || PLACEHOLDER}" alt="">
      <div>
        <div class="ghost-title">${escapeHtml(item.track.title)}</div>
        <div class="ghost-sub">${escapeHtml(game?.short || "")}</div>
      </div>
      <span class="ghost-sub">${row.querySelector(".q-duration")?.textContent || ""}</span>
    `;
    document.body.appendChild(el);
    return el;
  }

  function moveGhost(clientX, clientY) {
    if (!ghost) return;
    ghost.style.left = `${clientX}px`;
    ghost.style.top = `${clientY}px`;
  }

  function ensureSlot() {
    if (slotEl && slotEl.parentNode === list) return slotEl;
    slotEl = document.createElement("li");
    slotEl.className = "queue-drop-slot";
    slotEl.setAttribute("aria-hidden", "true");
    return slotEl;
  }

  function clearGapVisual() {
    list.querySelectorAll(".queue-item").forEach((el) => {
      el.classList.remove("drag-gap-before", "drag-gap-after", "drag-over");
    });
    if (slotEl && slotEl.parentNode) {
      slotEl.classList.remove("active");
      slotEl.remove();
    }
  }

  /** dropIndex = index in state.queue to insert BEFORE (0..length) */
  function computeDropIndex(clientY) {
    const rows = [...list.querySelectorAll(".queue-item:not(.dragging)")];
    if (!rows.length) return 0;

    const first = rows[0].getBoundingClientRect();
    if (clientY < first.top + first.height * 0.4) {
      return +rows[0].dataset.index;
    }

    const last = rows[rows.length - 1].getBoundingClientRect();
    if (clientY > last.bottom - last.height * 0.4) {
      return +rows[rows.length - 1].dataset.index + 1;
    }

    for (const row of rows) {
      const r = row.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) {
        const mid = r.top + r.height / 2;
        return clientY < mid ? +row.dataset.index : +row.dataset.index + 1;
      }
    }

    // nearest
    let best = rows[0];
    let bestDist = Infinity;
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      const cy = (r.top + r.bottom) / 2;
      const d = Math.abs(clientY - cy);
      if (d < bestDist) {
        bestDist = d;
        best = row;
      }
    }
    const r = best.getBoundingClientRect();
    return clientY < r.top + r.height / 2
      ? +best.dataset.index
      : +best.dataset.index + 1;
  }

  function placeSlot(insertBeforeIndex) {
    // Only touch DOM when the index actually changes → no jitter
    if (insertBeforeIndex === lastDropIndex) return;
      // Same position as current item → no visual gap (still allow drop back)
      if (insertBeforeIndex === dragFrom || insertBeforeIndex === dragFrom + 1) {
        clearGapVisual();
        dropIndex = insertBeforeIndex;
        lastDropIndex = insertBeforeIndex;
        return;
      }
    lastDropIndex = insertBeforeIndex;
    dropIndex = insertBeforeIndex;

    const slot = ensureSlot();
    if (!slot.classList.contains("active")) slot.classList.add("active");
    // only move node if parent/anchor would change
    const rows = [...list.querySelectorAll(".queue-item:not(.dragging)")];
    let anchor = null;
    for (const row of rows) {
      if (+row.dataset.index >= insertBeforeIndex) {
        anchor = row;
        break;
      }
    }
    const next = anchor || null;
    if (slot.parentNode === list && slot.nextSibling === next) {
      dropIndex = insertBeforeIndex;
      lastDropIndex = insertBeforeIndex;
      return; // already correct — no DOM write
    }
    clearGapVisual();
    slot.classList.add("active");

    for (const row of rows) {
      if (+row.dataset.index >= insertBeforeIndex) {
        anchor = row;
        break;
      }
    }
    if (anchor) {
      list.insertBefore(slot, anchor);
    } else {
      list.appendChild(slot);
  }
}

  function stopAutoScroll() {
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = null;
    }
  }

  function startAutoScroll() {
    stopAutoScroll();
    const tick = () => {
      if (dragFrom < 0) {
        stopAutoScroll();
        return;
      }
      const scrolled = autoScrollQueue(lastClientY, list);
      // only recompute drop target after scroll moved the list;
      // skip preview while auto-scroll is fast
      if (scrolled && !_queueScrollSkipPreview) {
        placeSlot(computeDropIndex(lastClientY));
      }
      scrollRaf = requestAnimationFrame(tick);
    };
    scrollRaf = requestAnimationFrame(tick);
  }

    function clearDrag() {
    stopAutoScroll();
    clearGapVisual();
    list.querySelectorAll(".queue-item").forEach((el) => {
      el.classList.remove("dragging");
    });
    // remove ALL ghosts (stale ones from lost pointer events)
    document.querySelectorAll(".queue-drag-ghost").forEach((g) => g.remove());
    ghost = null;
    dragFrom = -1;
    queueDragFrom = -1;
    queueDragging = false;
    draggingEl = null;
    moved = false;
    dropIndex = -1;
    lastDropIndex = -2;
  }

  list.querySelectorAll(".q-drag").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      const row = handle.closest(".queue-item");
      if (!row) return;

      hideContextMenu?.();
      contextMenu?.classList.add("hidden");

      dragFrom = +row.dataset.index;
      queueDragFrom = dragFrom;
      queueDragging = true;
      draggingEl = row;
      startY = e.clientY;
      lastClientY = e.clientY;
      lastClientX = e.clientX;
      moved = false;
      dropIndex = -1;
      lastDropIndex = -2;
      row.classList.add("dragging");

      document.querySelectorAll(".queue-drag-ghost").forEach((g) => g.remove());
      ghost = null;
      ghost = makeGhost(row);
      moveGhost(e.clientX, e.clientY);
      startAutoScroll();

      handle.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });

    handle.addEventListener("pointermove", (e) => {
      if (dragFrom < 0 || !draggingEl) return;
      if (Math.abs(e.clientY - startY) > 4) moved = true;

      lastClientX = e.clientX;
      lastClientY = e.clientY;
      moveGhost(e.clientX, e.clientY);
      placeSlot(computeDropIndex(e.clientY));
    });

    handle.addEventListener("pointerup", (e) => {
      if (dragFrom < 0) return;

      const from = dragFrom;
      let to = -1;

      if (moved) {
        placeSlot(computeDropIndex(e.clientY));
        to = dropIndex;
      }

      // freeze scroll so removing the slot doesn't jump the list
      const savedScroll = list.scrollTop;

      clearDrag();

      // `to` is insert-BEFORE index from computeDropIndex.
      // reorderQueue adjusts for removals — do NOT subtract here (double-adjust bug when dragging down).
      if (to >= 0 && to !== from && to !== from + 1) {
        reorderQueue(from, to, true);
      } else {
        renderQueue();
      }

      // restore after DOM rebuild
      list.scrollTop = savedScroll;
      requestAnimationFrame(() => {
        list.scrollTop = savedScroll;
      });
    });

    handle.addEventListener("pointercancel", () => {
      clearDrag();
      renderQueue();
    });

    handle.addEventListener("lostpointercapture", () => {
      if (dragFrom < 0) return;
      clearDrag();
      renderQueue();
    });
  });
}

let _queueEdgeHoldMs = 0;
let _queueEdgeLastTs = 0;
let _queueScrollSkipPreview = false;

function autoScrollQueue(clientY, listEl) {
  const list = listEl || $("#queue-list") || $("#fs-queue-list");
  if (!list) return false;
  const rect = list.getBoundingClientRect();
  const edge = 56;
  const baseMax = 14;
  const now = performance.now();
  const dt = _queueEdgeLastTs ? Math.min(50, now - _queueEdgeLastTs) : 16;
  _queueEdgeLastTs = now;

  let inEdge = false;
  let dir = 0;
  if (clientY < rect.top + edge) {
    inEdge = true;
    dir = -1;
  } else if (clientY > rect.bottom - edge) {
    inEdge = true;
    dir = 1;
  }

  if (!inEdge) {
    _queueEdgeHoldMs = 0;
    _queueScrollSkipPreview = false;
    return false;
  }

  _queueEdgeHoldMs += dt;
  // ramp: hold longer → faster (up to ~4× after ~1.2s)
  const boost = 1 + Math.min(3, _queueEdgeHoldMs / 400);
  const depth =
    dir < 0
      ? 1 - (clientY - rect.top) / edge
      : 1 - (rect.bottom - clientY) / edge;
  const maxStep = baseMax * boost;
  const delta = dir * Math.max(4, Math.round(maxStep * Math.min(1, Math.max(0, depth))));

  // skip blue drop-preview while scrolling fast so the queue doesn't grow from previews
  _queueScrollSkipPreview = Math.abs(delta) >= 18;

  const before = list.scrollTop;
  list.scrollTop += delta;
  return list.scrollTop !== before;
}


function reorderQueue(from, to, flash = false) {
  if (from === to || from < 0 || to < 0) {
    renderQueue();
    return;
  }
  const list = $("#queue-list");
  const fsList = $("#fs-queue-list");
  const savedScroll = list ? list.scrollTop : 0;
  const savedFsScroll = fsList ? fsList.scrollTop : 0;

  // Multi-select: drag any selected row → move the whole selection as one block
  let movingIdxs = [from];
  if (
    fsQueueMulti &&
    fsQueueSelected.size > 1 &&
    fsQueueSelected.has(from)
  ) {
    movingIdxs = [...fsQueueSelected].sort((a, b) => a - b);
  }

  const currentId =
    state.queueIndex >= 0
      ? `${state.queue[state.queueIndex]?.gameId}::${state.queue[state.queueIndex]?.track?.id}`
      : null;

  const moving = movingIdxs.map((i) => state.queue[i]).filter(Boolean);
  // Remove from high → low so indices stay valid
  for (let k = movingIdxs.length - 1; k >= 0; k--) {
    state.queue.splice(movingIdxs[k], 1);
  }
  // Adjust insert index after removals before `to`
  let insertAt = to;
  for (const i of movingIdxs) {
    if (i < to) insertAt--;
  }
  insertAt = Math.max(0, Math.min(insertAt, state.queue.length));
  state.queue.splice(insertAt, 0, ...moving);

  // Restore current index by identity
  if (currentId) {
    const ni = state.queue.findIndex(
      (it) => `${it.gameId}::${it.track?.id}` === currentId
    );
    if (ni >= 0) state.queueIndex = ni;
  }

  // Keep multi selection on the moved block
  if (fsQueueMulti && moving.length) {
    fsQueueSelected.clear();
    for (let k = 0; k < moving.length; k++) fsQueueSelected.add(insertAt + k);
  }

  renderQueue();

  if (list) list.scrollTop = savedScroll;
  if (fsList) fsList.scrollTop = savedFsScroll;

  if (list) {
    list.scrollTop = savedScroll;
    requestAnimationFrame(() => {
      list.scrollTop = savedScroll;
    });
  }

  if (flash) {
    // Flash the actual final indices (after removal adjust), not the raw `to`
    const flashFrom = insertAt;
    const flashTo = insertAt + Math.max(1, moving.length) - 1;
    requestAnimationFrame(() => {
      for (let idx = flashFrom; idx <= flashTo; idx++) {
        document
          .querySelectorAll(
            `#queue-list .queue-item[data-index="${idx}"], #fs-queue-list .queue-item[data-index="${idx}"]`
          )
          .forEach((row) => {
            row.classList.remove("drop-flash");
            void row.offsetWidth;
            row.classList.add("drop-flash");
            row.addEventListener(
              "animationend",
              () => row.classList.remove("drop-flash"),
              { once: true }
            );
          });
      }
    });
  }
}

function removeFromQueue(index) {
  if (index < 0 || index >= state.queue.length) return;

  const removedId = state.queue[index]?.track?.id ?? null;
  const wasCurrent = index === state.queueIndex;
  state.queue.splice(index, 1);

  if (state.queue.length === 0) {
    resetPlayerToIdle();
    return;
  }

  if (wasCurrent) {
    state.queueIndex = Math.min(index, state.queue.length - 1);
    playCurrent();
  } else if (index < state.queueIndex) {
    state.queueIndex--;
  }

  if (state.shuffle && unshuffledQueue && removedId) {
    const ui = unshuffledQueue.findIndex((x) => x.track?.id === removedId);
    if (ui >= 0) unshuffledQueue.splice(ui, 1);
  }

  renderQueue();
}

function isQueuePanelOpen() {
  const panel = $("#queue-panel");
  return (
    panel &&
    !panel.classList.contains("hidden") &&
    !panel.classList.contains("is-closing")
  );
}

function isFsExpandedOpen() {
  return document.body.classList.contains("fs-queue-open");
}

function openQueuePanel({ animate = true } = {}) {
  const panel = $("#queue-panel");
  if (!panel) return;

  // Fullscreen only has the big queue — never the small floating one
  if (document.body.classList.contains("fs-open") && !isFsExpandedOpen()) {
    setFsQueueOpen(true);
    return;
  }

  if (isFsExpandedOpen()) {
    renderQueue();
    requestAnimationFrame(() => {
      $("#fs-queue-list .queue-item.current")?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
    return;
  }

  // Already open → only refresh, no second open animation
  if (isQueuePanelOpen()) {
    renderQueue();
    return;
  }

  clearTimeout(queuePanelCloseTimer);
  panel.classList.remove("hidden", "is-closing");

  if (animate) {
    panel.style.animation = "none";
    void panel.offsetWidth;
    panel.style.animation = "";
  } else {
    // Instant show (collapse from expanded / FS enter with small prefer)
    panel.style.animation = "none";
  }

  renderQueue();
  requestAnimationFrame(() => {
    const list = $("#queue-list");
    const cur = list?.querySelector(".queue-item.current");
    if (cur && list) {
      // instant scroll — smooth scroll fights animations on iPad
      const top =
        cur.offsetTop - list.clientHeight / 2 + cur.clientHeight / 2;
      list.scrollTop = Math.max(0, top);
    }
  });
}

function closeQueuePanel({ animate = true } = {}) {
  const panel = $("#queue-panel");
  if (!panel || panel.classList.contains("hidden")) return;

  clearTimeout(queuePanelCloseTimer);

  if (!animate) {
    panel.classList.add("hidden");
    panel.classList.remove("is-closing");
    return;
  }

  panel.classList.add("is-closing");
  queuePanelCloseTimer = setTimeout(() => {
    panel.classList.add("hidden");
    panel.classList.remove("is-closing");
  }, 280);
}

/** Fully close any queue UI (floating + expanded). Saves preference. */
function closeAnyQueue({ remember = true } = {}) {
  if (remember) {
    // last mode: expanded vs floating vs closed
    if (isFsExpandedOpen()) {
      fsQueuePreferOpen = true; // expanded was the active UI
    } else if (isQueuePanelOpen()) {
      fsQueuePreferOpen = false; // floating was active
    }
    // if both closed, leave fsQueuePreferOpen as-is
  }
  
  document.body.classList.remove("fs-queue-open");
  const fsQ = $("#fs-queue");
  if (fsQ) fsQ.setAttribute("aria-hidden", "true");

  const expandBtn = $("#queue-fs-expand");
  if (expandBtn) {
    expandBtn.setAttribute("aria-expanded", "false");
    expandBtn.title = "Große Warteschlange";
  }

  closeQueuePanel({ animate: true });
}

function setFsQueueOpen(open) {
  if (open && (state.queue.length === 0 || state.queueIndex < 0)) {
    open = false;
  }

  if (open) {
    // exclusive with expanded lyrics
    setFsLyricsOpen(false);
  }

  const wasOpen = document.body.classList.contains("fs-queue-open");

  if (open) {
    document.body.classList.remove("fs-title-lock");
    document.body.classList.add("fs-queue-open");
  } else {
    // lock title to one line for the whole close animation
    if (wasOpen) {
      document.body.classList.add("fs-title-lock");
      setTimeout(() => {
        document.body.classList.remove("fs-title-lock");
      }, 560);
    }
    document.body.classList.remove("fs-queue-open");
  }

  // Chip: blue when expanded queue is open (same as lyrics)
  const chip = $("#btn-fs-queue-chip");
  if (chip) {
    chip.setAttribute("aria-pressed", open ? "true" : "false");
    chip.classList.toggle("is-active", !!open);
  }
  // Clear lyrics active when expanded queue is open
  if (open) {
    const lyBtn = $("#btn-fs-lyrics");
    if (lyBtn) {
      lyBtn.classList.remove("active");
      lyBtn.setAttribute("aria-pressed", "false");
    }
  } else if (typeof currentTrackHasLyrics === "function") {
    // restore mild-blue prefer state if needed
    const lyBtn = $("#btn-fs-lyrics");
    if (lyBtn && !currentTrackHasLyrics() && lyricsPreferOpen) {
      lyBtn.classList.add("active");
      lyBtn.setAttribute("aria-pressed", "true");
    }
  }

  const expandBtn = $("#queue-fs-expand");
  if (expandBtn) {
    expandBtn.setAttribute("aria-expanded", open ? "true" : "false");
    expandBtn.title = open ? "Kleine Warteschlange" : "Große Warteschlange";
  }
  const fsQ = $("#fs-queue");
  if (fsQ) fsQ.setAttribute("aria-hidden", open ? "false" : "true");

  if (!open) {
    fsQueueQuery = "";
    fsQueueMulti = false;
    fsQueueSelected.clear();
    document.body.classList.remove("fs-queue-multi");
    const inp = $("#fs-queue-search");
    if (inp) inp.value = "";
    syncFsQueueMultiChrome?.();
  }

  if (open) {
    closeQueuePanel({ animate: false });
    renderQueue();
    requestAnimationFrame(() => {
      $("#fs-queue-list .queue-item.current")?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  } else if (wasOpen) {
    // caller decides floating vs closed
  }
}

/** Arrow on expanded bar / floating header: expand ↔ collapse-to-small */
function toggleFsQueueMode() {
  if (!document.body.classList.contains("fs-open")) return;
  if (state.queue.length === 0 || state.queueIndex < 0) {
    fsQueuePreferOpen = true;
    setFsQueueOpen(false);
    closeQueuePanel({ animate: false });
    return;
  }

  const willExpand = !document.body.classList.contains("fs-queue-open");
  if (willExpand) {
    fsQueuePreferOpen = true;
    setFsQueueOpen(true);
  } else {
    // Collapse → small: no second open animation (same place / less work on iPad)
    fsQueuePreferOpen = false;
    setFsQueueOpen(false);
    openQueuePanel({ animate: false });
  }
}

function isFsQueueBusy() {
  return !!(
    document.querySelector(".queue-item.dragging") ||
    document.querySelector(".queue-drag-ghost") ||
    document.querySelector("#fs-queue-list .dragging")
  );
}

/** True while user is dragging a queue row or recently scrolled a queue list. */
let queueUserScrollUntil = 0;
function isQueueUserBusy() {
  if (performance.now() < queueUserScrollUntil) return true;
  return !!(
    document.querySelector(".queue-item.dragging") ||
    document.querySelector(".queue-drag-ghost") ||
    document.querySelector("#queue-list .dragging") ||
    document.querySelector("#fs-queue-list .dragging") ||
    document.querySelector("#queue-list.queue-is-scrolling") ||
    document.querySelector("#fs-queue-list.queue-is-scrolling")
  );
}

function armQueueUserScroll(ms = 1200) {
  queueUserScrollUntil = performance.now() + ms;
}

let albumUserScrollUntil = 0;
function armAlbumUserScroll(ms = 1200) {
  albumUserScrollUntil = performance.now() + ms;
}
function isAlbumUserScrolling() {
  return performance.now() < albumUserScrollUntil;
}

function setFsLyricsOpen(open, { fromUser = false } = {}) {
  if (open) {
    if (!document.body.classList.contains("fs-open")) open = false;
    if (!currentTrackHasLyrics()) open = false;
    if (isFsQueueBusy()) open = false; // no open while queue drag/scroll-reorder
  }

  if (fromUser) {
    // only manual mic toggles the preference
    lyricsPreferOpen = !!open;
  }

  if (open) {
    // add lyrics BEFORE removing queue → no padding collapse frame
    document.body.classList.add("fs-lyrics-open");
    document.body.classList.remove("fs-queue-open");
    const expandBtn = $("#queue-fs-expand");
    if (expandBtn) {
      expandBtn.setAttribute("aria-expanded", "false");
      expandBtn.title = "Große Warteschlange";
    }
    const fsQ = $("#fs-queue");
    if (fsQ) fsQ.setAttribute("aria-hidden", "true");
    closeQueuePanel({ animate: false });
  } else {
    const wasLyrics = document.body.classList.contains("fs-lyrics-open");
    if (wasLyrics) {
      document.body.classList.add("fs-title-lock");
      setTimeout(() => {
        document.body.classList.remove("fs-title-lock");
      }, 450);
    }
    document.body.classList.remove("fs-lyrics-open");
    document.body.classList.remove("fs-lyrics-scrolling");
  }

  const panel = $("#fs-lyrics");
  if (panel) panel.setAttribute("aria-hidden", open ? "false" : "true");

  const btn = $("#btn-fs-lyrics");
  if (btn) {
    const has =
      typeof currentTrackHasLyrics === "function" && currentTrackHasLyrics();
    // Stay mild-blue when no lyrics but user still wants them next time
    const preferShow = !open && !has && !!lyricsPreferOpen;
    btn.classList.toggle("active", !!open || preferShow);
    btn.setAttribute("aria-pressed", open || preferShow ? "true" : "false");
  }

  // Queue chip must never stay blue while lyrics are open (mobile FS)
  const qChip = $("#btn-fs-queue-chip");
  if (qChip) {
    const qOpen = !!open
      ? false
      : document.body.classList.contains("fs-queue-open");
    qChip.classList.toggle("is-active", qOpen);
    qChip.setAttribute("aria-pressed", qOpen ? "true" : "false");
  }
  if (open && typeof closeQueuePanel === "function") {
    closeQueuePanel({ animate: false });
  }

  if (open) {
    renderFsLyrics();
    lyricsActiveIndex = -1;
    requestAnimationFrame(() => {
      ensureLyricsCenterPadding();
      updateFsLyricsHighlight(true);
    });
  }
}

/** New song: jump back to the top right away (no scroll animation from the old position). */
function resetLyricsScrollToTop() {
  const scroller = $("#fs-lyrics-scroll");
  if (!scroller) return;
  cancelLyricsProgrammaticScroll();
  lyricsUserScrollUntil = 0;
  lyricsLastScrollTarget = null;
  lyricsProgrammaticScroll = true;
  lyricsIgnoreScrollUntil = Date.now() + 160;
  scroller.scrollTop = 0;
  clearTimeout(window.__lyricsProgTimer);
  window.__lyricsProgTimer = setTimeout(() => {
    lyricsProgrammaticScroll = false;
  }, 50);
}

/** Call whenever the current track changes (and after updateFsLyricsButton). */
function maybeAutoOpenLyrics() {
  if (!document.body.classList.contains("fs-open")) return;
  if (settings.lyricsAutoOpen === false) return;
  if (!lyricsPreferOpen) return;
  if (!currentTrackHasLyrics()) {
    setFsLyricsOpen(false);
    return;
  }
  if (isFsQueueBusy()) return;

  if (document.body.classList.contains("fs-lyrics-open")) {
    // Track changed while open → rebuild once, no extra open animation
    try {
      renderFsLyrics();
    } catch (err) {
      console.warn("[Noma] renderFsLyrics (track change)", err);
    }
    lyricsActiveIndex = -1;
    lyricsUserScrollUntil = 0;
    resetLyricsScrollToTop();
    document.body.classList.remove("fs-lyrics-scrolling");
    requestAnimationFrame(() => {
      try {
        ensureLyricsCenterPadding();
        updateFsLyricsHighlight(true);
      } catch (_) {}
    });
    return;
  }
  try {
    setFsLyricsOpen(true);
  } catch (err) {
    console.warn("[Noma] setFsLyricsOpen", err);
  }
}
function updateFsLyricsButton() {
  const btn = $("#btn-fs-lyrics");
  if (!btn) return;
  const inFs = document.body.classList.contains("fs-open");
  btn.classList.toggle("hidden", !inFs);
  const has = currentTrackHasLyrics();
  // Keep clickable when greyed — click toggles “open next time”
  btn.disabled = false;
  btn.classList.toggle("is-disabled", !has);
  btn.setAttribute("aria-disabled", has ? "false" : "true");
  if (!has && document.body.classList.contains("fs-lyrics-open")) {
    setFsLyricsOpen(false);
  }
  // Color: open panel, or (no lyrics + prefer next) stays blue so state is visible
  const open = document.body.classList.contains("fs-lyrics-open");
  const preferShow = !has && !!lyricsPreferOpen;
  btn.classList.toggle("active", open || preferShow);
  btn.setAttribute("aria-pressed", open || preferShow ? "true" : "false");
}

function formatLyricLineHtml(text) {
  // Keep lyrics.json as-is; swap symbols only in the DOM
  let s = escapeHtml(String(text ?? ""));
  s = s.replace(
    /♪/g,
    `<img class="lyric-inline-icon" src="/Assets/Common/note.svg" alt="" aria-hidden="true">`
  );
  s = s.replace(
    /⇄/g,
    `<img class="lyric-inline-icon" src="/Assets/Common/loop.svg" alt="" aria-hidden="true">`
  );
  return s;
}

function renderFsLyrics() {
  const list = $("#fs-lyrics-list");
  if (!list) return;
  const data = getLyricsForQueueItem(state.queue[state.queueIndex]);
  if (!data?.lines?.length) {
    list.innerHTML = `<div class="fs-lyrics-line" style="opacity:0.5">Keine Lyrics</div>`;
    return;
  }

  // Per-device: richAsStandard forces the cheap standard path
  // (still show bg / background lines as plain secondary text)
  const rich = !!data.rich && !settings.richAsStandard;

  list.innerHTML = data.lines
    .map((ln, i) => {
      const align = ln.align === "right" || ln.align === "center" ? ln.align : "left";
      if (rich && ln.words && ln.words.length) {
        return `<div class="fs-lyrics-line is-rich align-${align}" data-i="${i}" data-rich="1"></div>`;
      }
      let bgHtml = "";
      if (Array.isArray(ln.bg) && ln.bg.length) {
        bgHtml = ln.bg
          .map(
            (part) =>
              `<span class="rich-bg">${formatLyricLineHtml(part.text)}</span>`
          )
          .join("");
      }
      return `<div class="fs-lyrics-line align-${align}" data-i="${i}">${formatLyricLineHtml(ln.text)}${bgHtml}</div>`;
    })
    .join("");

  lyricsActiveIndex = -1;
  lastLyricsPlaybackT = 0;
  lyricsPrevActiveKey = "";

  if (rich) {
    const nodes = list.querySelectorAll(".fs-lyrics-line[data-rich]");
    nodes.forEach((el) => {
      const i = Number(el.dataset.i);
      const ln = data.lines[i];
      if (ln) buildRichLineDom(el, ln);
    });
  }
}

let lyricsProgrammaticScroll = false;
let lyricsIgnoreScrollUntil = 0; // block "user scroll" detection after programmatic moves
let lastLyricsPlaybackT = 0;
let lyricsScrollAnimId = 0;
let lyricsLastScrollTarget = null;

/** easeInOut cubic — a bit slower than default smooth scroll */
function lyricsEaseInOut(p) {
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

function centerOffsetForLine(scroller, el) {
  if (!scroller || !el) return 0;
  return el.offsetTop + el.offsetHeight / 2 - scroller.clientHeight / 2;
}

/** Smooth scroll to `targetTop` over `durMs` (programmatic, doesn’t trip user-scroll). */
function animateLyricsScrollTo(scroller, targetTop, durMs = 700) {
  if (!scroller) return;
  const from = scroller.scrollTop;
  const to = Math.max(0, targetTop);
  if (Math.abs(to - from) < 1) {
    scroller.scrollTop = to;
    return;
  }
  cancelAnimationFrame(lyricsScrollAnimId);
  const t0 = performance.now();
  lyricsProgrammaticScroll = true;
  lyricsIgnoreScrollUntil = Date.now() + Math.max(180, durMs + 80);
  const step = (now) => {
    const p = Math.min(1, (now - t0) / durMs);
    const e = lyricsEaseInOut(p);
    scroller.scrollTop = from + (to - from) * e;
    if (p < 1) {
      lyricsScrollAnimId = requestAnimationFrame(step);
    } else {
      clearTimeout(window.__lyricsProgTimer);
      window.__lyricsProgTimer = setTimeout(() => {
        lyricsProgrammaticScroll = false;
      }, 80);
    }
  };
  lyricsScrollAnimId = requestAnimationFrame(step);
}

function cancelLyricsProgrammaticScroll() {
  cancelAnimationFrame(lyricsScrollAnimId);
  lyricsScrollAnimId = 0;
  clearTimeout(window.__lyricsProgTimer);
  lyricsProgrammaticScroll = false;
}

function easeInOutCubic(x) {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
function easeOutCubic(x) {
  return 1 - Math.pow(1 - x, 3);
}

/** Expand words (+ optional chars) into per-letter units + inter-word spaces */
function richUnitsFromLine(ln) {
  const out = [];
  const words = ln.words || [];
  for (let wi = 0; wi < words.length; wi++) {
    const w = words[wi];
    const parts = w.chars && w.chars.length
      ? w.chars
      : [{ tSec: w.tSec, teSec: w.teSec, text: w.text }];
    parts.forEach((c, ci) => {
      const raw = String(c.text || "").replace(/\s+$/g, "");
      const graphemes = Array.from(raw);
      const t0 = c.tSec;
      const t1 = Math.max(t0 + 0.02, c.teSec);
      const step = (t1 - t0) / Math.max(1, graphemes.length);
      graphemes.forEach((ch, gi) => {
        out.push({
          t: t0 + gi * step,
          te: t0 + (gi + 1) * step,
          text: ch,
          wordT: w.tSec,
          wordTe: w.teSec,
          wordDur: Math.max(0.02, w.teSec - w.tSec),
          wordStart: ci === 0 && gi === 0,
        });
      });
    });
    if (wi < words.length - 1) {
      out.push({
        t: w.teSec,
        te: Math.max(w.teSec + 0.02, words[wi + 1].tSec),
        text: " ",
        wordT: w.tSec,
        wordTe: w.teSec,
        wordDur: Math.max(0.02, w.teSec - w.tSec),
        wordStart: false,
      });
    }
  }
  return out;
}

/** Soft-edge glyph fill (canvas). Glow only on lit pixels — BL-style, pure 2D. */
let _richGlowMul = 1;
const _softGlyphCanvas = document.createElement("canvas");
const _softGlyphCtx = _softGlyphCanvas.getContext("2d", { willReadFrequently: false });

/** Real note icon for canvas fill (matches DOM dim layer). */
const _noteImg = new Image();
_noteImg.decoding = "async";
_noteImg.src = "/Assets/Common/note.svg";

const _loopImg = new Image();
_loopImg.decoding = "async";
_loopImg.src = "/Assets/Common/loop.svg";

/** Where the DOM puts the text baseline inside a .rich-ch box (layout px). */
const _baselineCache = new Map();

function richBaseline(font) {
  let base = _baselineCache.get(font);
  if (base != null) return base;
  const box = document.createElement("span");
  box.style.cssText =
    "position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;";
  box.style.font = font;
  box.style.lineHeight = "1.35"; // must be set after font
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline;";
  box.append("Hg", mark);
  document.body.appendChild(box);
  base = mark.getBoundingClientRect().top - box.getBoundingClientRect().top;
  box.remove();
  _baselineCache.set(font, base);
  return base;
}
document.fonts?.addEventListener?.("loadingdone", () => _baselineCache.clear());

function ensureRichLineCanvas(el) {
  if (el._richCanvas && el._richCanvas.isConnected) return el._richCanvas;
  const c = document.createElement("canvas");
  c.className = "rich-line-canvas";
  c.setAttribute("aria-hidden", "true");
  el.style.position = el.style.position || "relative";
  el.appendChild(c);
  el._richCanvas = c;
  return c;
}

/* ── Rich lyrics fast path: cached layout + pre-rendered glyphs ──────────── */
let _richLayoutEpoch = 0;
const _richSprites = new Map();
const _richMeasureCtx = document.createElement("canvas").getContext("2d");
window.addEventListener("resize", () => { _richLayoutEpoch++; });
document.fonts?.addEventListener?.("loadingdone", () => {
  _richLayoutEpoch++;
  _richSprites.clear();
});

/** kind: "dim" | "lit" (glow + core) | "glow" | "core". Drawn later with drawImage only. */
function richSprite(kind, glyph, font, w, h, dpr) {
  const key = kind + "|" + font + "|" + glyph + "|" + dpr;
  let s = _richSprites.get(key);
  if (s) return s;
  if (_richSprites.size > 800) _richSprites.clear();
  const pad = 14;
  _richMeasureCtx.font = font;
  const wCss = Math.ceil(Math.max(w, _richMeasureCtx.measureText(glyph).width)) + pad * 2;
  const hCss = Math.ceil(h) + pad * 2;
  const c = document.createElement("canvas");
  c.width = Math.ceil(wCss * dpr);
  c.height = Math.ceil(hCss * dpr);
  const o = c.getContext("2d");
  o.setTransform(dpr, 0, 0, dpr, 0, 0);
  o.font = font;
  o.textAlign = "left";
  o.textBaseline = "alphabetic";
  const by = pad + richBaseline(font);
  if (kind === "dim") {
    o.fillStyle = "rgba(255,255,255,0.3)";
    o.fillText(glyph, pad, by);
  } else {
    o.fillStyle = "#ffffff";
    if (kind !== "core") {
      o.shadowColor = "rgba(255,255,255,0.42)";
      o.shadowBlur = 8;
      o.fillText(glyph, pad, by);
      o.shadowBlur = 0;
    }
    if (kind !== "glow") o.fillText(glyph, pad, by);
  }
  s = { c, pad, w: wCss, h: hCss };
  _richSprites.set(key, s);
  return s;
}

function richScaleOf(el) {
  try {
    const tr = getComputedStyle(el).transform;
    if (tr && tr !== "none") {
      const m = new DOMMatrixReadOnly(tr);
      return [m.a || 1, m.d || 1];
    }
  } catch (_) {}
  return [1, 1];
}

/** Measure every letter ONCE (positions inside the line don't change while it plays). */
function buildRichGeoGroup(units, chars, rect, sx, sy) {
  const out = new Array(units.length);
  for (let i = 0; i < units.length; i++) {
    out[i] = null;
    const u = units[i];
    const chEl = chars[i];
    if (!u || !chEl) continue;
    const cr = chEl.getBoundingClientRect();
    const w = cr.width / sx;
    const h = cr.height / sy;
    if (w < 0.5 || h < 0.5) continue;
    const note = chEl.classList.contains("is-note");
    const loop = chEl.classList.contains("is-loop");
    const glyph = (u.text === " " ? "\u00a0" : u.text) || "";
    if (!note && !loop && (!glyph || glyph === "\u00a0")) continue;
    const m = richCharMetrics(chEl);
    const wEl = chEl.parentElement;
    const wr = wEl.getBoundingClientRect();
    out[i] = {
      u, chEl, wEl, note, loop, glyph, w, h,
      x: (cr.left - rect.left) / sx,
      y: (cr.top - rect.top) / sy,
      em: m._mEm || h || 16,
      font: m._mFont,
      wcx: (wr.left + wr.width / 2 - rect.left) / sx,
      wcy: (wr.top + wr.height / 2 - rect.top) / sy,
    };
  }
  return out;
}

function buildRichGeo(el) {
  const rect = el.getBoundingClientRect();
  const [sx, sy] = richScaleOf(el);
  return {
    main: buildRichGeoGroup(el._units, el._chars, rect, sx, sy),
    bg: (el._bgGroups || []).map((g) => buildRichGeoGroup(g.units, g.chars, rect, sx, sy)),
  };
}

function drawRichSprite(ctx, s, x, y) {
  ctx.drawImage(s.c, x - s.pad, y - s.pad, s.w, s.h);
}

function drawRichChar(ctx, g, p, dpr, pass) {
  if (g.note || g.loop) {
    const img = g.note ? _noteImg : _loopImg;
    if (pass === 0) drawDimIcon(ctx, img, g.x, g.y, g.w, g.h);
    else drawSoftIcon(ctx, img, g.x, g.y, g.w, g.h, p, g.note ? "vertical" : "horizontal");
    return;
  }
  if (pass === 0) {
    drawRichSprite(ctx, richSprite("dim", g.glyph, g.font, g.w, g.h, dpr), g.x, g.y);
    return;
  }

  const gm = _richGlowMul != null ? _richGlowMul : 1;

  // Soft → lit handoff: blend in the last ~12% so thickness doesn't pop
  // when the letter finishes + letter-wave is still scaled up.
  if (p < 1) {
    drawSoftGlyph(ctx, g.glyph, g.x, g.y, g.w, g.h, p, g.font);
    if (p > 0.88) {
      const a = Math.max(0, Math.min(1, (p - 0.88) / 0.12)) * gm;
      if (a > 0.02) {
        ctx.save();
        ctx.globalAlpha = a;
        // "core" = no extra baked glow (soft path already has live shadow)
        drawRichSprite(ctx, richSprite("core", g.glyph, g.font, g.w, g.h, dpr), g.x, g.y);
        ctx.restore();
      }
    }
    return;
  }

  // Fully sung: single consistent path
  if (gm >= 0.999) {
    drawRichSprite(ctx, richSprite("lit", g.glyph, g.font, g.w, g.h, dpr), g.x, g.y);
    return;
  }
  if (gm > 0.02) {
    ctx.globalAlpha = gm;
    drawRichSprite(ctx, richSprite("glow", g.glyph, g.font, g.w, g.h, dpr), g.x, g.y);
    ctx.globalAlpha = 1;
  }
  drawRichSprite(ctx, richSprite("core", g.glyph, g.font, g.w, g.h, dpr), g.x, g.y);
}

function paintGeoGroup(ctx, geo, t, dpr, pass) {
  for (let i = 0; i < geo.length; i++) {
    const g = geo[i];
    if (!g) continue;
    const u = g.u;
    let p = 0;
    if (t >= u.te) p = 1;
    else if (t > u.t) p = Math.min(1, (t - u.t) / Math.max(0.02, (u.te || 0) - (u.t || 0)));
    if (pass === 0 ? p >= 1 : p <= 0) continue; // fully lit letters don't need the dim layer

    const chEl = g.chEl;
    const wEl = g.wEl;
    const waveTy = (chEl._waveTy || 0) * g.em;
    const waveSc = chEl._waveSc || 1;
    const pTx = wEl._pulseTx || 0;
    const pTy = wEl._pulseTy || 0;
    const pSx = wEl._pulseScX || 1;
    const pSy = wEl._pulseScY || 1;
    const pulse = pSx !== 1 || pSy !== 1 || pTx || pTy;
    const wave = waveSc !== 1 || waveTy;
    if (pulse || wave) {
      ctx.save();
      if (pulse) {
        ctx.translate(g.wcx + pTx * g.em, g.wcy + pTy * g.em);
        ctx.scale(pSx, pSy);
        ctx.translate(-g.wcx, -g.wcy);
      }
      if (wave) {
        const cx = g.x + g.w * 0.5;
        const cy = g.y + g.h * 0.5;
        ctx.translate(cx, cy + waveTy);
        ctx.scale(waveSc, waveSc);
        ctx.translate(-cx, -cy);
      }
    }
    drawRichChar(ctx, g, p, dpr, pass);
    if (pulse || wave) ctx.restore();
  }
}

function paintRichLineCanvasFast(el, t, mode) {
  const units = el._units;
  const chars = el._chars;
  if (!units || !chars || !chars.length) return;

  const canvas = ensureRichLineCanvas(el);
  const releasing = !!el._releaseAt;

  if (mode !== "active" && !releasing) {
    if (canvas._on !== false) {
      if (canvas._ctx) {
        canvas._ctx.setTransform(1, 0, 0, 1, 0, 0);
        canvas._ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      canvas.style.opacity = "0";
      canvas._on = false;
    }
    return;
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, el.offsetWidth || 1);
  const h = Math.max(1, el.offsetHeight || 1);
  const key = w + "x" + h + "@" + dpr + "#" + _richLayoutEpoch;
  if (!canvas._ctx || canvas._key !== key) {
    canvas.width = Math.ceil(w * dpr);
    canvas.height = Math.ceil(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    canvas._ctx = canvas.getContext("2d");
    canvas._key = key;
    canvas._geo = null;
    canvas._last = "";
  }
  if (canvas._on !== true) {
    canvas._geo = null; // line just became active → measure once
    canvas._last = "";
  }

  const keep = el._releaseKeep != null ? el._releaseKeep : 1;
  const sig = t.toFixed(3) + "|" + keep.toFixed(3);
  // Skip only when already visible and unchanged — not when opacity was forced to 0 (seek while paused)
  if (
    canvas._last === sig &&
    canvas._on === true &&
    canvas.style.opacity !== "0"
  ) {
    return;
  }
  canvas._last = sig;

  if (!canvas._geo) canvas._geo = buildRichGeo(el);
  _richGlowMul = releasing ? keep : 1;
  canvas.style.opacity = "1";
  canvas._on = true;

  const ctx = canvas._ctx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, w, h);

  const groups = [canvas._geo.main, ...canvas._geo.bg];
  for (const geo of groups) {
    paintGeoGroup(ctx, geo, t, dpr, 0);
    paintGeoGroup(ctx, geo, t, dpr, 1);
  }
  ctx.globalAlpha = 1;
}

function paintRichLineCanvas(el, t, mode, letterWaveOn) {
  const units = el._units;
  const chars = el._chars;
  if (!units || !chars || !chars.length) return;

  const canvas = ensureRichLineCanvas(el);
  const rect = el.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // Layout size (pre-transform) so parent scale(1.02) doesn't double-scale the bitmap
  const layoutW = Math.max(1, el.offsetWidth || 1);
  const layoutH = Math.max(1, el.offsetHeight || 1);
  // Exact current CSS scale (valid mid-transition, no snap-jump)
  let scaleX = 1;
  let scaleY = 1;
  try {
    const tr = getComputedStyle(el).transform;
    if (tr && tr !== "none") {
      const m = new DOMMatrixReadOnly(tr);
      scaleX = m.a || 1;
      scaleY = m.d || 1;
    }
  } catch (_) {}
  const w = layoutW;
  const h = layoutH;
  if (canvas.width !== Math.ceil(w * dpr) || canvas.height !== Math.ceil(h * dpr)) {
    canvas.width = Math.ceil(w * dpr);
    canvas.height = Math.ceil(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const releasing = !!el._releaseAt;
  if (mode !== "active" && !releasing) {
    canvas.style.opacity = "0";
    return;
  }
  // Line CSS already eases to past opacity (0.38) + blur.
  // Keep canvas fully drawn under that — do NOT fade canvas opacity
  // (that made the line go invisible, then jump back when DOM took over).
  const keep = el._releaseKeep != null ? el._releaseKeep : 1;
  _richGlowMul = releasing ? keep : 1; // only the glow softens
  canvas.style.opacity = "1";
  ctx.globalAlpha = 1;

  paintUnitGroup(ctx, units, chars, t, rect.left, rect.top, scaleX, scaleY);

  if (el._bgGroups) {
    for (const g of el._bgGroups) {
      if (g?.units && g?.chars) {
        paintUnitGroup(ctx, g.units, g.chars, t, rect.left, rect.top, scaleX, scaleY);
      }
    }
  }
  ctx.globalAlpha = 1;
}

let _richFontEpoch = 0;
document.fonts?.addEventListener?.("loadingdone", () => { _richFontEpoch++; });
function richCharMetrics(chEl) {
  const key = window.innerWidth * 1000 + _richFontEpoch;
  if (chEl._mKey !== key) {
    const cs = getComputedStyle(chEl);
    chEl._mKey = key;
    chEl._mEm = parseFloat(cs.fontSize) || 0;
    chEl._mFont = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  }
  return chEl;
}

function paintUnitGroup(ctx, units, chars, t, elLeft, elTop, scaleX = 1, scaleY = 1) {
  const sx = scaleX || 1;
  const sy = scaleY || 1;
  // Pass 1: dim base (replaces hidden DOM dim — same surface as bright)
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const chEl = chars[i];
    if (!chEl || !u) continue;

    const cr = chEl.getBoundingClientRect();
    let x = (cr.left - elLeft) / sx;
    let y = (cr.top - elTop) / sy;
    let cw = cr.width / sx;
    let ch = cr.height / sy;
    if (cw < 0.5 || ch < 0.5) continue;

    const isNote = chEl.classList.contains("is-note");
    const isLoop = chEl.classList.contains("is-loop");

    const em = richCharMetrics(chEl)._mEm || ch || 16;
    const wEl = chEl.parentElement;
    const waveTy = (chEl._waveTy || 0) * em;
    const waveSc = chEl._waveSc || 1;
    const pTx = (wEl && wEl._pulseTx) || 0;
    const pTy = (wEl && wEl._pulseTy) || 0;
    const pSx = (wEl && wEl._pulseScX) || 1;
    const pSy = (wEl && wEl._pulseScY) || 1;
    ctx.save();
    // Word pulse: whole word around one shared center
    if (pSx !== 1 || pSy !== 1 || pTx || pTy) {
      const wr = wEl.getBoundingClientRect();
      const wcx = (wr.left + wr.width / 2 - elLeft) / sx;
      const wcy = (wr.top + wr.height / 2 - elTop) / sy;
      ctx.translate(wcx + pTx * em, wcy + pTy * em);
      ctx.scale(pSx, pSy);
      ctx.translate(-wcx, -wcy);
    }
    // Letter wave: each letter around its own center
    if (waveSc !== 1 || waveTy) {
      const cx = x + cw * 0.5;
      const cy = y + ch * 0.5;
      ctx.translate(cx, cy + waveTy);
      ctx.scale(waveSc, waveSc);
      ctx.translate(-cx, -cy);
    }

    if (isNote || isLoop) {
      drawDimIcon(ctx, isNote ? _noteImg : _loopImg, x, y, cw, ch);
      ctx.restore();
      continue;
    }

    const glyph = (u.text === " " ? "\u00a0" : u.text) || "";
    if (!glyph || glyph === "\u00a0") {
      ctx.restore();
      continue;
    }
    const font = richCharMetrics(chEl)._mFont;
    drawDimGlyph(ctx, glyph, x, y, cw, ch, font);
    ctx.restore();
  }

  // Pass 2: bright soft fill where progress > 0
  // Do NOT fade the bright layer — line CSS opacity (→ 0.38) dims everything.
  // Only the glow softens via _richGlowMul inside drawSoft*.
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const chEl = chars[i];
    if (!chEl || !u) continue;

    const dur = Math.max(0.02, (u.te || 0) - (u.t || 0));
    let p = 0;
    if (t >= u.te) p = 1;
    else if (t > u.t) p = Math.min(1, (t - u.t) / dur);
    if (p <= 0) continue;

    const cr = chEl.getBoundingClientRect();
    let x = (cr.left - elLeft) / sx;
    let y = (cr.top - elTop) / sy;
    let cw = cr.width / sx;
    let ch = cr.height / sy;
    if (cw < 0.5 || ch < 0.5) continue;

    const isNote = chEl.classList.contains("is-note");
    const isLoop = chEl.classList.contains("is-loop");

    const em = richCharMetrics(chEl)._mEm || ch || 16;
    const wEl = chEl.parentElement;
    const waveTy = (chEl._waveTy || 0) * em;
    const waveSc = chEl._waveSc || 1;
    const pTx = (wEl && wEl._pulseTx) || 0;
    const pTy = (wEl && wEl._pulseTy) || 0;
    const pSx = (wEl && wEl._pulseScX) || 1;
    const pSy = (wEl && wEl._pulseScY) || 1;
    ctx.save();
    // Word pulse: whole word around one shared center
    if (pSx !== 1 || pSy !== 1 || pTx || pTy) {
      const wr = wEl.getBoundingClientRect();
      const wcx = (wr.left + wr.width / 2 - elLeft) / sx;
      const wcy = (wr.top + wr.height / 2 - elTop) / sy;
      ctx.translate(wcx + pTx * em, wcy + pTy * em);
      ctx.scale(pSx, pSy);
      ctx.translate(-wcx, -wcy);
    }
    // Letter wave: each letter around its own center
    if (waveSc !== 1 || waveTy) {
      const cx = x + cw * 0.5;
      const cy = y + ch * 0.5;
      ctx.translate(cx, cy + waveTy);
      ctx.scale(waveSc, waveSc);
      ctx.translate(-cx, -cy);
    }

    if (isNote) {
      drawSoftIcon(ctx, _noteImg, x, y, cw, ch, p, "vertical");
      ctx.restore();
      continue;
    }
    if (isLoop) {
      drawSoftIcon(ctx, _loopImg, x, y, cw, ch, p, "horizontal");
      ctx.restore();
      continue;
    }

    const glyph = (u.text === " " ? "\u00a0" : u.text) || "";
    if (!glyph || glyph === "\u00a0") {
      ctx.restore();
      continue;
    }
    const font = richCharMetrics(chEl)._mFont;
    drawSoftGlyph(ctx, glyph, x, y, cw, ch, p, font);
    ctx.restore();
  }
}

const _dimGlyphCanvas = document.createElement("canvas");
const _dimGlyphCtx = _dimGlyphCanvas.getContext("2d");

function drawDimGlyph(ctx, glyph, x, y, width, height, font) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pad = 6;
  const oc = _dimGlyphCanvas;
  const o = _dimGlyphCtx;
  o.font = font;
  const pw = Math.ceil((Math.max(width, o.measureText(glyph).width) + pad * 2) * dpr);
  const ph = Math.ceil((height + pad * 2) * dpr);
  if (oc.width < pw) oc.width = pw;
  if (oc.height < ph) oc.height = ph;
  o.setTransform(1, 0, 0, 1, 0, 0);
  o.clearRect(0, 0, oc.width, oc.height);
  o.setTransform(dpr, 0, 0, dpr, 0, 0);
  o.font = font;
  o.textAlign = "left";
  o.textBaseline = "alphabetic";
  o.fillStyle = "#ffffff";
  o.fillText(glyph, pad, pad + richBaseline(font));
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.drawImage(oc, 0, 0, pw, ph, x - pad, y - pad, pw / dpr, ph / dpr);
  ctx.restore();
}

function drawDimIcon(ctx, img, x, y, width, height) {
  if (!(img.complete && img.naturalWidth > 0)) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  ctx.save();
  ctx.globalAlpha = 0.3;
  // white silhouette, rendered at device resolution
  const pad = 2;
  const tw = Math.ceil((width + pad * 2) * dpr);
  const th = Math.ceil((height + pad * 2) * dpr);
  const oc = _softGlyphCanvas;
  if (oc.width < tw) oc.width = tw;
  if (oc.height < th) oc.height = th;
  const o = _softGlyphCtx;
  o.setTransform(1, 0, 0, 1, 0, 0);
  o.clearRect(0, 0, oc.width, oc.height);
  o.drawImage(img, pad * dpr, pad * dpr, width * dpr, height * dpr);
  o.globalCompositeOperation = "source-in";
  o.fillStyle = "#ffffff";
  o.fillRect(0, 0, tw, th);
  o.globalCompositeOperation = "source-over";
  ctx.drawImage(oc, 0, 0, tw, th, x - pad, y - pad, tw / dpr, th / dpr);
  ctx.restore();
}

function drawSoftGlyph(ctx, glyph, x, y, width, height, p, font) {
  // One path only — no crisp/soft switch (that caused the sharp jump)
  const midY = y + height * 0.5;
  const feather = Math.max(1, Math.min(3.5, width * 0.04));
  const pad = Math.ceil(feather + 6);

  ctx.save();
  ctx.font = font;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const m = ctx.measureText(glyph);
  const inkW = Math.max(
    width,
    (m.actualBoundingBoxRight || 0) - (m.actualBoundingBoxLeft || 0),
    m.width || width
  );

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const tw = Math.max(1, Math.ceil(inkW + pad * 2)); // CSS px
  const th = Math.max(1, Math.ceil(height + pad * 2));
  const pw = Math.ceil(tw * dpr); // device px
  const ph = Math.ceil(th * dpr);
  const oc = _softGlyphCanvas;
  if (oc.width < pw) oc.width = pw;
  if (oc.height < ph) oc.height = ph;
  const o = _softGlyphCtx;
  o.setTransform(1, 0, 0, 1, 0, 0);
  o.clearRect(0, 0, oc.width, oc.height);
  o.setTransform(dpr, 0, 0, dpr, 0, 0); // draw in CSS px, rendered sharp
  o.font = font;
  o.textAlign = "left";
  o.textBaseline = "alphabetic";
  o.fillStyle = "#ffffff";
  o.fillText(glyph, pad, pad + richBaseline(font));

  // Soft L→R reveal; when p≈1 solidEnd/softEnd clamp to 1 → full glyph, same path as mid
  o.globalCompositeOperation = "destination-in";
  const g = o.createLinearGradient(pad, 0, pad + inkW, 0);
  const solidEnd = Math.max(0, Math.min(1, p - feather / inkW));
  const softEnd = Math.max(0, Math.min(1, p + feather / inkW));
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(solidEnd, "rgba(0,0,0,1)");
  g.addColorStop(softEnd, "rgba(0,0,0,0)");
  if (softEnd < 1) g.addColorStop(1, "rgba(0,0,0,0)");
  o.fillStyle = g;
  o.fillRect(0, 0, tw, th);
  o.globalCompositeOperation = "source-over";

  // Glow fades out during release (matches past line, no pop)
  const gMul = _richGlowMul != null ? _richGlowMul : 1;
  if (gMul > 0.02) {
    ctx.shadowColor = "rgba(255,255,255,0.42)";
    ctx.shadowBlur = 8 * gMul;
    ctx.drawImage(oc, 0, 0, pw, ph, x - pad, y - pad, tw, th);
    ctx.shadowBlur = 0;
  }
  ctx.drawImage(oc, 0, 0, pw, ph, x - pad, y - pad, tw, th);
  ctx.restore();
}

function drawSoftIcon(ctx, img, x, y, width, height, p, direction) {
  // direction: "vertical" = note (bottom→top), "horizontal" = loop (left→right)
  // No progress → draw nothing (avoids a 1px “lit” edge at the bottom/start)
  if (!(p > 0.001)) return;

  const feather =
    direction === "vertical"
      ? Math.max(2, height * 0.12)
      : Math.max(2, width * 0.12);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pad = Math.ceil(feather + 4);
  const tw = Math.max(1, Math.ceil(width + pad * 2)); // CSS px
  const th = Math.max(1, Math.ceil(height + pad * 2));
  const pw = Math.ceil(tw * dpr); // device px
  const ph = Math.ceil(th * dpr);
  const oc = _softGlyphCanvas;
  if (oc.width < pw) oc.width = pw;
  if (oc.height < ph) oc.height = ph;
  const o = _softGlyphCtx;
  o.setTransform(1, 0, 0, 1, 0, 0);
  o.clearRect(0, 0, oc.width, oc.height);
  o.setTransform(dpr, 0, 0, dpr, 0, 0); // draw in CSS px, rendered sharp

  if (img.complete && img.naturalWidth > 0) {
    o.drawImage(img, pad, pad, width, height);
    o.globalCompositeOperation = "source-in";
    o.fillStyle = "#ffffff";
    o.fillRect(0, 0, tw, th);
    o.globalCompositeOperation = "source-over";
  } else {
    o.fillStyle = "#fff";
    o.fillRect(pad + width * 0.15, pad + height * 0.15, width * 0.7, height * 0.7);
  }

  o.globalCompositeOperation = "destination-in";
  let g;
  if (direction === "vertical") {
    // Leading edge exactly at p. Soft trail only BEHIND the tip (inside already-filled area)
    // so the note only looks fully white when p → 1 (end of the break).
    g = o.createLinearGradient(0, pad + height, 0, pad);
    const tip = Math.max(0, Math.min(1, p));
    const softBehind = Math.max(0, tip - feather / height);
    if (tip <= 0.001) {
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,0)");
    } else if (tip >= 0.999) {
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,1)");
    } else {
      g.addColorStop(0, "rgba(0,0,0,1)");
      if (softBehind > 0.001) g.addColorStop(softBehind, "rgba(0,0,0,1)");
      g.addColorStop(tip, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,0)");
    }
  } else {
    g = o.createLinearGradient(pad, 0, pad + width, 0);
    const solidEnd = Math.max(0, Math.min(1, p));
    const softEnd = Math.max(solidEnd, Math.min(1, p + feather / width));
    g.addColorStop(0, "rgba(0,0,0,1)");
    if (solidEnd > 0.001) g.addColorStop(solidEnd, "rgba(0,0,0,1)");
    g.addColorStop(softEnd, "rgba(0,0,0,0)");
    if (softEnd < 1) g.addColorStop(1, "rgba(0,0,0,0)");
  }
  o.fillStyle = g;
  o.fillRect(0, 0, tw, th);
  o.globalCompositeOperation = "source-over";

  ctx.save();
  const gMul = _richGlowMul != null ? _richGlowMul : 1;
  if (gMul > 0.02) {
    ctx.shadowColor = "rgba(255,255,255,0.4)";
    ctx.shadowBlur = 8 * gMul;
    ctx.drawImage(oc, 0, 0, pw, ph, x - pad, y - pad, tw, th);
    ctx.shadowBlur = 0;
  }
  ctx.drawImage(oc, 0, 0, pw, ph, x - pad, y - pad, tw, th);
  ctx.restore();
}

function buildRichLineDom(el, ln) {
  el.innerHTML = "";
  el._restMode = null;
  el.classList.add("is-rich");
  const root = document.createElement("span");
  root.className = "rich-karaoke";
  const units = richUnitsFromLine(ln);
  const chars = [];
  const wordEls = [];
  let i = 0;
  while (i < units.length) {
    const u0 = units[i];
    const key = u0.wordT != null ? String(u0.wordT) : "i" + i;
    const group = [];
    while (i < units.length) {
      const u = units[i];
      const k = u.wordT != null ? String(u.wordT) : "i" + i;
      if (k !== key && group.length) break;
      group.push(u);
      i++;
      if (u.wordT == null) break;
    }
    const wEl = document.createElement("span");
    wEl.className = "rich-word";
    wEl._wordT = group[0].wordT;
    wEl._wordTe = group[0].wordTe;
    wEl._wordDur = group[0].wordDur;
      for (const u of group) {
        const ch = document.createElement("span");
        const isNote = u.text === "♪" || u.text === "♩" || u.text === "♫" || u.text === "♬";
        const isLoop = u.text === "⇄";
        const isIcon = isNote || isLoop;
        ch.className =
          "rich-ch is-pending" +
          (isNote ? " is-note" : "") +
          (isLoop ? " is-loop" : "");
        ch.style.setProperty("--p", "0");
        if (isIcon) {
          const src = isNote ? "/Assets/Common/note.svg" : "/Assets/Common/loop.svg";
          const dim = document.createElement("span");
          dim.className = "rich-note-dim";
          dim.innerHTML = `<img class="lyric-inline-icon" src="${src}" alt="" aria-hidden="true">`;
          const fill = document.createElement("span");
          fill.className = "rich-note-fill";
          fill.innerHTML = `<img class="lyric-inline-icon" src="${src}" alt="" aria-hidden="true">`;
          ch.appendChild(dim);
          ch.appendChild(fill);
        } else {
          const glyph = u.text === " " ? "\u00a0" : u.text;
          const dim = document.createElement("span");
          dim.className = "rich-ch-dim";
          dim.textContent = glyph;
          const fill = document.createElement("span");
          fill.className = "rich-ch-fill";
          fill.textContent = glyph;
          ch.appendChild(dim);
          ch.appendChild(fill);
        }
        wEl.appendChild(ch);
        chars.push(ch);
      }
    root.appendChild(wEl);
    wordEls.push(wEl);
  }
  if (ln.bg && ln.bg.length) {
    for (const part of ln.bg) {
      const bgRoot = document.createElement("span");
      bgRoot.className = "rich-bg";
      const bgUnits = richUnitsFromLine({
        words: part.words || [{ tSec: part.tSec, teSec: part.teSec, text: part.text }],
      });
      const bgChars = [];
      const bgWords = [];
      let bi = 0;
      while (bi < bgUnits.length) {
        const u0 = bgUnits[bi];
        const key = u0.wordT != null ? String(u0.wordT) : "b" + bi;
        const group = [];
        while (bi < bgUnits.length) {
          const u = bgUnits[bi];
          const k = u.wordT != null ? String(u.wordT) : "b" + bi;
          if (k !== key && group.length) break;
          group.push(u);
          bi++;
          if (u.wordT == null) break;
        }
        const wEl = document.createElement("span");
        wEl.className = "rich-word";
        wEl._wordT = group[0].wordT;
        wEl._wordTe = group[0].wordTe;
        wEl._wordDur = group[0].wordDur;
        for (const u of group) {
          const ch = document.createElement("span");
          const isNote = u.text === "♪" || u.text === "♩" || u.text === "♫" || u.text === "♬";
          ch.className = "rich-ch is-pending" + (isNote ? " is-note" : "");
          ch.style.setProperty("--p", "0");
          if (isNote) {
            const dim = document.createElement("span");
            dim.className = "rich-note-dim";
            dim.innerHTML = `<img class="lyric-inline-icon" src="/Assets/Common/note.svg" alt="" aria-hidden="true">`;
            const fill = document.createElement("span");
            fill.className = "rich-note-fill";
            fill.innerHTML = `<img class="lyric-inline-icon" src="/Assets/Common/note.svg" alt="" aria-hidden="true">`;
            ch.appendChild(dim);
            ch.appendChild(fill);
          } else {
            const glyph = u.text === " " ? "\u00a0" : u.text;
            const dim = document.createElement("span");
            dim.className = "rich-ch-dim";
            dim.textContent = glyph;
            const fill = document.createElement("span");
            fill.className = "rich-ch-fill";
            fill.textContent = glyph;
            ch.appendChild(dim);
            ch.appendChild(fill);
          }
          wEl.appendChild(ch);
          bgChars.push(ch);
        }
        bgRoot.appendChild(wEl);
        bgWords.push(wEl);
      }
      root.appendChild(bgRoot);
      el._bgGroups = el._bgGroups || [];
      el._bgGroups.push({ units: bgUnits, chars: bgChars, wordEls: bgWords });
    }
  }
  el.appendChild(root);
  el._units = units;
  el._chars = chars;
  el._wordEls = wordEls;
  el._settled = null;
  ensureRichLineCanvas(el);
}

function driveRichChars(units, chars, t, mode, letterWaveOn) {
  if (!units || !chars) return;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const el = chars[i];
    if (!el) continue;
    const dur = Math.max(0.02, (u.te || 0) - (u.t || 0));
    let p = 0;
    let state = "pending";
    if (mode === "past") {
      p = 1;
      state = "done";
    } else if (mode === "next" || mode === "idle") {
      p = 0;
      state = "pending";
    } else if (t >= u.te) {
      p = 1;
      state = "done";
    } else if (t > u.t) {
      // Linear fill across the whole letter (no early finish)
      p = Math.min(1, (t - u.t) / dur);
      state = p >= 1 ? "done" : "singing";
    }
    let ty = 0;
    let sc = 1;
    // Soft sine over full letter length — tracks swipe, no laggy cubic, no peak-early boost
    const CREST = -0.028; // subtler vertical float (scale EMPH unchanged)
    const EMPH = dur >= 0.28 ? 1.06 : dur >= 0.14 ? 1.035 : 1.02;
    if (letterWaveOn && mode === "active" && (state === "singing" || state === "done") && t >= u.t) {
      // 0→1 over the letter (smooth sine, zero slope at ends)
      const amp = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, p)));
      let wave = amp;
      if (state === "done") {
        // Smooth sit-down after this letter ends (longer notes recline slower)
        const sit = Math.max(0.22, Math.min(1.05, 0.18 + dur * 1.25));
        const after = Math.max(0, t - (u.te || 0));
        const r = Math.min(1, after / sit);
        // ease-out: stays near crest a bit longer, then settles
        const e = 1 - Math.pow(1 - r, 2.2);
        wave = 1 - e; // 1 at te → 0 after sit
      }
      ty = CREST * wave;
      sc = 1 + (EMPH - 1) * wave;
    }
    // Canvas-only motion — CSS transform makes getBoundingClientRect jitter
    el._waveTy = ty;
    el._waveSc = sc;
    // Active lines are drawn by the canvas (DOM layers are hidden) — no per-frame DOM writes
    if (mode === "active") continue;
    el.style.setProperty("--p", p.toFixed(4));
    if (el.style.transform) el.style.transform = "";
    const wantDone = state === "done";
    const wantPend = state === "pending";
    if (el.classList.contains("is-done") !== wantDone) el.classList.toggle("is-done", wantDone);
    if (el.classList.contains("is-pending") !== wantPend) el.classList.toggle("is-pending", wantPend);
    el.classList.remove("is-singing");
  }
}

function driveRichWordPulse(wordEls, t, mode) {
  if (!wordEls) return;
  for (const wEl of wordEls) {
    let scX = 1,
      scY = 1,
      ty = 0,
      tx = 0;
    if (
      mode === "active" &&
      wEl._wordT != null &&
      Number.isFinite(wEl._wordT) &&
      t >= wEl._wordT
    ) {
      const sinceWord = t - wEl._wordT;
      const wDur = wEl._wordDur || 0.3;
      const wobbleDur = Math.min(0.45, Math.max(0.28, wDur * 0.6 + 0.12));
      if (sinceWord >= 0 && sinceWord < wobbleDur) {
        const peakAt = 0.35;
        const u = sinceWord / wobbleDur;
        const k = u <= peakAt ? u / peakAt : 1 - (u - peakAt) / (1 - peakAt);
        const amp = 0.5 - 0.5 * Math.cos(Math.PI * k);
        scX = 1 + 0.025 * amp;
        scY = 1 + 0.025 * amp;
        ty = -0.03 * amp;
      }
    }
    // Store for canvas — never set CSS transform (that jitters getBoundingClientRect)
    wEl._pulseScX = scX;
    wEl._pulseScY = scY;
    wEl._pulseTx = tx;
    wEl._pulseTy = ty;
    if (wEl.style.transform) wEl.style.transform = "";
  }
}

function updateRichLineAnimation(el, t, mode) {
  if (!el || !el._units) return;
  // Idle/past lines that are already at rest have nothing left to animate
  if (mode !== "active" && !el._releaseAt && el._settled === mode) return;
  const origMode = mode;
  const RELEASE_MS = 900;

  if (mode === "active") {
    el._wasActive = true;
    el._releaseAt = 0;
  } else if (mode === "past" && el._wasActive && state.playing) {
    el._wasActive = false;
    el._releaseAt = performance.now();
  } else if (mode !== "past" || !state.playing) {
    el._wasActive = false;
    el._releaseAt = 0;
  }

  // While releasing, everything eases back to rest instead of snapping
  let keep = 1;
  if (el._releaseAt) {
    const r = (performance.now() - el._releaseAt) / RELEASE_MS;
    if (r < 1) {
      const e = easeInOutCubic(Math.max(0, r));
      keep = 1 - e;
      mode = "active";
      // Keep the real clock (no jump to "fully sung");
      // glide any unsung rest of the line to its end during the fade
      let endT = 0;
      const allUnits = [el._units, ...(el._bgGroups || []).map((g) => g.units)];
      for (const us of allUnits) {
        if (!us) continue;
        for (const u of us) if ((u.te || 0) > endT) endT = u.te;
      }
      if (endT > t) t = t + (endT - t) * e;
    } else {
      el._releaseAt = 0;
    }
  }
  el._releaseKeep = keep;
  el.classList.toggle("is-releasing", !!el._releaseAt);

  const letterWaveOn = settings.letterWave !== false;
  const groups = [
    { units: el._units, chars: el._chars, wordEls: el._wordEls },
    ...(el._bgGroups || []),
  ];
  for (const g of groups) {
    driveRichChars(g.units, g.chars, t, mode, letterWaveOn);
    driveRichWordPulse(g.wordEls, t, mode);
    if (keep < 1) {
      for (const ch of g.chars) {
        ch._waveTy *= keep;
        ch._waveSc = 1 + (ch._waveSc - 1) * keep;
      }
      for (const w of g.wordEls || []) {
        w._pulseScX = 1 + (w._pulseScX - 1) * keep;
        w._pulseScY = 1 + (w._pulseScY - 1) * keep;
        w._pulseTy *= keep;
      }
    }
  }
  try {
    paintRichLineCanvasFast(el, t, mode);
    el._settled = el._releaseAt ? "releasing" : origMode;
  } catch (_) {}
}

function updateFsLyricsHighlight(forceScroll = false) {
  if (!document.body.classList.contains("fs-lyrics-open")) return;
  const data = getLyricsForQueueItem(state.queue[state.queueIndex]);
  if (!data?.lines?.length) return;

  // User interfered → unblur; auto-scroll keeps blur on past lines
  const manual = Date.now() < lyricsUserScrollUntil;
  document.body.classList.toggle("fs-lyrics-scrolling", manual);

  const t =
    typeof getPlaybackPosition === "function"
      ? getPlaybackPosition()
      : state.currentTime || 0;

  const prevIdx = lyricsActiveIndex;

  // Loop / big seek (backward OR forward) on same track
  let loopJump = false;
  if (t + 0.25 < lastLyricsPlaybackT) {
    loopJump = true; // seek / loop back
  } else if (t - lastLyricsPlaybackT > 0.6) {
    loopJump = true; // seek / skip forward — no lag-blur release
  }
  lastLyricsPlaybackT = t;

  // End time for a line: explicit teSec, else next line start, else ∞
  function lineEndSec(i) {
    const ln = data.lines[i];
    if (!ln) return 0;
    if (ln.teSec != null && Number.isFinite(ln.teSec)) return ln.teSec;
    if (i + 1 < data.lines.length && data.lines[i + 1]) {
      return Number(data.lines[i + 1].tSec) || 0;
    }
    return Infinity;
  }

  // All lines currently “live” (supports overlap: previous stays active)
  const activeSet = new Set();
  for (let i = 0; i < data.lines.length; i++) {
    const ln = data.lines[i];
    if (!ln) continue;
    const t0 = Number(ln.tSec) || 0;
    const t1 = lineEndSec(i);
    if (t + 0.02 >= t0 && t < t1) activeSet.add(i);
  }

  // Primary focus = latest-starting active line (for scroll)
  let idx = -1;
  let bestStart = -1;
  for (const i of activeSet) {
    const t0 = Number(data.lines[i]?.tSec) || 0;
    if (t0 >= bestStart) {
      bestStart = t0;
      idx = i;
    }
  }
  if (idx < 0) {
    for (let i = 0; i < data.lines.length; i++) {
      if (!data.lines[i]) continue;
      if ((Number(data.lines[i].tSec) || 0) <= t + 0.02) idx = i;
      else break;
    }
  }

  if (!loopJump && prevIdx >= 0 && idx >= 0 && idx < prevIdx - 1) {
    loopJump = true;
  }

  if (loopJump) {
    lyricsActiveIndex = -2;
    if (!manual) forceScroll = true;
  }

  const nodes = $("#fs-lyrics-list")?.querySelectorAll(".fs-lyrics-line[data-i]");
  if (!nodes?.length) return;

  // Stale DOM (track change mid-frame) → wait for renderFsLyrics
  if (nodes.length !== data.lines.length) {
    if (typeof renderFsLyrics === "function") renderFsLyrics();
    return;
  }

  const lineChanged = idx !== lyricsActiveIndex;

  const applyLineClasses = (animateLeave) => {
    nodes.forEach((el) => {
      const i = Number(el.dataset.i);
      const ln = data.lines[i];
      if (!ln || Number.isNaN(i)) return;

      const on = activeSet.has(i);
      const was = el.classList.contains("is-active");
      const fullyPast =
        !on &&
        (Number(ln.tSec) || 0) < t &&
        lineEndSec(i) <= t + 0.02;

      if (animateLeave && was && !on && !loopJump) {
        el.classList.add("is-leaving");
        const clearLeaving = () => el.classList.remove("is-leaving");
        el.addEventListener("transitionend", clearLeaving, { once: true });
        setTimeout(clearLeaving, 1200);
      }

      el.classList.toggle("is-active", on);
      el.classList.toggle("is-past", fullyPast);
      if (on) el.classList.remove("is-leaving");

      // Standard only: line glow pulse on first activation
      if (on && !was && !el.dataset.rich && !loopJump) {
        el.classList.remove("is-glow");
        void el.offsetWidth;
        el.classList.add("is-glow");
        el.addEventListener(
          "animationend",
          () => el.classList.remove("is-glow"),
          { once: true }
        );
      }
    });
  };

  if (loopJump) {
    nodes.forEach((el) => {
      el.style.transition = "none";
      el.classList.remove("is-glow", "is-leaving", "is-releasing");
      // cancel soft handoff so skip doesn’t lag-blur
      el._releaseAt = 0;
      el._wasActive = false;
      el._releaseKeep = 1;
      el._settled = null;
      el._restMode = null;
      if (el._richCanvas) {
        el._richCanvas.style.opacity = "0";
        // Must clear _on — otherwise paintRichLineCanvasFast early-returns on
        // the same paused timestamp and the active line stays invisible
        el._richCanvas._on = false;
        el._richCanvas._last = "";
      }
    });
  }

  // Only touch classes when the active set (or primary idx) changes —
  // calling every frame was re-triggering leave/glow and causing flicker
  const activeKey = [...activeSet].sort((a, b) => a - b).join(",") + "|" + idx;
  const setChanged = activeKey !== lyricsPrevActiveKey;
  if (setChanged || loopJump || forceScroll) {
    applyLineClasses(true);
    lyricsPrevActiveKey = activeKey;
  }

  if (loopJump) {
    requestAnimationFrame(() => {
      nodes.forEach((el) => {
        el.style.transition = "";
      });
    });
  }

  lyricsActiveIndex = idx;

  // Rich karaoke fill — every overlapping active line keeps animating
  nodes.forEach((el) => {
    if (!el.dataset.rich) return;
    const i = Number(el.dataset.i);
    const ln = data.lines[i];
    if (!ln) return;
    const mode = activeSet.has(i)
      ? "active"
      : (Number(ln.tSec) || 0) < t && lineEndSec(i) <= t + 0.02
        ? "past"
        : "idle";
    // Resting lines need no per-frame work once painted
    if (mode !== "active" && !el._releaseAt && !el._wasActive && el._restMode === mode) return;
    updateRichLineAnimation(el, t, mode);
    el._restMode = mode !== "active" && !el._releaseAt ? mode : null;
  });

  // ── Scroll: center active, pre-scroll only near end of line ──
  if (manual && !forceScroll) return;

  const scroller = $("#fs-lyrics-scroll");
  if (!scroller) return;

  const instant = forceScroll || loopJump;

  // Gaps
  let arrivedGap = Infinity;
  if (idx > 0) {
    arrivedGap =
      (Number(data.lines[idx].tSec) || 0) -
      (Number(data.lines[idx - 1].tSec) || 0);
  }
  let nextGap = Infinity;
  if (idx >= 0 && idx < data.lines.length - 1) {
    nextGap =
      (Number(data.lines[idx + 1].tSec) || 0) -
      (Number(data.lines[idx].tSec) || 0);
  }

  let targetTop = 0;
  if (idx < 0) {
    // before the first line: keep the first line centered
    targetTop = nodes[0] ? centerOffsetForLine(scroller, nodes[0]) : 0;
  } else {
    const active = nodes[idx];
    if (!active) return;
    const yActive = centerOffsetForLine(scroller, active);
    targetTop = yActive;

    // Pre-scroll only in a lead window BEFORE the next line
    // (not from the start of the current line)
    const next = data.lines[idx + 1];
    const nextEl = nodes[idx + 1];
    if (next && nextEl && !instant) {
      const t0 = Number(data.lines[idx].tSec) || 0;
      const t1 = Number(next.tSec) || 0;
      const gap = Math.max(0.05, t1 - t0);
      // Prefer ~1.1s lead; if gap is smaller, use most of the gap so it can catch up
      const LEAD_MAX = 1.1;
      let lead = Math.min(LEAD_MAX, Math.max(0.18, gap * 0.6));
      let startAt = t1 - lead;
      // Current line already finished and a gap follows: glide together with
      // the fade-out instead of waiting until the gap is almost over
      const endOfCur = lineEndSec(idx);
      if (Number.isFinite(endOfCur) && endOfCur <= t + 0.02 && endOfCur < startAt) {
        lead = Math.max(0.18, Math.min(1.6, t1 - endOfCur));
        startAt = t1 - lead;
      }
      if (t >= startAt) {
        const p = Math.min(1, Math.max(0, (t - startAt) / lead));
        const e = lyricsEaseInOut(p);
        const yNext = centerOffsetForLine(scroller, nextEl);
        targetTop = yActive + (yNext - yActive) * e;
      }
    }
  }

  if (instant) {
    cancelLyricsProgrammaticScroll();
    lyricsProgrammaticScroll = true;
    lyricsIgnoreScrollUntil = Date.now() + 160;
    scroller.scrollTop = Math.max(0, targetTop);
    lyricsLastScrollTarget = targetTop;
    clearTimeout(window.__lyricsProgTimer);
    window.__lyricsProgTimer = setTimeout(() => {
      lyricsProgrammaticScroll = false;
    }, 50);
    return;
  }

  // Between line changes: gently follow the (usually still-centered) target
  if (!lineChanged) {
    if (
      lyricsLastScrollTarget != null &&
      Math.abs(targetTop - lyricsLastScrollTarget) < 0.75
    ) {
      return;
    }
    lyricsLastScrollTarget = targetTop;
    lyricsProgrammaticScroll = true;
    lyricsIgnoreScrollUntil = Date.now() + 160;
    scroller.scrollTop = Math.max(0, targetTop);
    clearTimeout(window.__lyricsProgTimer);
    window.__lyricsProgTimer = setTimeout(() => {
      lyricsProgrammaticScroll = false;
    }, 100);
    return;
  }

  // Line just changed → ease to new center (faster if lines are tight)
  lyricsLastScrollTarget = targetTop;
  const shortGap =
    (Number.isFinite(arrivedGap) && arrivedGap < 0.9) ||
    (Number.isFinite(nextGap) && nextGap < 0.9);
  const dur = shortGap ? 200 : 560;
  animateLyricsScrollTo(scroller, targetTop, dur);
}

function bindFsLyrics() {
  $("#btn-fs-lyrics")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = $("#btn-fs-lyrics");
    if (!btn) return;

    // No lyrics on this track → toggle prefer-open for the next song that has them
    if (!currentTrackHasLyrics()) {
      lyricsPreferOpen = !lyricsPreferOpen;
      btn.classList.toggle("active", !!lyricsPreferOpen);
      btn.setAttribute("aria-pressed", lyricsPreferOpen ? "true" : "false");
      showToast?.(
        lyricsPreferOpen
          ? "Lyrics: an — öffnen sich bei nächster Gelegenheit"
          : "Lyrics: aus — bleiben geschlossen"
      );
      return;
    }

    setFsLyricsOpen(!document.body.classList.contains("fs-lyrics-open"), {
      fromUser: true,
    });
  });

  // line click → seek + always replay glow (even if same line)
  $("#fs-lyrics-list")?.addEventListener("click", (e) => {
    const line = e.target.closest(".fs-lyrics-line[data-i]");
    if (!line) return;
    const data = getLyricsForQueueItem(state.queue[state.queueIndex]);
    const i = Number(line.dataset.i);
    if (!data?.lines?.[i]) return;
    seekToSeconds(data.lines[i].tSec);

    // Paused: no progress rAF → force rich highlight/paint so the line isn’t blank
    if (typeof updateFsLyricsHighlight === "function") {
      updateFsLyricsHighlight(true);
    }

    line.classList.remove("is-glow");
    void line.offsetWidth;
    line.classList.add("is-glow");
    line.addEventListener(
      "animationend",
      () => line.classList.remove("is-glow"),
      { once: true }
    );
  });

  const scroller = $("#fs-lyrics-scroll");

  const markLyricsUserScroll = () => {
    if (!document.body.classList.contains("fs-lyrics-open")) return;
    // still inside programmatic window → ignore (Android fires extra scroll/touch noise)
    if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) return;

    if (typeof cancelLyricsProgrammaticScroll === "function") {
      cancelLyricsProgrammaticScroll();
    } else {
      cancelAnimationFrame(lyricsScrollAnimId);
      lyricsScrollAnimId = 0;
      lyricsProgrammaticScroll = false;
    }
    lyricsUserScrollUntil = Date.now() + 3000;
    document.body.classList.add("fs-lyrics-scrolling");
    if (typeof updateFsLyricsHighlight === "function") {
      updateFsLyricsHighlight(false);
    }
  };

  // PC: wheel always means user intent
  scroller?.addEventListener("wheel", markLyricsUserScroll, { passive: true });

  // Mobile: only count as user scroll after real finger movement (not every touchstart)
  let lyricsTouchY0 = null;
  let lyricsTouchActive = false;
  const TOUCH_SLOP = 10; // px before we treat it as a scroll

  scroller?.addEventListener(
    "touchstart",
    (e) => {
      // tapping a lyric line = seek, not scroll
      if (e.target.closest?.(".fs-lyrics-line")) {
        lyricsTouchY0 = null;
        lyricsTouchActive = false;
        return;
      }
      if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) {
        lyricsTouchY0 = null;
        lyricsTouchActive = false;
        return;
      }
      const t = e.touches?.[0];
      lyricsTouchY0 = t ? t.clientY : null;
      lyricsTouchActive = true;
    },
    { passive: true }
  );

  scroller?.addEventListener(
    "touchmove",
    (e) => {
      if (!lyricsTouchActive || lyricsTouchY0 == null) return;
      if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) return;
      const t = e.touches?.[0];
      if (!t) return;
      if (Math.abs(t.clientY - lyricsTouchY0) >= TOUCH_SLOP) {
        lyricsTouchActive = false;
        lyricsTouchY0 = null;
        markLyricsUserScroll();
      }
    },
    { passive: true }
  );

  const endLyricsTouch = () => {
    lyricsTouchY0 = null;
    lyricsTouchActive = false;
  };
  scroller?.addEventListener("touchend", endLyricsTouch, { passive: true });
  scroller?.addEventListener("touchcancel", endLyricsTouch, { passive: true });

  // Pointer drag (pen / mouse drag on scrollbar area) — movement only
  let lyricsPtrY0 = null;
  scroller?.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return; // handled above
    if (e.target.closest?.(".fs-lyrics-line")) {
      lyricsPtrY0 = null;
      return;
    }
    if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) {
      lyricsPtrY0 = null;
      return;
    }
    lyricsPtrY0 = e.clientY;
  });
  scroller?.addEventListener(
    "pointermove",
    (e) => {
      if (lyricsPtrY0 == null) return;
      if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) return;
      if (Math.abs(e.clientY - lyricsPtrY0) >= TOUCH_SLOP) {
        lyricsPtrY0 = null;
        markLyricsUserScroll();
      }
    },
    { passive: true }
  );
  scroller?.addEventListener("pointerup", () => {
    lyricsPtrY0 = null;
  });
  scroller?.addEventListener("pointercancel", () => {
    lyricsPtrY0 = null;
  });

  scroller?.addEventListener(
    "scroll",
    () => {
      if (!document.body.classList.contains("fs-lyrics-open")) return;
      // auto-scroll / Android residual scroll events must NOT count
      if (lyricsProgrammaticScroll || Date.now() < lyricsIgnoreScrollUntil) return;
      // only if user already started a gesture, or scroll moved a lot from last target
      if (
        lyricsLastScrollTarget != null &&
        Math.abs(scroller.scrollTop - lyricsLastScrollTarget) < 6
      ) {
        return;
      }
      lyricsUserScrollUntil = Date.now() + 3000;
      document.body.classList.add("fs-lyrics-scrolling");
    },
    { passive: true }
  );

    window.addEventListener(
    "resize",
    () => {
      if (!document.body.classList.contains("fs-lyrics-open")) return;
      ensureLyricsCenterPadding();
      updateFsLyricsHighlight(true);
    },
    { passive: true }
  );
}

function syncFsQueueChip() {
  const chip = $("#btn-fs-queue-chip");
  if (!chip) return;
  const open =
    document.body.classList.contains("fs-queue-open") ||
    (typeof isQueuePanelOpen === "function" && isQueuePanelOpen());
  chip.setAttribute("aria-pressed", open ? "true" : "false");
  chip.classList.toggle("is-active", !!open);
}

function bindQueuePanel() {
  $("#btn-queue")?.addEventListener("click", () => {
    const inFs = document.body.classList.contains("fs-open");

    if (inFs) {
      // Fully close whatever is open
      if (isFsExpandedOpen() || isQueuePanelOpen()) {
        if (isFsExpandedOpen()) fsQueuePreferOpen = true;
        else fsQueuePreferOpen = false;
        setFsQueueOpen(false);
        closeQueuePanel({ animate: true });
        syncFsQueueChip();
        return;
      }
      // Open last preferred mode
      if (fsQueuePreferOpen) {
        setFsQueueOpen(true);
      } else {
        openQueuePanel();
      }
      syncFsQueueChip();
      return;
    }

    // Outside FS: only floating
    if (isQueuePanelOpen()) {
      closeQueuePanel();
    } else {
      openQueuePanel();
    }
    syncFsQueueChip();
  });

  $("#btn-fs-queue-chip")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    $("#btn-queue")?.click();
  });

  $("#queue-close")?.addEventListener("click", () => {
    closeQueuePanel();
    if (document.body.classList.contains("fs-open")) {
      fsQueuePreferOpen = false;
    }
  });

  $("#queue-clear")?.addEventListener("click", () => {
    if (!state.queue.length) return;
    openClearQueueConfirm();
  });

  $("#queue-loop-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleQueueLoop();
  });
  $("#fs-queue-loop-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleQueueLoop();
  });

  // Expanded: X = close expanded only (prefer stays big → next ☰ opens expanded)
  $("#fs-queue-close")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    fsQueuePreferOpen = true;
    setFsQueueOpen(false);
    closeQueuePanel({ animate: false });
  });

  // Expanded: arrow = collapse to small
  $("#fs-queue-collapse")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleFsQueueMode();
  });

  $("#fs-queue-clear")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!state.queue.length) return;
    openClearQueueConfirm();
  });

  // Floating header arrow: expand / collapse-to-small
  $("#queue-fs-expand")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleFsQueueMode();
  });

  function bindQueueScrollGuard(list) {
  if (!list || list.dataset.scrollGuard === "1") return;
  list.dataset.scrollGuard = "1";
  let t = null;
  list.addEventListener(
    "scroll",
    () => {
      armQueueUserScroll(1200);
      list.classList.add("queue-is-scrolling");
      clearTimeout(t);
      t = setTimeout(() => list.classList.remove("queue-is-scrolling"), 150);
    },
    { passive: true }
  );
  }
// after lists exist:
bindQueueScrollGuard(document.getElementById("queue-list"));
bindQueueScrollGuard(document.getElementById("fs-queue-list"));
}


let confirmCloseTimer = null;

function openConfirmOverlay() {
  const overlay = $("#confirm-overlay");
  if (!overlay) return;
  clearTimeout(confirmCloseTimer);
  overlay.classList.remove("hidden", "is-closing");
  overlay.setAttribute("aria-hidden", "false");
  // restart open animation
  void overlay.offsetWidth;
}

function closeConfirmOverlay(after) {
  const overlay = $("#confirm-overlay");
  if (!overlay || overlay.classList.contains("hidden")) {
    after?.();
    return;
  }
  if (overlay.classList.contains("is-closing")) return;
  overlay.classList.add("is-closing");
  clearTimeout(confirmCloseTimer);
  confirmCloseTimer = setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("is-closing");
    overlay.setAttribute("aria-hidden", "true");
    after?.();
  }, 200); // matches add-to-pl / sleepOut
}

function openClearQueueConfirm() {
  const title = $("#confirm-title");
  const body = $("#confirm-overlay")?.querySelector(".confirm-text");
  const ok = $("#confirm-ok");
  if (title) title.textContent = "Warteschlange leeren?";
  if (body) {
    body.textContent =
      "Alle Songs werden entfernt und die Wiedergabe gestoppt.";
  }
  if (ok) ok.textContent = "Leeren";
  openConfirmOverlay();
}

function closeClearQueueConfirm() {
  closeConfirmOverlay();
}

function bindClearQueueConfirm() {
  const overlay = $("#confirm-overlay");
  if (!overlay || overlay.dataset.bound) return;
  overlay.dataset.bound = "1";

  $("#confirm-cancel")?.addEventListener("click", () => closeClearQueueConfirm());
  $("#confirm-ok")?.addEventListener("click", () => {
    // Only clear-all when this dialog is the clear-queue one
    // (multi-remove sets ok text to "Entfernen")
    const okBtn = $("#confirm-ok");
    if ((okBtn?.textContent || "").trim() !== "Leeren") return;
    closeClearQueueConfirm();
    state.queue = [];
    state.queueIndex = -1;
    unshuffledQueue = null;
    resetPlayerToIdle();
    renderQueue();
  });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeClearQueueConfirm();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !overlay.classList.contains("hidden")) {
      closeClearQueueConfirm();
    }
  });
}

function bindFullscreen() {
  $("#btn-fullscreen")?.addEventListener("click", () => toggleFullscreen());
  $("#btn-minimize")?.addEventListener("click", () => toggleFullscreen());
  $("#fs-back")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!$("#fullscreen-player")?.classList.contains("hidden")) {
      toggleFullscreen();
    }
  });

  // Phone only: swipe up on player bar → fullscreen (no real drag of the bar)
  const bar = $("#player-bar");
  if (bar) {
    let y0 = 0;
    let tracking = false;
    bar.addEventListener(
      "touchstart",
      (e) => {
        if (!window.matchMedia("(max-width: 720px)").matches) return;
        if (document.body.classList.contains("fs-open")) return;
        if (!e.touches?.[0]) return;
        y0 = e.touches[0].clientY;
        tracking = true;
      },
      { passive: true }
    );
    bar.addEventListener(
      "touchend",
      (e) => {
        if (!tracking) return;
        tracking = false;
        const y1 = e.changedTouches?.[0]?.clientY;
        if (!Number.isFinite(y1)) return;
        if (y0 - y1 > 48) toggleFullscreen();
      },
      { passive: true }
    );
  }
}

function saveAlbumViewState() {
  const game = state.currentGame;
  if (!game) return;
  const scroll = $("#track-list-scroll");
  const input = $("#game-track-search");
  albumViewMemory.set(game.id, {
    scrollTop: scroll?.scrollTop ?? 0,
    query: input?.value ?? "",
  });
}

function restoreAlbumViewState() {
  const game = state.currentGame;
  if (!game) return;
  const mem = albumViewMemory.get(game.id);
  const input = $("#game-track-search");
  const scroll = $("#track-list-scroll");
  if (input) {
    input.value = mem?.query ?? "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const clearBtn = $("#game-track-search-clear");
  if (clearBtn) clearBtn.classList.toggle("hidden", !(mem?.query || "").trim());
  requestAnimationFrame(() => {
    if (scroll && mem) scroll.scrollTop = mem.scrollTop || 0;
  });
}

function setupGameTrackSearch() {
  const input = document.getElementById("game-track-search");
  if (!input) return;

  const clean = input.cloneNode(true);
  // restore per-album query — do NOT force empty
  const mem = state.currentGame ? albumViewMemory.get(state.currentGame.id) : null;
  clean.value = mem?.query ?? "";
  input.replaceWith(clean);

  const emptyEl = document.getElementById("track-search-empty");
  const clearBtn = document.getElementById("game-track-search-clear");

  let savedScrollBeforeSearch = null;

  function applyFilter() {
    const sc = document.querySelector(".track-list-scroll");
    const q = clean.value.trim().toLowerCase();
    if (clearBtn) clearBtn.classList.toggle("hidden", !q);

    if (!q) {
      document.querySelectorAll("#track-list .track-row").forEach((row) => {
        row.classList.remove("hidden");
      });
      if (emptyEl) emptyEl.classList.add("hidden");
      if (sc && savedScrollBeforeSearch != null) {
        sc.scrollTop = savedScrollBeforeSearch;
        savedScrollBeforeSearch = null;
      }
      return;
    }

    if (savedScrollBeforeSearch == null && sc) {
      savedScrollBeforeSearch = sc.scrollTop;
    }

    const y = sc?.scrollTop ?? 0;
    let visible = 0;
    document.querySelectorAll("#track-list .track-row").forEach((row) => {
      const name = (row.querySelector(".track-name")?.textContent || "").toLowerCase();
      const sub = (row.querySelector(".track-sub")?.textContent || "").toLowerCase();
      const show = name.includes(q) || sub.includes(q);
      row.classList.toggle("hidden", !show);
      if (show) visible++;
    });
    if (emptyEl) emptyEl.classList.toggle("hidden", visible > 0);
    if (sc) {
      sc.style.overflowAnchor = "none";
      sc.scrollTop = y;
    }
  }

  clean.addEventListener("input", applyFilter);
  clearBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    clean.value = "";
    applyFilter();
    clean.focus();
  });
  applyFilter();
}

/** True if collapsing the header would still leave scrollable track content. */
function headerCanCollapse() {
  const sc = document.querySelector(".track-list-scroll");
  const sticky = document.querySelector(".game-sticky-top");
  if (!sc || !sticky) return false;
  if (sticky.classList.contains("is-collapsed")) return true; // already collapsed
  const overflow = sc.scrollHeight - sc.clientHeight;
  const expandedH = sticky.offsetHeight || 0;
  const collapsedH = 72; // matches compact sticky height
  const delta = Math.max(0, expandedH - collapsedH);
  // Need leftover overflow after the scroller gains `delta` height
  return overflow > delta + 24;
}

function toggleGameHeaderCollapse(force) {
  const sticky = document.querySelector(".game-sticky-top");
  const scroller = document.querySelector(".track-list-scroll");
  if (!sticky) return;

  const willCollapse =
    typeof force === "boolean" ? force : !sticky.classList.contains("is-collapsed");

  // Already in that state
  if (willCollapse === sticky.classList.contains("is-collapsed")) return;

  // Edit mode: never expand (stay collapsed until exit)
  if (document.body.classList.contains("pl-editing") && !willCollapse) {
    return;
  }

  // No room to collapse → never start the anim (avoids expand flash)
  if (willCollapse && !headerCanCollapse()) {
    const btn = $("#game-header-toggle");
    if (btn) btn.setAttribute("aria-expanded", "true");
    return;
  }

  sticky.classList.toggle("is-collapsed", willCollapse);
  sticky.classList.add("is-animating-header");

  const titleEl = $("#game-title");
  if (titleEl) {
    titleEl.textContent = willCollapse
      ? titleEl.dataset.short || titleEl.dataset.full
      : titleEl.dataset.full || titleEl.textContent;
  }

  const btn = $("#game-header-toggle");
  if (btn) btn.setAttribute("aria-expanded", willCollapse ? "false" : "true");

  // ── Lock scroll on mobile for the whole animation ──
  const mobile =
    typeof isMobileLike === "function"
      ? isMobileLike()
      : window.matchMedia("(hover: none) and (pointer: coarse)").matches;

  if (mobile && scroller) {
    const lockedY = scroller.scrollTop;
    scroller.dataset.scrollLocked = "1";
    scroller.style.overflowY = "hidden";
    scroller.style.touchAction = "none";
    scroller.scrollTop = lockedY;
    void scroller.offsetHeight;
    scroller.scrollTop = lockedY;

    const unlock = () => {
      if (scroller.dataset.scrollLocked !== "1") return;
      delete scroller.dataset.scrollLocked;
      scroller.style.overflowY = "";
      scroller.style.touchAction = "";
      scroller.scrollTop = lockedY;
      sticky.classList.remove("is-animating-header");
    };

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      sticky.removeEventListener("transitionend", onEnd);
      unlock();
    };
    const onEnd = (e) => {
      if (e.target !== sticky && !sticky.contains(e.target)) return;
      finish();
    };
    sticky.addEventListener("transitionend", onEnd);
    setTimeout(finish, 480);
  } else {
    setTimeout(() => sticky.classList.remove("is-animating-header"), 450);
  }
  // (removed snap-back RAF — that caused the flash)
}

function bindGameHeaderToggle() {
  const btn = $("#game-header-toggle");
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
    if (document.body.classList.contains("pl-editing")) return; // locked collapsed
    const sticky = document.querySelector(".game-sticky-top");
    const collapsed = sticky?.classList.contains("is-collapsed");
    if (!collapsed && !headerCanCollapse()) return;
    toggleGameHeaderCollapse();
  });
}


function updateTrackFade() {
  // Sticky header is outside #track-list-scroll — rows never pass under it.
  // Clear any leftover per-row opacity from older builds.
  const scroller = document.querySelector(".track-list-scroll");
  if (!scroller) return;
  scroller.querySelectorAll(".track-row").forEach((row) => {
    row.style.opacity = "";
    row.style.pointerEvents = "";
    row.style.transition = "";
    row.classList.remove("is-faded-out");
  });
}

function bindTrackListFade() {
  const scroller = document.querySelector(".track-list-scroll");
  if (!scroller) return;

  if (scroller.dataset.fadeBound === "1") {
    updateTrackFade();
    return;
  }
  scroller.dataset.fadeBound = "1";
  scroller.addEventListener(
    "scroll",
    () => armAlbumUserScroll(1200),
    { passive: true }
  );

  const COLLAPSE_AT = 72;
  const EXPAND_AT = 8;
  let lastY = 0;
  let ignoreUntil = 0;
  let ignoreDir = 0;
  let ticking = false;

  const onScroll = () => {
    // While locked, force position and ignore collapse logic
    if (scroller.dataset.scrollLocked === "1") {
      return;
    }

    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      if (scroller.dataset.scrollLocked === "1") return;

      updateTrackFade();

      if (!settings.autoCollapseAlbum) {
        lastY = scroller.scrollTop;
        return;
      }
      if ((!state.currentGame && !state.currentPlaylist) || !gameDetail?.classList.contains("active")) {
        lastY = scroller.scrollTop;
        return;
      }

      const sticky = document.querySelector(".game-sticky-top");
      if (!sticky) {
        lastY = scroller.scrollTop;
        return;
      }

      const y = scroller.scrollTop;
      const goingDown = y > lastY + 1;
      const goingUp = y < lastY - 1;
      const collapsed = sticky.classList.contains("is-collapsed");
      const animating = sticky.classList.contains("is-animating-header");
      const now = performance.now();
      const locked =
        now < ignoreUntil &&
        ((ignoreDir > 0 && goingDown) || (ignoreDir < 0 && goingUp));

      if (!animating && !locked) {
        const canScroll = headerCanCollapse();
        if (!collapsed && canScroll && y >= COLLAPSE_AT && goingDown) {
          lastY = y;
          toggleGameHeaderCollapse(true);
          ignoreUntil = now + 500;
          ignoreDir = 1;
          return;
        }
        if (
          collapsed &&
          y <= EXPAND_AT &&
          (goingUp || y <= 1) &&
          !document.body.classList.contains("pl-editing")
        ) {
          lastY = y;
          toggleGameHeaderCollapse(false);
          ignoreUntil = now + 500;
          ignoreDir = -1;
          return;
        }
      }

      lastY = y;
    });
  };

  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener(
    "scrollend",
    () => {
      if (scroller.dataset.scrollLocked === "1") return;
      updateTrackFade();
      if (!settings.autoCollapseAlbum) return;
      if ((!state.currentGame && !state.currentPlaylist) || !gameDetail?.classList.contains("active")) return;
      if (scroller.scrollHeight <= scroller.clientHeight + 24) {
        // no overflow while collapsed → force expand
        if (document.querySelector(".game-sticky-top")?.classList.contains("is-collapsed")) {
          toggleGameHeaderCollapse(false);
        }
        return;
      }
      const sticky = document.querySelector(".game-sticky-top");
      if (!sticky?.classList.contains("is-collapsed")) return;
      if (sticky.classList.contains("is-animating-header")) return;
      if (scroller.scrollTop > EXPAND_AT) return;
      if (document.body.classList.contains("pl-editing")) return;
      if (performance.now() < ignoreUntil && ignoreDir < 0) return;
      toggleGameHeaderCollapse(false);
      ignoreUntil = performance.now() + 500;
      ignoreDir = -1;
      lastY = scroller.scrollTop;
    },
    { passive: true }
  );
  window.addEventListener("resize", updateTrackFade, { passive: true });
  updateTrackFade();
  bindScrollFadeY(scroller);
}

/** Edge fade for any vertical scroller: no fade at top when scrollTop≈0, none at bottom when fully scrolled. */
function updateScrollFadeY(el) {
  if (!el) return;
  const size = parseFloat(getComputedStyle(el).getPropertyValue("--fade-size")) || 28;
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  const y = el.scrollTop;
  const top = max <= 0 ? 0 : Math.min(size, y);
  const bottom = max <= 0 ? 0 : Math.min(size, max - y);
  el.style.setProperty("--fade-top", `${top}px`);
  el.style.setProperty("--fade-bottom", `${bottom}px`);
}

/** Edge fade for horizontal scroller (games rows). */
function updateScrollFadeX(el) {
  if (!el) return;
  const size = parseFloat(getComputedStyle(el).getPropertyValue("--fade-size")) || 28;
  const max = Math.max(0, el.scrollWidth - el.clientWidth);
  const x = el.scrollLeft;
  const left = max <= 0 ? 0 : Math.min(size, x);
  const right = max <= 0 ? 0 : Math.min(size, max - x);
  el.style.setProperty("--fade-left", `${left}px`);
  el.style.setProperty("--fade-right", `${right}px`);
}

function bindScrollFadeY(el) {
  if (!el || el.dataset.scrollFadeY === "1") return;
  el.dataset.scrollFadeY = "1";
  const tick = () => updateScrollFadeY(el);
  el.addEventListener("scroll", tick, { passive: true });
  window.addEventListener("resize", tick, { passive: true });
  // content size changes
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(tick).observe(el);
  }
  tick();
}

function bindScrollFadeX(el) {
  if (!el || el.dataset.scrollFadeX === "1") return;
  el.dataset.scrollFadeX = "1";
  const tick = () => updateScrollFadeX(el);
  el.addEventListener("scroll", tick, { passive: true });
  window.addEventListener("resize", tick, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(tick).observe(el);
  }
  tick();
}

/** Call once after DOM is ready / after games list is rebuilt. */
function bindAllScrollFades() {
  document
    .querySelectorAll(
      [
        ".track-list-scroll",
        ".games-cat-scroll",
        "#games-browse",
        "#other-browse",
        "#global-search-results",
        "#lib-browse",
        ".queue-list",
        ".fs-queue-list",
        ".add-to-pl-list",
        ".custom-select-list",
        "#settings-scroll",
      ].join(", ")
    )
    .forEach(bindScrollFadeY);

  document
    .querySelectorAll(".games-row-scroll.needs-x-scroll")
    .forEach(bindScrollFadeX);
}

let contextMenuAnchor = null;
let suppressDocClickUntil = 0;
/** After long-press opens the menu, ignore the following synthetic click */
let suppressNextClickUntil = 0;

function armClickSuppress(ms = 600) {
  suppressNextClickUntil = performance.now() + ms;
  suppressDocClickUntil = Math.max(suppressDocClickUntil, suppressNextClickUntil);
}

let toastTimer = null;
/**
 * @param {string|object} message
 *   string → simple text toast
 *   { title, sub?, cover?, action? } → player-style toast with cover
 */
function showToast(message) {
  let el = document.getElementById("noma-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "noma-toast";
    el.className = "noma-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }

  // Reset content while hidden so the next open can animate from the start state
  el.classList.remove("is-visible");

  if (message && typeof message === "object") {
    const cover = message.cover || PLACEHOLDER;
    const title = message.title || "";
    const sub = message.sub || message.action || "";
    el.innerHTML = `
      <img class="noma-toast-cover" src="${escapeHtml(cover)}" alt="" draggable="false">
      <div class="noma-toast-text">
        <div class="noma-toast-title">${escapeHtml(title)}</div>
        ${sub ? `<div class="noma-toast-sub">${escapeHtml(sub)}</div>` : ""}
      </div>
    `;
    el.classList.add("has-cover");
  } else {
    el.textContent = String(message ?? "");
    el.classList.remove("has-cover");
  }

  // Force a paint of the hidden state, then show → transition always runs
  // (needed on first create and when reopening quickly)
  void el.offsetWidth;
  requestAnimationFrame(() => {
    el.classList.add("is-visible");
  });

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("is-visible");
  }, 2400);
}

let contextMenuCloseTimer = null;

function hideContextMenu() {
  contextMenuAnchor = null;
  contextTrack = null;
  document.body.classList.remove("context-menu-open");
  if (
    !contextMenu ||
    contextMenu.classList.contains("hidden") ||
    contextMenu.classList.contains("is-closing")
  ) {
    return;
  }
  contextMenu.classList.add("is-closing");
  clearTimeout(contextMenuCloseTimer);
  contextMenuCloseTimer = setTimeout(() => {
    contextMenu.classList.add("hidden");
    contextMenu.classList.remove("is-closing");
  }, 120);
}

function showContextMenu(x, y, payload, anchorEl = null) {
  if (
    anchorEl &&
    contextMenuAnchor === anchorEl &&
    contextMenu &&
    !contextMenu.classList.contains("hidden")
  ) {
    hideContextMenu();
    return;
  }

  contextTrack = payload;
  closeAllPopovers("context");
  contextMenuAnchor = anchorEl || null;

  // Header: cover + title + subtitle
  const isAlbum = !!payload?.album;
  const game = payload?.game;
  const track = payload?.track;
  const coverEl = $("#ctx-cover");
  const titleEl = $("#ctx-title");
  const subEl = $("#ctx-sub");
  if (coverEl) coverEl.src = trackCoverUrl(game, track || payload?.track);
  if (isAlbum) {
    if (titleEl) titleEl.textContent = game?.short || game?.title || "";
    if (subEl) subEl.textContent = game?.composer || `${game?.tracks?.length || 0} Titel`;
  } else {
    if (titleEl) titleEl.textContent = track?.title || "";
    if (subEl) {
      subEl.textContent =
        trackAlbumLabel(game, track) ||
        [game?.short || game?.title, game?.composer].filter(Boolean).join(" · ");
    }
  }

  const isPlaylist = !!payload?.playlist;
  if (isPlaylist) {
    const pl = payload.playlist;
    const coverSrc = playlistCoverSrc(pl);
    const url = Array.isArray(coverSrc) ? coverSrc[0] || PLACEHOLDER : coverSrc;
    if (coverEl) coverEl.src = url || PLACEHOLDER;
    if (titleEl) titleEl.textContent = pl.name || "Playlist";
    if (subEl) subEl.textContent = `${(pl.tracks || []).length} Titel`;
  }

  const alreadyInThisAlbum =
    !isAlbum &&
    !!game &&
    state.currentGame?.id === game.id &&
    gameDetail?.classList.contains("active") &&
    !gameDetail.classList.contains("hidden");

  contextMenu?.querySelectorAll(".ctx-playlist-only").forEach((btn) => {
    // hide delete for Lieblingssongs / pinLocked
    if (btn.dataset.action === "delete-playlist") {
      const pl = payload?.playlist;
      const locked = !pl || pl.id === FAVORITES_ID || pl.pinLocked;
      btn.classList.toggle("hidden", !isPlaylist || locked);
    } else if (btn.dataset.action === "pin-playlist") {
      const pl = payload?.playlist;
      btn.classList.toggle(
        "hidden",
        !isPlaylist || !pl || pl.pinLocked || pl.id === FAVORITES_ID
      );
      const lab = btn.querySelector(".ctx-pin-label");
      if (lab && pl) lab.textContent = pl.pinned ? "Loslösen" : "Anpinnen";
    } else {
      btn.classList.toggle("hidden", !isPlaylist);
    }
  });

  const fromProfile = !!payload?.fromProfile;
  contextMenu?.querySelectorAll(".ctx-open-pl-only").forEach((btn) => {
    btn.classList.toggle("hidden", !(isPlaylist && fromProfile));
  });
  contextMenu?.querySelectorAll(".ctx-open-album-only").forEach((btn) => {
    btn.classList.toggle("hidden", !(isAlbum && fromProfile));
  });
  if (fromProfile && isPlaylist) {
    // strip playlist management from profile time-row menu
    [
      "pin-playlist",
      "edit-playlist",
      "export-playlist",
      "delete-playlist",
      "add-collection-to-playlist",
      "remove-from-playlist",
    ].forEach((a) => {
      contextMenu
        ?.querySelector(`[data-action="${a}"]`)
        ?.classList.add("hidden");
    });
  }
  if (fromProfile && isAlbum) {
    contextMenu
      ?.querySelector('[data-action="add-collection-to-playlist"]')
      ?.classList.add("hidden");
  }

  // Do NOT blanket-toggle .ctx-playlist-only again — that undoes pin/delete hides for favorites.
  // hide edit for favorites
  const editBtn = contextMenu?.querySelector('[data-action="edit-playlist"]');
  if (editBtn) {
    editBtn.classList.toggle("hidden", !payload.playlist || payload.playlist.id === FAVORITES_ID);
  }

  // album-only: true album menus only (not playlist)
  contextMenu?.querySelectorAll(".ctx-album-only").forEach((btn) => {
    btn.classList.toggle("hidden", !isAlbum);
  });

  // shared album OR playlist actions
  contextMenu?.querySelectorAll(".ctx-album-or-playlist").forEach((btn) => {
    let show = isAlbum || isPlaylist;
    // "Playlist zu Playlist" only if the source playlist actually has songs
    if (show && btn.dataset.action === "add-collection-to-playlist" && isPlaylist) {
      const n = payload?.playlist?.tracks?.length || 0;
      if (n < 1) show = false;
    }
    btn.classList.toggle("hidden", !show);
  });

  contextMenu?.querySelectorAll(".ctx-track-only").forEach((btn) => {
    if (btn.dataset.action === "open-album") {
      btn.classList.toggle(
        "hidden",
        isAlbum ||
          isPlaylist ||
          alreadyInThisAlbum ||
          (typeof isStandaloneSong === "function" && isStandaloneSong(game))
      );
    } else {
      btn.classList.toggle("hidden", isAlbum || isPlaylist);
    }
  });

  const inPlaylistDetail = 
    !!state.currentPlaylist && 
    !isPlaylist && 
    !isAlbum && 
    !!track && 
    !!(payload?.fromPlaylistId || state.currentPlaylist);
    
  contextMenu?.querySelectorAll(".ctx-pl-track-only").forEach((btn) => {
    btn.classList.toggle("hidden", !inPlaylistDetail);
  });

  // Pin start / end (only first / last edge of current playlist)
  const pinPl =
    inPlaylistDetail &&
    getPlaylist(payload?.fromPlaylistId || state.currentPlaylist?.id);
  const pinGameId = game?.id;
  const pinTrackId = track?.id;
  const canPinStart =
    !!pinPl &&
    !!pinGameId &&
    !!pinTrackId &&
    trackIsInPlaylistEdge(pinPl, pinGameId, pinTrackId, "start");
  const canPinEnd =
    !!pinPl &&
    !!pinGameId &&
    !!pinTrackId &&
    trackIsInPlaylistEdge(pinPl, pinGameId, pinTrackId, "end");

  const pinStartBtn = contextMenu?.querySelector('[data-action="pl-pin-start"]');
  const pinEndBtn = contextMenu?.querySelector('[data-action="pl-pin-end"]');
  if (pinStartBtn) {
    pinStartBtn.classList.toggle("hidden", !canPinStart);
    const startUnit = canPinStart ? playlistEdgeUnit(pinPl, "start") : null;
    const startOn =
      canPinStart &&
      anchorsEqual(pinPl.shuffleAnchorStart, {
        kind: startUnit.kind,
        linkId: startUnit.linkId,
        gameId: startUnit.gameId,
        trackId: startUnit.trackId,
      });
    pinStartBtn.classList.toggle("is-on", !!startOn);
    const lab = pinStartBtn.querySelector(".ctx-pl-pin-start-label");
    if (lab && startUnit) {
      lab.textContent =
        startUnit.kind === "link"
          ? startOn
            ? "Link nicht mehr am Anfang fixieren"
            : "Link immer am Anfang spielen"
          : startOn
            ? "Nicht mehr am Anfang fixieren"
            : "Immer am Anfang spielen";
    }
  }
  if (pinEndBtn) {
    pinEndBtn.classList.toggle("hidden", !canPinEnd);
    const endUnit = canPinEnd ? playlistEdgeUnit(pinPl, "end") : null;
    const endOn =
      canPinEnd &&
      anchorsEqual(pinPl.shuffleAnchorEnd, {
        kind: endUnit.kind,
        linkId: endUnit.linkId,
        gameId: endUnit.gameId,
        trackId: endUnit.trackId,
      });
    pinEndBtn.classList.toggle("is-on", !!endOn);
    const lab = pinEndBtn.querySelector(".ctx-pl-pin-end-label");
    if (lab && endUnit) {
      lab.textContent =
        endUnit.kind === "link"
          ? endOn
            ? "Link nicht mehr am Ende fixieren"
            : "Link immer am Ende spielen"
          : endOn
            ? "Nicht mehr am Ende fixieren"
            : "Immer am Ende spielen";
    }
  }

  const queueEmpty = !state.queue.length || state.queueIndex < 0;

  const fromQueue = !!payload?.fromQueue;
  const qCut = contextMenu?.querySelector('[data-action="queue-cut"]');
  const qPaste = contextMenu?.querySelector('[data-action="queue-paste"]');
  if (qCut) {
    qCut.classList.toggle("hidden", !fromQueue);
    const n =
      fromQueue && fsQueueMulti && fsQueueSelected.size > 1
        ? fsQueueSelected.size
        : 1;
    const lab = qCut.querySelector(".ctx-queue-cut-label");
    if (lab) {
      lab.textContent = n > 1 ? `Songs ausschneiden (${n})` : "Song ausschneiden";
    }
  }
  if (qPaste) {
    const canPaste = fromQueue && queueClipboard.length > 0;
    qPaste.classList.toggle("hidden", !canPaste);
    const lab = qPaste.querySelector(".ctx-queue-paste-label");
    const n = queueClipboard.length;
    const after = settings.queuePastePos !== "before";
    if (lab) {
      lab.textContent =
        n > 1
          ? after
            ? `Songs einfügen (${n})`
            : `Songs einfügen (${n})`
          : after
            ? "Song einfügen"
            : "Song einfügen";
    }
    const arrow = qPaste.querySelector(".ctx-paste-arrow-path");
    if (arrow) {
      arrow.setAttribute(
        "d",
        after
          ? "M11 9.25h2v5.67l1.8-1.8 1.4 1.42-4.2 4.21-4.2-4.21 1.4-1.42 1.8 1.8z"
          : "M11 18.75h2v-5.67l1.8 1.8 1.4-1.42L12 9.25l-4.2 4.21 1.4 1.42 1.8-1.8z"
      );
    }
  }

  const playNextBtn = contextMenu?.querySelector('[data-action="play-next"]');
  if (playNextBtn) {
    playNextBtn.lastChild.textContent = isPlaylist
      ? " Playlist als Nächstes"
      : isAlbum
        ? " Album als Nächstes"
        : " Als Nächstes spielen";
    // tracks: hide when queue empty (replaced by play-now)
    // album/playlist: hide when queue empty (replaced by play-all / shuffle-all)
    playNextBtn.classList.toggle("hidden", queueEmpty);
  }
  const addEndBtn = contextMenu?.querySelector('[data-action="add-end"]');
  if (addEndBtn) {
    addEndBtn.lastChild.textContent = isPlaylist
      ? " Playlist ans Ende"
      : isAlbum
        ? " Album ans Ende"
        : " Ans Ende der Queue";
    addEndBtn.classList.toggle("hidden", queueEmpty);
  }
  const shuffleBtn = contextMenu?.querySelector('[data-action="shuffle-into"]');
  if (shuffleBtn) {
    shuffleBtn.lastChild.textContent = isPlaylist
      ? " Playlist in die Queue mischen"
      : " Album in die Queue mischen";
    // only for album/playlist; hide when queue empty
    shuffleBtn.classList.toggle("hidden", !(isAlbum || isPlaylist) || queueEmpty);
  }

  const playNowBtn = contextMenu?.querySelector('[data-action="play-now"]');
  if (playNowBtn) {
    // only for single tracks when queue is empty
    playNowBtn.classList.toggle("hidden", !queueEmpty || isAlbum || isPlaylist);
  }
  const playAllBtn = contextMenu?.querySelector('[data-action="play-all"]');
  if (playAllBtn) {
    playAllBtn.classList.toggle("hidden", !queueEmpty || !(isAlbum || isPlaylist));
  }
  const shuffleAllBtn = contextMenu?.querySelector('[data-action="shuffle-all"]');
  if (shuffleAllBtn) {
    shuffleAllBtn.classList.toggle("hidden", !queueEmpty || !(isAlbum || isPlaylist));
  }
  const colLabel = contextMenu?.querySelector(".ctx-collection-to-pl-label");
  if (colLabel) {
    colLabel.textContent = isPlaylist
      ? "Playlist zu Playlist hinzufügen"
      : "Album zu Playlist hinzufügen";
  }

  clearTimeout(contextMenuCloseTimer);
  contextMenu.classList.remove("is-closing");
  contextMenu.classList.remove("hidden");
  // restart the open animation (also when it is re-opened somewhere else)
  contextMenu.style.animation = "none";
  void contextMenu.offsetWidth;
  contextMenu.style.animation = "";
  const menuW = contextMenu.offsetWidth || 260;
  const menuH = contextMenu.offsetHeight || 160;
  contextMenu.style.left = `${Math.min(x, window.innerWidth - menuW - 8)}px`;
  contextMenu.style.top = `${Math.min(y, window.innerHeight - menuH - 8)}px`;

  // Only long enough to kill the ghost click after long-press — not a long lockout
  armClickSuppress(130);
  document.body.classList.add("context-menu-open");
}

function bindContextMenu() {
  contextMenu?.querySelectorAll("button[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!contextTrack) return;
      const payload = contextTrack;
      const { game, track, album } = payload;
      const action = btn.dataset.action;

      const cover = game?.cover || PLACEHOLDER;
      const albumName = game?.fullscreenName || game?.short || game?.title || "Album";
      const trackName = track?.title || "";

      // ── Playlist menu ──
      if (payload.playlist) {
        const pl = payload.playlist;
        if (action === "play-next") {
          addPlaylistPlayNext(pl);
          hideContextMenu();
          showToast({ cover: playlistThumbUrl(pl), title: pl.name, sub: "Playlist wird als Nächstes abgespielt." });
          return;
        }
        if (action === "add-end") {
          addPlaylistToEnd(pl);
          hideContextMenu();
          showToast({ cover: playlistThumbUrl(pl), title: pl.name, sub: "Playlist ans Ende der Queue sortiert." });
          return;
        }
        if (action === "shuffle-into") {
          shufflePlaylistIntoQueue(pl);
          hideContextMenu();
          showToast({ cover: playlistThumbUrl(pl), title: pl.name, sub: "Playlist in die Queue gemischt." });
          return;
        }
                if (action === "play-all") {
          const items = playlistQueueItems(pl);
          if (!items.length) {
            showToast?.("Playlist ist leer");
            hideContextMenu();
            return;
          }
          unshuffledQueue = null;
          state.queue = items;
          state.queueIndex = 0;
          state.shuffle = false;
          state.playingPlaylistId = pl.id;
          state.loopsRemaining =
            state.loopMode === "count" ? settings.loopTimes : 0;
          hideContextMenu();
          playCurrent();
          renderQueue();
          updatePlayerUI();
          showToast({
            cover: playlistThumbUrl(pl),
            title: pl.name,
            sub: "Playlist wird abgespielt.",
          });
          return;
        }
        if (action === "shuffle-all") {
          const items = playlistQueueItems(pl);
          if (!items.length) {
            showToast?.("Playlist ist leer");
            hideContextMenu();
            return;
          }
          for (let i = items.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [items[i], items[j]] = [items[j], items[i]];
          }
          unshuffledQueue = null;
          state.queue = items;
          state.queueIndex = 0;
          state.shuffle = true;
          state.playingPlaylistId = pl.id;
          state.loopsRemaining =
            state.loopMode === "count" ? settings.loopTimes : 0;
          hideContextMenu();
          playCurrent();
          renderQueue();
          updatePlayerUI();
          showToast({
            cover: playlistThumbUrl(pl),
            title: pl.name,
            sub: "Playlist wird gemischt abgespielt.",
          });
          return;
        }
        if (action === "open-playlist") {
          hideContextMenu();
          if (typeof openPlaylistDetail === "function") openPlaylistDetail(pl.id);
          return;
        }
        if (action === "add-collection-to-playlist") {
          hideContextMenu();
          openAddCollectionToPlaylistMenu({ type: "playlist", playlist: pl });
          return;
        }
        if (action === "pin-playlist") {
          if (!pl.pinLocked) {
            togglePinPlaylist(pl.id);
            renderLibrary({ animate: false });
            showToast?.(pl.pinned ? "Angepinnt" : "Losgelöst");
          }
          hideContextMenu();
          return;
        }
        if (action === "edit-playlist") {
          const pl = payload.playlist;
          hideContextMenu();
          if (!pl || pl.id === FAVORITES_ID) return;
          if (state.currentPlaylist?.id !== pl.id) openPlaylistDetail(pl.id);
          openPlaylistEditMetaModal(pl);
          return;
        }
        if (action === "export-playlist") {
          hideContextMenu();
          if (!pl) return;
          exportPlaylistToFile(pl);
          return;
        }
        if (action === "delete-playlist") {
          hideContextMenu();
          openDeletePlaylistConfirm(pl.id);
          return;
        }
        return;
      }

      // ── Album menu ──
      if (album && game) {
        if (action === "play-next") {
          addAlbumPlayNext(game);
          hideContextMenu();
          showToast({ cover, title: albumName, sub: "Album wird als Nächstes abgespielt." });
          return;
        }
        if (action === "play-all") {
          // same as header "Alles abspielen"
          unshuffledQueue = null;
          state.queue = (game.tracks || []).map((t) => ({
            gameId: game.id,
            track: t,
            insert: null,
          }));
          state.queueIndex = 0;
          state.shuffle = false;
          state.loopsRemaining =
            state.loopMode === "count" ? settings.loopTimes : 0;
          hideContextMenu();
          playCurrent();
          renderQueue();
          updatePlayerUI();
          showToast({ cover, title: albumName, sub: "Album wird abgespielt." });
          return;
        }
        if (action === "shuffle-all") {
          unshuffledQueue = null;
          const tracks = [...(game.tracks || [])];
          for (let i = tracks.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
          }
          state.queue = tracks.map((t) => ({
            gameId: game.id,
            track: t,
            insert: null,
          }));
          state.queueIndex = 0;
          state.shuffle = true;
          state.loopsRemaining =
            state.loopMode === "count" ? settings.loopTimes : 0;
          hideContextMenu();
          playCurrent();
          renderQueue();
          updatePlayerUI();
          showToast({ cover, title: albumName, sub: "Album wird gemischt abgespielt." });
          return;
        }
        if (action === "open-album-entity") {
          hideContextMenu();
          if (typeof openGameDetail === "function") openGameDetail(game.id);
          else if (typeof openGame === "function") openGame(game);
          return;
        }
        if (action === "add-end") {
          addAlbumToEnd(game);
          hideContextMenu();
          showToast({ cover, title: albumName, sub: "Album ans Ende der Queue sortiert." });
          return;
        }
        if (action === "shuffle-into") {
          shuffleAlbumIntoQueue(game);
          hideContextMenu();
          showToast({ cover, title: albumName, sub: "Album in die Queue gemischt." });
          return;
        }
        if (action === "add-collection-to-playlist") {
          hideContextMenu();
          openAddCollectionToPlaylistMenu({ type: "album", game });
          return;
        }
        return;
      }

            // ── Queue cut / paste ──
      if (payload?.fromQueue) {
        if (action === "queue-cut") {
          let idxs = [];
          if (fsQueueMulti && fsQueueSelected.size) {
            idxs = [...fsQueueSelected].sort((a, b) => a - b);
          } else if (Number.isFinite(payload.queueIndex)) {
            idxs = [payload.queueIndex];
          }
          if (!idxs.length) return;
          queueClipboard = idxs.map((i) => state.queue[i]).filter(Boolean);
          const cutCurrent = idxs.includes(state.queueIndex);
          // remove high → low
          for (let k = idxs.length - 1; k >= 0; k--) {
            const i = idxs[k];
            state.queue.splice(i, 1);
            if (state.queueIndex > i) state.queueIndex--;
            else if (state.queueIndex === i) {
              state.queueIndex = Math.min(i, state.queue.length - 1);
            }
          }
          fsQueueSelected.clear();
          hideContextMenu();
          if (state.queue.length === 0) {
            resetPlayerToIdle();
          } else if (cutCurrent) {
            state.queueIndex = Math.min(
              Math.max(0, state.queueIndex),
              state.queue.length - 1
            );
            playCurrent();
          }
          renderQueue();
          updatePlayerUI();
          showToast?.(
            queueClipboard.length > 1
              ? `${queueClipboard.length} Songs ausgeschnitten`
              : "Song ausgeschnitten"
          );
          return;
        }
        if (action === "queue-paste") {
          if (!queueClipboard.length) return;
          const after = settings.queuePastePos !== "before";
          let at = Number.isFinite(payload.queueIndex)
            ? after
              ? payload.queueIndex + 1
              : payload.queueIndex
            : state.queue.length;
          at = Math.max(0, Math.min(at, state.queue.length));
          let copies = stripQueueDupesForIncoming(
            queueClipboard.map((it) => ({ ...it, track: it.track }))
          );
          if (!copies.length) {
            queueClipboard = [];
            hideContextMenu();
            renderQueue();
            return;
          }
          const insertStart = at;
          const insertCount = copies.length;
          state.queue.splice(at, 0, ...copies);
          if (state.queueIndex >= at) state.queueIndex += copies.length;
          queueClipboard = []; // one-shot paste
          hideContextMenu();
          renderQueue();
          updatePlayerUI();
          requestAnimationFrame(() => {
            const lists = [
              document.getElementById("queue-list"),
              document.getElementById("fs-queue-list"),
            ].filter(Boolean);
            for (const list of lists) {
              for (let i = 0; i < insertCount; i++) {
                const row = list.children[insertStart + i];
                if (!row) continue;
                row.classList.remove("q-flash");
                void row.offsetWidth;
                row.classList.add("q-flash");
                setTimeout(() => row.classList.remove("q-flash"), 1600);
              }
            }
          });
          showToast?.(
            copies.length > 1
              ? `${copies.length} Songs eingefügt`
              : "Song eingefügt"
          );
          return;
        }
      }

      // ── Track menu ──
      if (game && track) {
        if (action === "play-next" || action === "play-now") {
          addPlayNext(game, track);
          hideContextMenu();
          showToast({
            cover,
            title: trackName,
            sub:
              action === "play-now"
                ? "Song wird abgespielt."
                : "Song wird als Nächstes abgespielt.",
          });
          return;
        }
        if (action === "add-end") {
          addToEnd(game, track);
          hideContextMenu();
          showToast({ cover, title: trackName, sub: "Song ans Ende der Queue sortiert." });
          return;
        }
        if (action === "add-to-playlist") {
          hideContextMenu();
          openAddToPlaylistMenu(game.id, track.id);
          return;
        }
        if (action === "open-album") {
          hideContextMenu();
          if (!$("#fullscreen-player")?.classList.contains("hidden")) toggleFullscreen();
          // remember where we came from (search / library / playlist)
          if (globalSearchOpen) {
            const q = $("#global-search-input")?.value?.trim() || "";
            if (q) searchReturn = { type: "search", query: q };
            globalSearchOpen = false;
            document.body.classList.remove("search-open", "search-mode");
            $("#global-search-results")?.classList.add("hidden");
          } else if (state.currentPlaylist) {
            searchReturn = { type: "playlist", playlistId: state.currentPlaylist.id };
          } else if (
            document.querySelector('.tab[data-tab="playlists"]')?.classList.contains("active")
          ) {
            searchReturn = { type: "library" };
          }
          openGame(game.id);
          return;
        }
        if (action === "copy-song-link") {
          hideContextMenu();
          openCopyLinkMenu(game, track);
          return;
        }
        if (action === "remove-from-playlist") {
          const pid = payload.fromPlaylistId || state.currentPlaylist?.id;
          if (pid) {
            setTrackInPlaylist(pid, game.id, track.id, false);
            const live = getPlaylist(pid);
            if (live) refreshPlaylistShuffleAnchors(live);
            hideContextMenu();
            syncTrackPlusButtons(game.id, track.id);
            if (state.currentPlaylist?.id === pid) {
              refreshOpenPlaylistDetail({
                flashTrackId: track.id,
                flashType: "remove",
              });
            }
            showToast?.({
              cover: game.cover || PLACEHOLDER,
              title: track.title,
              sub: "Aus Playlist entfernt",
            });
          }
          return;
        }
        if (action === "pl-pin-start" || action === "pl-pin-end") {
          const pid = payload.fromPlaylistId || state.currentPlaylist?.id;
          const live = pid && getPlaylist(pid);
          if (!live) return;
          const edge = action === "pl-pin-start" ? "start" : "end";
          if (!trackIsInPlaylistEdge(live, game.id, track.id, edge)) return;
          togglePlaylistShuffleAnchor(live, edge);
          saveUserLibrary();
          hideContextMenu();
          const on =
            edge === "start"
              ? !!live.shuffleAnchorStart
              : !!live.shuffleAnchorEnd;
          const isLink =
            (edge === "start"
              ? live.shuffleAnchorStart?.kind
              : live.shuffleAnchorEnd?.kind) === "link" ||
            playlistEdgeUnit(live, edge)?.kind === "link";
          showToast?.({
            cover: game.cover || PLACEHOLDER,
            title: track.title,
            sub: on
              ? isLink
                ? edge === "start"
                  ? "Link bleibt beim Mischen am Anfang"
                  : "Link bleibt beim Mischen am Ende"
                : edge === "start"
                  ? "Song bleibt beim Mischen am Anfang"
                  : "Song bleibt beim Mischen am Ende"
              : "Fixierung aufgehoben",
          });
          return;
        }
      }
    });
  });


  // Capture: kill the ghost click that fires after a long-press opens the menu
  document.addEventListener(
    "click",
    (e) => {
      if (performance.now() >= suppressNextClickUntil) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );

  document.addEventListener("click", (e) => {
    if (performance.now() < suppressDocClickUntil) return;
    if (e.target.closest("#context-menu")) return;
    if (e.target.closest(".track-actions")) return;
    if (e.target.closest("#album-menu-btn")) return;
    // player-left / fs now-playing use click for fullscreen — don't special-case them here
    hideContextMenu();
  });

  const closeOnScroll = (e) => {
    // Lyrics auto-scroll / center jumps must not dismiss the menu
    if (typeof lyricsProgrammaticScroll !== "undefined" && lyricsProgrammaticScroll) {
      return;
    }
    const t = e?.target;
    if (t && (t.id === "fs-lyrics-scroll" || t.closest?.("#fs-lyrics-scroll"))) {
      return;
    }
    if (contextMenu && !contextMenu.classList.contains("hidden")) {
      hideContextMenu();
    }
  };
  $("#queue-list")?.addEventListener("scroll", closeOnScroll, { passive: true });
  document
    .querySelector(".track-list-scroll")
    ?.addEventListener("scroll", closeOnScroll, { passive: true });
  document
    .querySelector(".content")
    ?.addEventListener("scroll", closeOnScroll, { passive: true });
  window.addEventListener("scroll", closeOnScroll, { passive: true, capture: true });

  // ── Now-playing (bottom bar + fullscreen) ──
  function openNowPlayingContext(x, y) {
    if (state.queueIndex < 0 || !state.queue.length) return;
    const item = state.queue[state.queueIndex];
    if (!item) return;
    const game = LIBRARY.find((g) => g.id === item.gameId);
    if (!game) return;
    showContextMenu(x, y, { game, track: item.track, fromQueue: true, queueIndex: state.queueIndex });
  }

  function bindNowPlayingTarget(el) {
    if (!el || el.dataset.ctxBound === "1") return;
    el.dataset.ctxBound = "1";

    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openNowPlayingContext(e.clientX, e.clientY);
    });

    const isFsArt =
      el.id === "fs-cover" || el.id === "fs-title" || el.id === "fs-game";
    const isPlayerLeft =
      el.id === "player-left" || el.classList?.contains("player-left");

    if (isFsArt || isPlayerLeft) {
      el.style.cursor = "pointer";
      el.addEventListener("click", (e) => {
        if (el.dataset.suppressClick === "1") {
          delete el.dataset.suppressClick;
          return;
        }
        if (performance.now() < suppressDocClickUntil) return;
        if (isFsArt) {
          e.preventDefault();
          togglePlay();
        } else if (isPlayerLeft) {
          e.preventDefault();
          if ($("#fullscreen-player")?.classList.contains("hidden")) {
            toggleFullscreen();
          }
        }
      });
    }

    let lpTimer = null;
    let lpMoved = false;
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse") return;
        lpMoved = false;
        const x = e.clientX;
        const y = e.clientY;
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (lpMoved) return;
          openNowPlayingContext(x, y);
          el.dataset.suppressClick = "1";
          suppressDocClickUntil = performance.now() + 130;
        }, 480);
      },
      { passive: true }
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!lpTimer) return;
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) {
          lpMoved = true;
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      },
      { passive: true }
    );
    const cancelLp = () => {
      clearTimeout(lpTimer);
      lpTimer = null;
    };
    el.addEventListener("pointerup", cancelLp);
    el.addEventListener("pointercancel", cancelLp);
  }

  bindNowPlayingTarget($("#player-left"));
  bindNowPlayingTarget($("#fs-cover"));
  bindNowPlayingTarget($("#fs-title"));
  bindNowPlayingTarget($("#fs-game"));
}

const PRESS_MIN_MS_MOUSE = 120; // lower on mouse
const PRESS_MIN_MS_TOUCH = 150; // higher on touchscreen

function pressMinMs(e) {
  // pointerType: "touch" | "pen" | "mouse"
  if (e?.pointerType === "touch" || e?.pointerType === "pen") {
    return PRESS_MIN_MS_TOUCH;
  }
  // fallback: coarse pointer (phones/tablets without reliable pointerType)
  if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) {
    return PRESS_MIN_MS_TOUCH;
  }
  return PRESS_MIN_MS_MOUSE;
}

function bindPressMinHold(root = document) {
  const selector =
  ".ctrl-btn, .play-btn, #btn-play, .primary-btn, .tab, .back-btn, .settings-btn, .circle-btn, .header-toggle-btn, .fs-back-btn, .confirm-btn, .game-card, .games-view-btn, .games-row-title, #play-all-btn, #shuffle-all-btn, #album-menu-btn, #album-lib-btn, #pl-loops-btn, #pl-edit-btn, #pl-edit-save, #pl-edit-cancel, #pl-add-songs-chip, #pl-multi-btn, #pl-multi-select-all, #pl-multi-add-pl, #pl-multi-trash, #pl-clear-loops-btn, #settings-reset-btn, .gs-tool-btn, .gs-chip, .gs-fav-btn, .gs-lib-btn, .track-fav-btn, .context-menu button, #loop-menu button, [data-loop-delta], .card-hover-play, .card-hover-menu, .pl-list-menu, .lib-create-chip, .lib-filter-btn, .pl-card, .pl-list-row, #btn-play, #btn-sleep, #btn-settings, #btn-profile, .sleep-btn, .settings-btn, .topbar .tab, .play-btn";
  root.querySelectorAll(selector).forEach((btn) => {
    if (btn.dataset.pressBound === "1") return;
    btn.dataset.pressBound = "1";

    let downAt = 0;
    let minHold = PRESS_MIN_MS_MOUSE;
    let clearTimer = null;
    let pointerId = null;

    const clear = () => {
      const elapsed = performance.now() - downAt;
      const wait = Math.max(0, minHold - elapsed);
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        btn.classList.remove("is-pressed");
        pointerId = null;
      }, wait);
    };

    btn.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button != null && e.button !== 0) return;
        // Don't capture on game/playlist cards when the real target is a nested control
        if (
          btn.matches(".game-card, .pl-card, .pl-list-row") &&
          e.target.closest(
            "button, .card-hover-actions, .card-hover-play, .card-hover-menu, .pl-list-menu"
          )
        ) {
          return;
        }
        clearTimeout(clearTimer);
        downAt = performance.now();
        minHold = pressMinMs(e);
        pointerId = e.pointerId;
        btn.classList.add("is-pressed");
        // No capture on toolbar chips — capture steals the click onto the view button under the panel on iPad
        if (
          !btn.matches(
            ".gs-chip, .lib-filter-btn, [data-lib-sort], [data-lib-dir], [data-lib-filter]"
          )
        ) {
          try {
            btn.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
      },
      { passive: true }
    );

    // Only end press on up/cancel — NOT pointerleave
    // (play button swaps icons → would kill is-pressed instantly)
    btn.addEventListener(
      "pointerup",
      (e) => {
        if (pointerId != null && e.pointerId !== pointerId) return;
        try {
          btn.releasePointerCapture?.(e.pointerId);
        } catch (_) {}
        clear();
      },
      { passive: true }
    );

    btn.addEventListener(
      "pointercancel",
      (e) => {
        if (pointerId != null && e.pointerId !== pointerId) return;
        clear();
      },
      { passive: true }
    );

    btn.addEventListener(
      "lostpointercapture",
      () => {
        if (btn.classList.contains("is-pressed")) clear();
      },
      { passive: true }
    );
  });
}

function bindPlayerChrome() {
  $("#btn-play")?.addEventListener("click", () => {
    if (isAndroidDevice() && !state.playing) {
      kickAndroidMediaBridgeSync();
    }
    togglePlay();
  });
  $("#btn-prev")?.addEventListener("click", prevTrack);
  $("#btn-next")?.addEventListener("click", nextTrack);
  $("#btn-loop")?.addEventListener("click", toggleLoop);
  $("#btn-shuffle")?.addEventListener("click", toggleShuffle);

  $("#fs-back")?.addEventListener("click", () => {
    if (!$("#fullscreen-player")?.classList.contains("hidden")) {
      toggleFullscreen();
    }
  });

  const bar = $("#progress-bar");
  if (!bar) return;

  function ratioFromClientX(clientX) {
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  }

  function currentDuration() {
    if (useMediaEl) {
      const cur =
        (typeof activeMedia === "function" ? activeMedia() : null) || mediaEl;
      const item = state.queue[state.queueIndex];
      let d = cur ? resolveMediaDuration(cur, item?.track) : 0;
      if (!(d > 0)) {
        const fromJson = Number(item?.track?.duration);
        if (Number.isFinite(fromJson) && fromJson > 0) d = fromJson;
        else if (Number.isFinite(state.duration) && state.duration > 0) {
          d = state.duration;
        }
      }
      return d;
    }
    return decodedBuffer?.duration || state.duration || 0;
  }

  function paintSeek(ratio) {
    const duration = currentDuration();
    if (!duration) return 0;
    const seekTo = ratio * duration;
    $("#progress-fill").style.width = `${ratio * 100}%`;
    $("#time-current").textContent = formatTime(seekTo);
    return seekTo;
  }

  bar.addEventListener("pointerdown", (e) => {
    if (transitioning) return;
    const hasMedia =
      useMediaEl &&
      ((typeof activeMedia === "function" && activeMedia()) || mediaEl);
    if (!decodedBuffer && !hasMedia) return;
    scrubbing = true;
    document.body.classList.add("is-scrubbing");
    try {
      bar.setPointerCapture(e.pointerId);
    } catch (_) {}
    paintSeek(ratioFromClientX(e.clientX));
    e.preventDefault();
  });

  window.addEventListener("pointermove", (e) => {
    if (!scrubbing) return;
    paintSeek(ratioFromClientX(e.clientX));
  });

  window.addEventListener("pointerup", (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    document.body.classList.remove("is-scrubbing");

    const duration = currentDuration();
    if (!(duration > 0)) return;

    const seekTo = paintSeek(ratioFromClientX(e.clientX));
    // Same path as lyric-line seek: resets lastLoopCycle, soft-end, lyrics clocks
    seekToSeconds(seekTo);
  });

  window.addEventListener("pointercancel", () => {
    scrubbing = false;
    document.body.classList.remove("is-scrubbing");
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setMarqueeText(el, text) {
  if (!el) return;
  const wrap = el.closest(".marquee-wrap");
  el.textContent = text ?? "";
  el.style.removeProperty("--marquee-dist");
  el.style.removeProperty("--marquee-dur");
  wrap?.classList.remove("is-overflowing", "is-scrolling", "mq-end", "mq-cross");
  if (wrap) {
    wrap.style.setProperty("--mq-left", "1");
    wrap.style.setProperty("--mq-right", "0");
    if (wrap._mqTimer) {
      clearInterval(wrap._mqTimer);
      wrap._mqTimer = null;
    }
  }

  // FS title is plain text + CSS ellipsis — never marquee
  if (el.id === "fs-title") return;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!wrap || !el) return;
      const overflow = el.scrollWidth - wrap.clientWidth;
      if (overflow <= 4) return; // fits — no scroll
      wrap.classList.add("is-overflowing");
      // Exact overflow only (fades are narrow so we don't need extra pad)
      const dist = Math.max(0, overflow);
      const dur = Math.max(8, Math.min(18, dist / 30));
      el.style.setProperty("--marquee-dist", `${dist}px`);
      el.style.setProperty("--marquee-dur", `${dur}s`);

      const ms = dur * 1000;
      const beat = () => {
        // hold at start
        wrap.classList.remove("is-scrolling", "mq-end", "mq-cross");
        wrap.style.setProperty("--mq-left", "1");
        wrap.style.setProperty("--mq-right", "0");
        setTimeout(() => {
          wrap.classList.add("is-scrolling");
          wrap.style.setProperty("--mq-left", "0");
          wrap.style.setProperty("--mq-right", "0");
        }, ms * 0.12);
        // end of travel — solid right edge so last letters aren't masked
        setTimeout(() => {
          wrap.classList.add("mq-end");
          wrap.style.setProperty("--mq-left", "0");
          wrap.style.setProperty("--mq-right", "1");
        }, ms * 0.72);
        // crossfade while opacity is 0 — both edges solid (no pop)
        setTimeout(() => {
          wrap.classList.add("mq-cross");
          wrap.style.setProperty("--mq-left", "1");
          wrap.style.setProperty("--mq-right", "1");
        }, ms * 0.84);
        // still opacity 0 here — arm start fades before text comes back
        setTimeout(() => {
          wrap.classList.remove("is-scrolling", "mq-end", "mq-cross");
          wrap.style.setProperty("--mq-left", "1");
          wrap.style.setProperty("--mq-right", "0");
        }, ms * 0.90);
      };
      if (wrap._mqTimer) clearInterval(wrap._mqTimer);
      beat();
      wrap._mqTimer = setInterval(beat, ms);
    });
  });
}

// re-check on resize
window.addEventListener(
  "resize",
  () => {
    const now = $("#now-title");
    if (now) setMarqueeText(now, now.textContent);
  },
  { passive: true }
);

function updateProfileAvatar(name) {
  const el = $("#profile-avatar-initials");
  if (!el) return;
  const t = (name || "").trim();
  if (!t) {
    el.textContent = "?";
    return;
  }
  const parts = t.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? (parts[0][0] + parts[1][0]).toUpperCase()
      : t.slice(0, 2).toUpperCase();
  el.textContent = initials;
}

function syncProfileForm() {
  const p = loadProfile();
  const input = $("#profile-display-name");
  if (input) input.value = p.displayName || "";
  updateProfileAvatar(p.displayName || "");

  // Only real games that exist in LIBRARY (ignore stray / playlist ids)
  const games = (userLib.libraryAlbums || []).filter((gid) =>
    LIBRARY.some((g) => g.id === gid)
  ).length;
  const playlists = Array.isArray(userLib?.playlists) ? userLib.playlists.length : 0;
  const fav = getPlaylist(FAVORITES_ID)?.tracks?.length || 0;

  const setText = (id, n) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(n);
  };
  setText("profile-stat-games", games);
  setText("profile-stat-playlists", playlists);
  setText("profile-stat-favs", fav);

  // Listening stats
  flushListenTime();
  const ls = loadListenStats();
  setText("profile-stat-listen-total", formatListenDuration(visibleListenTotal(ls)));
  setText("profile-stat-listen-week", formatListenDuration(visibleListenWeek(ls, isoWeekKey())));

  // Top track by seconds
  let topTrack = null;
  let topTrackSec = 0;
  for (const [key, v] of Object.entries(ls.tracks || {})) {
    if ((v.sec || 0) > topTrackSec) {
      topTrackSec = v.sec || 0;
      topTrack = { key, ...v };
    }
  }
  const trackTitleEl = $("#profile-top-track-title");
  const trackSubEl = $("#profile-top-track-sub");
  const trackCoverEl = $("#profile-top-track-cover");
  if (topTrack && topTrackSec > 0) {
    const [gameId, trackId] = topTrack.key.split("::");
    const game = LIBRARY.find((g) => g.id === gameId);
    const track = game?.tracks?.find((t) => t.id === trackId);
    if (trackTitleEl) trackTitleEl.textContent = track?.title || "Unbekannt";
    if (trackSubEl) {
      trackSubEl.textContent = [
        game?.title || game?.short || "",
        formatListenDuration(topTrackSec),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    if (trackCoverEl) {
      trackCoverEl.src =
        (typeof trackCoverUrl === "function"
          ? trackCoverUrl(game, track)
          : track?.cover || game?.cover) || PLACEHOLDER;
      trackCoverEl.hidden = false;
    }
  } else {
    if (trackTitleEl) trackTitleEl.textContent = "—";
    if (trackSubEl) trackSubEl.textContent = "Noch nichts gehört";
    if (trackCoverEl) trackCoverEl.hidden = true;
  }

  // Top game
  let topGameId = null;
  let topGameSec = 0;
  for (const [gid, v] of Object.entries(ls.games || {})) {
    if ((v.sec || 0) > topGameSec) {
      topGameSec = v.sec || 0;
      topGameId = gid;
    }
  }
  const gameTitleEl = $("#profile-top-game-title");
  const gameSubEl = $("#profile-top-game-sub");
  const gameCoverEl = $("#profile-top-game-cover");
  if (topGameId && topGameSec > 0) {
    const game = LIBRARY.find((g) => g.id === topGameId);
    if (gameTitleEl) gameTitleEl.textContent = game?.title || game?.short || topGameId;
    if (gameSubEl) {
      gameSubEl.textContent = [
        game?.composer || "",
        formatListenDuration(topGameSec),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    if (gameCoverEl) {
      gameCoverEl.src = game?.cover || PLACEHOLDER;
      gameCoverEl.hidden = false;
    }
  } else {
    if (gameTitleEl) gameTitleEl.textContent = "—";
    if (gameSubEl) gameSubEl.textContent = "Noch nichts gehört";
    if (gameCoverEl) gameCoverEl.hidden = true;
  }

  // Top playlist
  let topPlId = null;
  let topPlSec = 0;
  for (const [pid, v] of Object.entries(ls.playlists || {})) {
    if ((v.sec || 0) > topPlSec) {
      topPlSec = v.sec || 0;
      topPlId = pid;
    }
  }
  const plTitleEl = $("#profile-top-pl-title");
  const plSubEl = $("#profile-top-pl-sub");
  const plCoverEl = $("#profile-top-pl-cover");
  if (topPlId && topPlSec > 0) {
    const pl = getPlaylist(topPlId);
    // Playlist may be gone (deleted / other account) — don't call cover helpers with null
    if (!pl) {
      if (plTitleEl) plTitleEl.textContent = "—";
      if (plSubEl) plSubEl.textContent = "Noch nichts gehört";
      if (plCoverEl) {
        plCoverEl.hidden = true;
        plCoverEl.innerHTML = "";
      }
    } else {
    if (plTitleEl) plTitleEl.textContent = pl.name || topPlId;
    if (plSubEl) plSubEl.textContent = formatListenDuration(topPlSec);
    if (plCoverEl) {
      plCoverEl.hidden = false;
      plCoverEl.classList.remove("is-single");
      plCoverEl.innerHTML = "";
      const src = typeof playlistCoverSrc === "function" ? playlistCoverSrc(pl) : null;
      if (Array.isArray(src)) {
        src.slice(0, 4).forEach((u) => {
          const img = document.createElement("img");
          img.src = u || PLACEHOLDER;
          img.alt = "";
          img.draggable = false;
          plCoverEl.appendChild(img);
        });
      } else {
        plCoverEl.classList.add("is-single");
        const img = document.createElement("img");
        img.src = src || (pl?.id === FAVORITES_ID ? "Assets/PlaylistCovers/FavSongsCover.png" : PLACEHOLDER);
        img.alt = "";
        img.draggable = false;
        plCoverEl.appendChild(img);
      }
    }
  }  // end else (pl exists)
  } else {
    if (plTitleEl) plTitleEl.textContent = "—";
    if (plSubEl) plSubEl.textContent = "Noch nichts gehört";
    if (plCoverEl) {
      plCoverEl.hidden = true;
      plCoverEl.innerHTML = "";
    }
  }

  getAuthUser?.().then((u) => {
    updateAuthPanels?.(u);
    const meta = loadSyncMeta?.() || {};
    if (u) {
      setProfileSyncUI?.({
        status: "Bereit",
        hint: "Bibliothek & Einstellungen (ohne Lautstärke)",
        last: formatSyncTime?.(meta.lastPushAt || meta.lastPullAt),
      });
    }
  });
}

let profileReturn = null;
let profileCloseTimer = null;

function openProfile() {
  // only one panel
  if (!$("#settings-view")?.classList.contains("hidden")) {
    // close settings instantly (no return restore) then open profile
    const sv = $("#settings-view");
    clearTimeout(settingsCloseTimer);
    sv?.classList.add("hidden");
    sv?.classList.remove("is-closing");
    document.body.classList.remove("settings-open");
    settingsReturn = null;
  }

  if (typeof cancelEditIfNeeded === "function") cancelEditIfNeeded();

  if (!gameDetail.classList.contains("hidden") && state.currentPlaylist) {
    profileReturn = { type: "playlist", playlistId: state.currentPlaylist.id };
  } else if (!gameDetail.classList.contains("hidden") && state.currentGame) {
    profileReturn = { type: "game", gameId: state.currentGame.id };
  } else if ($("#tab-playlists")?.classList.contains("active")) {
    profileReturn = { type: "playlists" };
  } else if ($("#tab-other")?.classList.contains("active")) {
    profileReturn = { type: "other", tab: otherViewTab || "movies" };
  } else {
    profileReturn = { type: "games" };
  }

  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  gameDetail.classList.add("hidden");
  gameDetail.classList.remove("active");
  clearDetailHeroBg();
  clearTimeout(profileCloseTimer);
  $("#profile-view")?.classList.remove("is-closing");
  $("#profile-view")?.classList.remove("hidden");
  document.body.classList.add("profile-open");

    if (typeof markPhoneChrome === "function") markPhoneChrome("profile");

  if (typeof bindScrollFadeY === "function") {
    bindScrollFadeY(document.getElementById("profile-scroll"));
  }
  syncProfileForm();
}

function closeProfile() {
  const view = $("#profile-view");
  if (!view || view.classList.contains("hidden") || view.classList.contains("is-closing")) return;

  view.classList.add("is-closing");
  clearTimeout(profileCloseTimer);
  profileCloseTimer = setTimeout(() => {
    view.classList.add("hidden");
    view.classList.remove("is-closing");
    document.body.classList.remove("profile-open");
    if (typeof syncPhoneTabbar === "function") {
      const active = document.querySelector(".tabs .tab.active, #topbar-tabs .tab.active");
      syncPhoneTabbar(active?.dataset?.tab || "games");
    }
  }, 290);

  const ret = profileReturn;
  profileReturn = null;

  if (ret?.type === "playlist" && ret.playlistId) {
    openPlaylistDetail(ret.playlistId);
  } else if (ret?.type === "game" && ret.gameId) {
    openGame(ret.gameId);
  } else if (ret?.type === "playlists") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-playlists")?.classList.add("active");
    if (typeof renderLibrary === "function") renderLibrary({ animate: false });
  } else if (ret?.type === "other") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-other")?.classList.add("active");
    otherViewTab = ret.tab || otherViewTab || "movies";
    document.querySelectorAll("[data-other-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.otherView === otherViewTab);
    });
    if (typeof renderOther === "function") renderOther({ animate: false });
  } else {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-games")?.classList.add("active");
    if (typeof renderGames === "function") renderGames({ animate: false });
  }

  if (typeof syncPhoneTabbar === "function") {
    const active = document.querySelector(".tabs .tab.active, #topbar-tabs .tab.active");
    syncPhoneTabbar(active?.dataset?.tab || "games");
  }
}

let settingsReturn = null; // { type: "games"|"playlists"|"game"|"playlist", gameId?, playlistId? }

function openSettings() {
    // only one panel
  if (!$("#profile-view")?.classList.contains("hidden")) {
    const pv = $("#profile-view");
    clearTimeout(profileCloseTimer);
    pv?.classList.add("hidden");
    pv?.classList.remove("is-closing");
    document.body.classList.remove("profile-open");
    profileReturn = null;
  }
  // Discard playlist edit so multi-select chrome is gone when we come back
  if (typeof cancelEditIfNeeded === "function") cancelEditIfNeeded();

  // remember where we were (detail first, then tabs)
  if (!gameDetail.classList.contains("hidden") && state.currentPlaylist) {
    settingsReturn = {
      type: "playlist",
      playlistId: state.currentPlaylist.id,
    };
  } else if (!gameDetail.classList.contains("hidden") && state.currentGame) {
    settingsReturn = { type: "game", gameId: state.currentGame.id };
  } else if ($("#tab-playlists")?.classList.contains("active")) {
    settingsReturn = { type: "playlists" };
  } else if ($("#tab-other")?.classList.contains("active")) {
    settingsReturn = { type: "other", tab: otherViewTab || "movies" };
  } else {
    settingsReturn = { type: "games" };
  }

  // hide main panels, show settings (do not clear state.current*)
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  gameDetail.classList.add("hidden");
  gameDetail.classList.remove("active");
  clearDetailHeroBg();
  clearTimeout(settingsCloseTimer);
  $("#settings-view")?.classList.remove("is-closing");
  $("#settings-view")?.classList.remove("hidden");
  document.body.classList.add("settings-open");
  if (typeof markPhoneChrome === "function") markPhoneChrome("settings");

  bindScrollFadeY(document.getElementById("settings-scroll"));
  syncSettingsForm();
}

let settingsCloseTimer = null;

function closeSettings() {
  const view = $("#settings-view");
  if (!view || view.classList.contains("hidden") || view.classList.contains("is-closing")) return;

  // settings fade out on top while the page underneath already comes back
  view.classList.add("is-closing");
  clearTimeout(settingsCloseTimer);
  settingsCloseTimer = setTimeout(() => {
    view.classList.add("hidden");
    view.classList.remove("is-closing");
    document.body.classList.remove("settings-open");
    if (typeof syncPhoneTabbar === "function") {
    const active = document.querySelector(".tabs .tab.active, #topbar-tabs .tab.active");
    syncPhoneTabbar(active?.dataset?.tab || "games");
  }
  }, 290);

  const ret = settingsReturn;
  settingsReturn = null;

  if (ret?.type === "playlist" && ret.playlistId) {
    openPlaylistDetail(ret.playlistId);
  } else if (ret?.type === "game" && ret.gameId) {
    openGame(ret.gameId);
  } else if (ret?.type === "playlists") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="playlists"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-playlists")?.classList.add("active");
    if (typeof renderLibrary === "function") renderLibrary({ animate: false });
    } else if (ret?.type === "other") {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="other"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-other")?.classList.add("active");
    otherViewTab = ret.tab || otherViewTab || "movies";
    document.querySelectorAll("[data-other-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.otherView === otherViewTab);
    });
    if (typeof renderOther === "function") renderOther({ animate: false });
  } else {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelector('.tab[data-tab="games"]')?.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $("#tab-games")?.classList.add("active");
    if (typeof renderGames === "function") renderGames({ animate: false });
  }
}

function playlistThumbUrl(pl) {
  if (!pl) return PLACEHOLDER;
  if (pl.id === FAVORITES_ID) return "Assets/PlaylistCovers/FavSongsCover.png";
  const src = playlistCoverSrc(pl);
  if (Array.isArray(src)) return src[0] || PLACEHOLDER;
  return src || PLACEHOLDER;
}

/** HTML thumb: single <img> or 2×2 mosaic */
function playlistThumbHtml(pl, className = "pl-thumb-mosaic") {
  if (!pl) {
    return `<img class="${className}" src="${escapeHtml(PLACEHOLDER)}" alt="">`;
  }
  if (pl.id === FAVORITES_ID) {
    return `<img class="${className}" src="Assets/PlaylistCovers/FavSongsCover.png" alt="">`;
  }
  const src = playlistCoverSrc(pl);
  if (Array.isArray(src)) {
    return `<div class="pl-cover-mosaic ${className}">${src
      .map((u) => `<img src="${escapeHtml(u)}" alt="" draggable="false">`)
      .join("")}</div>`;
  }
  return `<img class="${className}" src="${escapeHtml(src || PLACEHOLDER)}" alt="">`;
}

function rebuildQuickPlMenu(filter = "") {
  const list = document.getElementById("setting-quick-pl-list");
  if (!list) return;
  const q = String(filter || "").trim().toLowerCase();
  const playlists = [...(userLib.playlists || [])].sort((a, b) => {
    if (a.id === FAVORITES_ID) return -1;
    if (b.id === FAVORITES_ID) return 1;
    return String(a.name || "").localeCompare(String(b.name || ""), "de");
  });

  list.innerHTML = "";
  playlists.forEach((pl) => {
    if (q && !String(pl.name || "").toLowerCase().includes(q)) return;
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.dataset.value = pl.id;
    if (settings.quickAddPlaylistId === pl.id) {
      li.setAttribute("aria-selected", "true");
    }
    li.innerHTML = `
      ${playlistThumbHtml(pl, "pl-thumb-mosaic")}
      <span>${escapeHtml(pl.name || "Playlist")}</span>
    `;
    li.addEventListener("click", (e) => {
      e.stopPropagation();
      settings.quickAddPlaylistId = pl.id;
      saveSettings();
      updateQuickPlButtonLabel();
      closeAllCustomSelects();
    });
    list.appendChild(li);
  });
}

function updateQuickPlButtonLabel() {
  const label = document.getElementById("setting-quick-pl-label");
  const host =
    document.getElementById("setting-quick-pl-cover-wrap") ||
    document.getElementById("setting-quick-pl-cover");
  const pl = getPlaylist(settings.quickAddPlaylistId || FAVORITES_ID);
  if (label) label.textContent = pl?.name || "Lieblingssongs";
  if (!host) return;

  const src = playlistCoverSrc(pl);
  const isMosaic = Array.isArray(src) && src.length > 1;

  if (isMosaic) {
    let wrap = document.getElementById("setting-quick-pl-cover-wrap");
    if (!wrap) {
      wrap = document.createElement("span");
      wrap.id = "setting-quick-pl-cover-wrap";
      host.replaceWith(wrap);
    }
    wrap.innerHTML = playlistThumbHtml(pl, "pl-thumb-mosaic custom-select-cover");
  } else {
    // Always replace mosaic wrap with a plain <img>
    let img = document.getElementById("setting-quick-pl-cover");
    if (!img || img.tagName !== "IMG" || img.closest("#setting-quick-pl-cover-wrap")) {
      img = document.createElement("img");
      img.id = "setting-quick-pl-cover";
      img.className = "custom-select-cover";
      img.alt = "";
      const old =
        document.getElementById("setting-quick-pl-cover-wrap") ||
        document.getElementById("setting-quick-pl-cover") ||
        host;
      old.replaceWith(img);
    }
    img.hidden = false;
    img.src = playlistThumbUrl(pl);
    img.onerror = () => {
      img.src = PLACEHOLDER;
    };
  }
}

function closeAllCustomSelects(except) {
  document.querySelectorAll(".custom-select.open").forEach((wrap) => {
    if (except && wrap === except) return;
    wrap.classList.remove("open");
    wrap.querySelector(".custom-select-btn")?.setAttribute("aria-expanded", "false");
    const menu = wrap.querySelector(".custom-select-menu");
    if (!menu || menu.classList.contains("hidden") || menu.classList.contains("is-closing")) return;
    menu.classList.add("is-closing");
    clearTimeout(menu._closeTimer);
    menu._closeTimer = setTimeout(() => {
      menu.classList.add("hidden");
      menu.classList.remove("is-closing");
    }, 180);
  });
}

function bindSettings() {
  $("#btn-settings")?.addEventListener("click", openSettings);
  $("#phone-btn-settings")?.addEventListener("click", () => {
    if (typeof closeProfile === "function" &&
        !$("#profile-view")?.classList.contains("hidden")) {
      closeProfile();
    }
    openSettings();
    if (typeof markPhoneChrome === "function") markPhoneChrome("settings");
  });
  $("#settings-back")?.addEventListener("click", closeSettings);
  $("#profile-back")?.addEventListener("click", closeProfile);
  $("#phone-btn-profile")?.addEventListener("click", () => {
    if (typeof closeSettings === "function" &&
        !$("#settings-view")?.classList.contains("hidden")) {
      closeSettings();
    }
    openProfile();
    if (typeof markPhoneChrome === "function") markPhoneChrome("profile");
  });

  // persist name while typing
  $("#profile-display-name")?.addEventListener("input", () => {
    const name = ($("#profile-display-name")?.value || "").trim();
    saveProfile({ displayName: name });
    updateProfileAvatar(name);
  });

  $("#setting-loop-times")?.addEventListener("change", (e) => {
    settings.loopTimes = clampInt(e.target.value, 1, 99, DEFAULT_SETTINGS.loopTimes);
    e.target.value = String(settings.loopTimes);
    saveSettings();
    if (state.loopMode === "count" && !state.playing) {
      state.loopsRemaining = settings.loopTimes;
      updatePlayerUI();
    }
  });

  $("#setting-loop-times")?.addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/[^\d]/g, "").slice(0, 2);
  });

  $("#setting-lyrics-auto")?.addEventListener("change", (e) => {
    settings.lyricsAutoOpen = !!e.target.checked;
    saveSettings();
  });

  $("#setting-letter-wave")?.addEventListener("change", (e) => {
    settings.letterWave = !!e.target.checked;
    saveSettings();
  });

  $("#setting-rich-as-standard")?.addEventListener("change", (e) => {
    settings.richAsStandard = !!e.target.checked;
    saveSettings();
    // Re-render if lyrics are open so the switch applies immediately
    if (typeof renderFsLyrics === "function" && document.body.classList.contains("fs-lyrics-open")) {
      renderFsLyrics();
      if (typeof updateFsLyricsHighlight === "function") {
        updateFsLyricsHighlight(typeof getPlaybackPosition === "function" ? getPlaybackPosition() : 0);
      }
    }
  });

  $("#setting-queue-no-dupes")?.addEventListener("change", (e) => {
    settings.queueNoDupes = !!e.target.checked;
    saveSettings();
    if (settings.queueNoDupes && state.queue.length) {
      const seen = new Set();
      const next = [];
      let newIndex = state.queueIndex;
      state.queue.forEach((it, i) => {
        const k = queueItemKey(it);
        if (k && seen.has(k)) {
          if (i < state.queueIndex) newIndex--;
          else if (i === state.queueIndex) {
            /* keep current even if duplicate key somehow */
            next.push(it);
          }
          return;
        }
        if (k) seen.add(k);
        next.push(it);
      });
      // Prefer keeping the currently playing row if it was dropped by key collision
      if (state.queueIndex >= 0 && state.queue[state.queueIndex]) {
        const cur = state.queue[state.queueIndex];
        const ck = queueItemKey(cur);
        if (ck && !next.some((x) => queueItemKey(x) === ck && x === cur)) {
          /* already handled */
        }
      }
      state.queue = next;
      state.queueIndex = Math.max(-1, Math.min(newIndex, state.queue.length - 1));
      if (state.shuffle && typeof cloneQueue === "function") {
        unshuffledQueue = cloneQueue(state.queue);
      }
      renderQueue();
      updatePlayerUI?.();
    }
  });
  const pastePanel = $("#setting-queue-paste-panel");
  const pasteWrap = $("#setting-queue-paste-wrap");
  const pasteBtn = $("#setting-queue-paste-btn");
  let pasteCloseTimer = null;
  function closePastePanel() {
    if (!pastePanel || pastePanel.classList.contains("hidden") || pastePanel.classList.contains("is-closing")) return;
    pasteWrap?.classList.remove("open");
    pasteBtn?.setAttribute("aria-expanded", "false");
    pastePanel.classList.add("is-closing");
    clearTimeout(pasteCloseTimer);
    pasteCloseTimer = setTimeout(() => {
      pastePanel.classList.add("hidden");
      pastePanel.classList.remove("is-closing");
    }, 180);
  }
  function openPastePanel() {
    if (!pastePanel) return;
    closeAllCustomSelects(pasteWrap);
    clearTimeout(pasteCloseTimer);
    pasteWrap?.classList.add("open");
    pasteBtn?.setAttribute("aria-expanded", "true");
    pastePanel.classList.remove("is-closing", "hidden");
  }
  pasteBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!pastePanel) return;
    if (pastePanel.classList.contains("hidden") || pastePanel.classList.contains("is-closing")) openPastePanel();
    else closePastePanel();
  });
  pastePanel?.querySelectorAll("li").forEach((li) => {
    li.addEventListener("pointerdown", () => li.classList.add("is-pressed"));
    li.addEventListener("pointerup", () => li.classList.remove("is-pressed"));
    li.addEventListener("pointerleave", () => li.classList.remove("is-pressed"));
    li.addEventListener("click", () => {
      settings.queuePastePos = li.dataset.value === "before" ? "before" : "after";
      saveSettings();
      syncSettingsForm();
      closePastePanel();
    });
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest("#setting-queue-paste-wrap")) return;
    closePastePanel();
  });

  $("#setting-show-tooltips")?.addEventListener("change", (e) => {
    settings.showTooltips = !!e.target.checked;
    saveSettings();
    if (!settings.showTooltips) hideAllTips();
  });

    // After other settings listeners:
  document.querySelectorAll(".settings-toggle").forEach((el) => {
    // Don't leave focus on the switch after a pointer click
    el.addEventListener("click", () => {
      // defer blur so the click still registers
      requestAnimationFrame(() => el.blur());
    });
    // Block Space / Enter from flipping while focused (keyboard users can still Tab + click)
    el.addEventListener("keydown", (e) => {
      if (e.code === "Space" || e.key === " " || e.key === "Spacebar" || e.key === "Enter") {
        e.preventDefault();
      }
    });
  });

  const bindLoopStep = (id, key) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("change", (e) => {
      settings[key] = clampInt(e.target.value, 1, 20, DEFAULT_SETTINGS[key]);
      e.target.value = String(settings[key]);
      saveSettings();
      updateLoopMenuLabels();
    });
    el.addEventListener("input", (e) => {
      e.target.value = e.target.value.replace(/[^\d]/g, "").slice(0, 2);
    });
  };
  bindLoopStep("#setting-loop-step-plus", "loopStepPlus");
  bindLoopStep("#setting-loop-step-minus", "loopStepMinus");

  $("#setting-auto-collapse")?.addEventListener("change", (e) => {
    settings.autoCollapseAlbum = !!e.target.checked;
    saveSettings();
  });

  $("#settings-reset")?.addEventListener("click", () => {
    const keepVolume = masterVolume;
    settings = {
      ...DEFAULT_SETTINGS,
      volume: keepVolume,
    };
    saveSettings();
    syncSettingsForm();
    if (state.loopMode === "count") {
      state.loopsRemaining = settings.loopTimes;
      updatePlayerUI();
    }
  });

  const verEl = $("#settings-version");
  if (verEl) verEl.textContent = `Version ${APP_VERSION}`;

  // ── Transition dropdown (one binding) ──
  $("#setting-transition-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const wrap = $("#setting-transition-wrap");
    const menu = $("#setting-transition-menu");
    const btn = $("#setting-transition-btn");
    const wasOpen = wrap?.classList.contains("open");
    closeAllCustomSelects();
    if (!wasOpen && wrap && menu && btn) {
      wrap.classList.add("open");
      menu.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
    }
  });

  $("#setting-transition-menu")?.querySelectorAll("li").forEach((li) => {
    li.addEventListener("click", (e) => {
      e.stopPropagation();
      const v = Number(li.dataset.value);
      settings.transitionSec = [0, 5, 10].includes(v)
        ? v
        : DEFAULT_SETTINGS.transitionSec;
      saveSettings();
      syncSettingsForm();
      closeAllCustomSelects();
    });
  });

  // ── Quick-add toggle ──
  $("#setting-quick-add")?.addEventListener("change", (e) => {
    settings.quickAddEnabled = !!e.target.checked;
    saveSettings();
    $("#setting-quick-add-target-row")?.classList.toggle(
      "is-disabled",
      !settings.quickAddEnabled
    );
  });

  // ── Goal playlist dropdown (one binding) ──
  $("#setting-quick-pl-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!settings.quickAddEnabled) return;
    const wrap = $("#setting-quick-pl-wrap");
    const menu = $("#setting-quick-pl-menu");
    const btn = $("#setting-quick-pl-btn");
    const search = $("#setting-quick-pl-search");
    const wasOpen = wrap?.classList.contains("open");
    closeAllCustomSelects();
    if (!wasOpen && wrap && menu && btn) {
      if (search) search.value = "";
      rebuildQuickPlMenu("");
      wrap.classList.add("open");
      menu.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
      requestAnimationFrame(() => search?.focus());
    }
  });

  $("#setting-quick-pl-search")?.addEventListener("input", (e) => {
    e.stopPropagation();
    rebuildQuickPlMenu(e.target.value);
  });
  $("#setting-quick-pl-search")?.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  // Close any open custom select on outside click (one document listener)
  document.addEventListener("click", (e) => {
    if (e.target.closest(".custom-select")) return;
    closeAllCustomSelects();
  });
}

function syncSettingsForm() {
  const loopInput = $("#setting-loop-times");
  if (loopInput) loopInput.value = String(settings.loopTimes);

  const stepPlus = $("#setting-loop-step-plus");
  if (stepPlus) stepPlus.value = String(settings.loopStepPlus);
  const stepMinus = $("#setting-loop-step-minus");
  if (stepMinus) stepMinus.value = String(settings.loopStepMinus);

  const label = $("#setting-transition-label");
  if (label) label.textContent = `${settings.transitionSec} s`;

  const autoCol = $("#setting-auto-collapse");
  if (autoCol) autoCol.checked = !!settings.autoCollapseAlbum;

  const qa = $("#setting-quick-add");
  if (qa) qa.checked = !!settings.quickAddEnabled;
  $("#setting-quick-add-target-row")?.classList.toggle(
    "is-disabled",
    !settings.quickAddEnabled
  );

  const noDupes = $("#setting-queue-no-dupes");
  if (noDupes) noDupes.checked = !!settings.queueNoDupes;
    $("#setting-queue-paste-arrow")?.setAttribute(
    "d",
    settings.queuePastePos === "before"
      ? "M11 18.75h2v-5.67l1.8 1.8 1.4-1.42L12 9.25l-4.2 4.21 1.4 1.42 1.8-1.8z"
      : "M11 9.25h2v5.67l1.8-1.8 1.4 1.42-4.2 4.21-4.2-4.21 1.4-1.42 1.8 1.8z"
  );
  const pasteLab = $("#setting-queue-paste-label");
  if (pasteLab) {
    pasteLab.textContent =
      settings.queuePastePos === "before" ? "Davor" : "Danach";
  }
  $("#setting-queue-paste-panel")
    ?.querySelectorAll("li")
    .forEach((li) => {
      li.setAttribute(
        "aria-selected",
        li.dataset.value === settings.queuePastePos ? "true" : "false"
      );
    });

  const la = $("#setting-lyrics-auto");
  if (la) la.checked = settings.lyricsAutoOpen !== false;

  const lw = $("#setting-letter-wave");
  if (lw) lw.checked = settings.letterWave !== false;

  const ras = $("#setting-rich-as-standard");
  if (ras) ras.checked = !!settings.richAsStandard;

  const tips = $("#setting-show-tooltips");
  if (tips) tips.checked = settings.showTooltips !== false;

  $("#setting-transition-menu")?.querySelectorAll("li").forEach((li) => {
    li.setAttribute(
      "aria-selected",
      li.dataset.value === String(settings.transitionSec) ? "true" : "false"
    );
  });

  updateQuickPlButtonLabel();
}

function formatDurationForJson(sec) {
  // keep a bit of precision, strip ugly float noise
  return Math.round(sec * 1000) / 1000;
}

function applyIpadStandaloneClass() {
  const isIPad =
    /iPad/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true; // older iOS

  document.documentElement.classList.toggle("ipad-standalone", isIPad && isStandalone);
  document.documentElement.classList.toggle("ios-standalone", isIOS() && isStandalone);
}

// call it
applyIpadStandaloneClass();

async function runDurationScan() {
  let gamesToScan = [];
  if (state.currentGame) {
    gamesToScan = [state.currentGame];
  } else if (
    $("#tab-other")?.classList.contains("active") &&
    otherViewTab === "songs"
  ) {
    gamesToScan = librarySongs();
  }

  if (!gamesToScan.length) {
    console.warn(
      "%c[Noma DEV] Open an album, or open Andere → Songs.",
      "color:#ff8a8a;font-weight:bold"
    );
    alert("DEV: Öffne ein Album, oder Andere → Songs.");
    return;
  }

  const allMerged = [];

  for (const game of gamesToScan) {
  const tracks = game.tracks || [];
  if (!tracks.length) {
    console.warn("[Noma DEV] No tracks in", game.id);
    continue;
  }

  const mergedTracks = [];

  for (const track of tracks) {
    const url = getTrackUrl(track);
    const out = { ...track };

    // Duration
    try {
      const sec = await getTrackDuration(url, {
        ...track,
        duration: undefined,
      });
      if (sec != null && Number.isFinite(sec)) {
        out.duration = formatDurationForJson(sec);
      }
    } catch (_) {}

    // xLoops: ignore LoopFromStoE tracks (full-file loop, not X-count)
    if (track.LoopFromStoE) {
      // leave xLoops unset — trackSupportsXLoops uses LoopFromStoE
    } else {
      const path = String(track.file || track.url || track.src || "").toLowerCase();
      if (/\.(bfstm|bcstm)(\?|$)/.test(path)) {
        try {
          const decoded = await decodeBfstm(url);
          // Only flag xLoops — never invent loopStart (keep existing if already in JSON)
          out.xLoops = !!(decoded.loopFlag && decoded.loopStartSample > 0);
        } catch (_) {
          out.xLoops = false;
        }
      } else if (
        Number.isFinite(Number(track.loopStart)) &&
        Number(track.loopStart) > 0
      ) {
        out.xLoops = true;
      } else {
        out.xLoops = false;
      }
    }

    mergedTracks.push(out);
  }

  allMerged.push({ id: game.id, tracks: mergedTracks });
  }

  if (gamesToScan.length === 1 && state.currentGame) {
    const mergedTracks = allMerged[0].tracks;
    const json = JSON.stringify(mergedTracks, null, 2);
    const indented = json
      .split("\n")
      .map((line, i) => (i === 0 ? line : "    " + line))
      .join("\n");
    console.log(`    "tracks": ${indented}`);
  } else {
    const entries = gamesToScan.map((g, i) => {
      const tracks = allMerged[i]?.tracks || [];
      return {
        id: g.id,
        kind: g.kind || "song",
        title: g.title,
        album: g.album || g.short || g.title,
        short: g.short || g.album || g.title,
        fullscreenName: g.fullscreenName || g.short || g.title,
        cover: g.cover,
        tracks,
      };
    });
    console.log(
      '%c[Noma DEV] Paste into "songs":',
      "color:#7c9cff;font-weight:bold"
    );
    console.log(JSON.stringify(entries, null, 2));
  }
}

function mountDurationDevTool() {
  if (!DEV_DURATION_TOOL) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "dev-duration-scan";
  btn.textContent = "DEV: Scan open game";
  btn.title = "Scan durations for the currently open album only";
  Object.assign(btn.style, {
    position: "fixed",
    right: "12px",
    bottom: "110px",
    zIndex: "9999",
    padding: "10px 12px",
    borderRadius: "10px",
    border: "1px solid rgba(124,156,255,0.5)",
    background: "rgba(20,20,24,0.95)",
    color: "#7c9cff",
    font: "600 12px system-ui,sans-serif",
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
  });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Scanning…";
    try {
      await runDurationScan();
      btn.textContent = "Done — see console";
    } catch (e) {
      console.error(e);
      btn.textContent = "Error — see console";
    }
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = "DEV: Scan open game";
    }, 2000);
  });
  document.body.appendChild(btn);
}

function formatSleepCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function remainingTrackSec() {
  if (transitioning && audioCtx) {
    const sec = getTransitionSec();
    return Math.max(0, sec - (audioCtx.currentTime - transitionStartedAt));
  }
  const dur =
    state.duration ||
    decodedBuffer?.duration ||
    (mediaEl && mediaEl.duration) ||
    0;
  const pos = getPlaybackPosition();
  return Math.max(0, dur - pos);
}

let sleepPanelCloseTimer = null;

function closeSleepPanel() {
  const panel = $("#sleep-panel");
  $("#btn-sleep")?.setAttribute("aria-expanded", "false");
  if (!panel || panel.classList.contains("hidden") || panel.classList.contains("is-closing")) return;
  panel.classList.add("is-closing");
  clearTimeout(sleepPanelCloseTimer);
  sleepPanelCloseTimer = setTimeout(() => {
    panel.classList.add("hidden");
    panel.classList.remove("is-closing");
  }, 200);
}

function positionSleepPanel() {
  const panel = $("#sleep-panel");
  const btn = $("#btn-sleep");
  if (!panel || !btn || panel.classList.contains("hidden")) return;

  // ensure panel is not trapped inside .app stacking context
  if (panel.parentElement !== document.body) {
    document.body.appendChild(panel);
  }

  const r = btn.getBoundingClientRect();
  const pad = 8;
  const pw = panel.offsetWidth || 260;
  const ph = panel.offsetHeight || 200;

  let left = r.right - pw;
  let top = r.bottom + pad;
  left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
  if (top + ph > window.innerHeight - 8) {
    top = Math.max(8, r.top - ph - pad);
  }
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}
/** One full play of a queue item (from start), incl. X-loops + transition if it has them. */
function estimateQueueItemFullMs(item, loopsAfterFirst) {
  if (!item?.track) return 0;
  const track = item.track;
  const dur = Number(track.duration) || 0;
  if (!(dur > 0)) return 0;

  if (state.loopMode === "one") return Infinity;

  const isStream = isWebAudioFile(getTrackUrl(track));
  // No X-loop → plays once, no transition
  if (isStream || !trackSupportsXLoops(track)) return dur * 1000;

  const fadeSec = Math.max(0, getTransitionSec());

  // off: one playthrough + transition
  if (state.loopMode !== "count") return (dur + fadeSec) * 1000;

  const loopStart = track.LoopFromStoE ? 0 : Math.max(0, Number(track.loopStart) || 0);
  const loopLen = Math.max(0.001, dur - loopStart);
  const loops = Math.max(0, Number(loopsAfterFirst) || 0);

  return (dur + loops * loopLen + fadeSec) * 1000;
}

function estimateMsUntilSongEnd() {
  if (state.loopMode === "one") return Infinity;

  if (transitioning && audioCtx) {
    const sec = getTransitionSec();
    return Math.max(0, sec - (audioCtx.currentTime - transitionStartedAt)) * 1000;
  }

  const dur =
    state.duration ||
    decodedBuffer?.duration ||
    (mediaEl && mediaEl.duration) ||
    0;
  let rem = Math.max(0, dur - getPlaybackPosition());

  const loopStart = getLoopStartSec();
  // Only buffer playback with a loop point gets X-loops + transition
  const hasLoop = !useMediaEl && !!decodedBuffer && (forceFullLoop || loopStart > 0);

  if (hasLoop) {
    if (state.loopMode === "count" && state.loopsRemaining > 0) {
      const loopLen = Math.max(0.001, forceFullLoop ? dur : dur - loopStart);
      rem += state.loopsRemaining * loopLen;
    }
    rem += Math.max(0, getTransitionSec());
  }

  return rem * 1000;
}

/** Cache for end-of-queue estimate (invalidated on queue / loop changes). */
let sleepQueueEstCache = { sig: "", ms: 0 };

function sleepQueueEstimateSig() {
  const parts = [
    state.queueIndex,
    state.queue.length,
    state.loopMode,
    state.loopsRemaining,
    settings.loopTimes,
    state.playingPlaylistId || "",
    settings.transitionSec,
  ];
  for (let i = Math.max(0, state.queueIndex); i < state.queue.length; i++) {
    const it = state.queue[i];
    const t = it?.track;
    parts.push(
      it?.gameId || "",
      t?.id || "",
      t?.duration || 0,
      t?.xLoops,
      t?.loopStart || 0,
      t?.LoopFromStoE ? 1 : 0
    );
    if (state.playingPlaylistId && typeof getPlaylistTrackLoops === "function") {
      const pl = getPlaylist(state.playingPlaylistId);
      parts.push(getPlaylistTrackLoops(pl, it?.gameId, t?.id) ?? "");
    }
  }
  return parts.join("|");
}

function invalidateSleepQueueEstimate() {
  sleepQueueEstCache.sig = "";
}

function estimateMsUntilQueueEnd() {
  if (state.queueIndex < 0 || !state.queue.length) return 0;
  if (state.loopMode === "one") return Infinity;

  const sig = sleepQueueEstimateSig();
  // Current song remaining is live — only cache the *rest* of the queue
  let restMs = 0;
  if (sleepQueueEstCache.sig === sig) {
    restMs = sleepQueueEstCache.ms;
  } else {
    restMs = 0;
    for (let i = state.queueIndex + 1; i < state.queue.length; i++) {
      const item = state.queue[i];
      const loops =
        state.loopMode === "count" && typeof resolveLoopsForQueueItem === "function"
          ? resolveLoopsForQueueItem(item)
          : 0;
      const one = estimateQueueItemFullMs(item, loops);
      if (!Number.isFinite(one)) return Infinity;
      restMs += one;
    }
    sleepQueueEstCache = { sig, ms: restMs };
  }

  const cur = estimateMsUntilSongEnd();
  if (!Number.isFinite(cur)) return Infinity;
  return cur + restMs;
}

function formatSleepEndLabel(ms) {
  if (!Number.isFinite(ms)) return "(∞)";
  if (!(ms > 0)) return "";
  return `(${formatTime(ms / 1000)})`;
}

function updateSleepEndLabel() {
  const endEl = $("#sleep-end-label");
  const qEl = $("#sleep-queue-label");
  if (state.queueIndex < 0) {
    if (endEl) endEl.textContent = "";
    if (qEl) qEl.textContent = "";
    return;
  }
  if (endEl) endEl.textContent = formatSleepEndLabel(estimateMsUntilSongEnd());
  if (qEl) qEl.textContent = formatSleepEndLabel(estimateMsUntilQueueEnd());
}

function updateSleepUI() {
  const panel = $("#sleep-panel");
  const active = $("#sleep-active");
  const btn = $("#btn-sleep");
  const cd = $("#sleep-countdown");
  const on = !!sleepMode;

  btn?.classList.toggle("active", on);
  btn?.classList.toggle("hidden", on);
  active?.classList.toggle("hidden", !on);

  if (!on) {
    if (panel && !panel.classList.contains("hidden")) {
      updateSleepEndLabel();
      positionSleepPanel();
    }
    return;
  }

  if (sleepMode === "end") {
    if (cd) {
      const ms = estimateMsUntilSongEnd();
      cd.textContent = Number.isFinite(ms) ? formatTime(ms / 1000) : "∞";
    }
  } else if (sleepMode === "queue") {
    if (cd) {
      const ms = estimateMsUntilQueueEnd();
      cd.textContent = Number.isFinite(ms) ? formatTime(ms / 1000) : "∞";
    }
  } else if (cd) {
    cd.textContent = formatSleepCountdown(sleepEndsAt - Date.now());
  }
}

function clearSleepTick() {
  if (sleepTickId) {
    clearInterval(sleepTickId);
    sleepTickId = null;
  }
}

function cancelSleepTimer() {
  clearSleepTick();
  sleepMode = null;
  sleepEndsAt = 0;
  updateSleepUI();
}

function fireSleepTimer() {
  cancelSleepTimer();
  try {
    if (typeof endListenSession === "function") endListenSession();
    if (state.playing) {
      stopSource();
      state.playing = false;
      document.body.classList.remove("is-playing");
    }
    resetPlayerToIdle();
  } catch (_) {}

  // iOS often freezes 2s debounce while locked — push stats now if we can
  try {
    if (typeof flushCloudSyncNow === "function") void flushCloudSyncNow();
    else if (typeof scheduleCloudSync === "function") scheduleCloudSync();
  } catch (_) {}

  // Avoid hard close on mobile/PWA — cold start can re-pull cloud and look like profile stats were wiped
  try {
    if (!("ontouchstart" in window) && !navigator.maxTouchPoints) {
      window.close();
    }
  } catch (_) {}
}

function startSleepTick() {
  clearSleepTick();
  sleepTickId = setInterval(() => {
    if (!sleepMode) {
      clearSleepTick();
      return;
    }
    if (sleepMode === "duration") {
      const left = sleepEndsAt - Date.now();
      if (left <= 0) {
        fireSleepTimer();
        return;
      }
    } else if (sleepMode === "end" || sleepMode === "queue") {
      if (!state.playing && state.queueIndex < 0) {
        fireSleepTimer();
        return;
      }
    }
    updateSleepUI();
  }, 250);
  updateSleepUI();
}

function startSleepDuration(minutes) {
  const ms = Math.max(0.1, Number(minutes)) * 60 * 1000;
  sleepMode = "duration";
  sleepEndsAt = Date.now() + ms;
  closeSleepPanel();
  startSleepTick();
}

function startSleepEndOfSong() {
  if (state.queueIndex < 0) {
    showToast("Kein Song läuft.");
    return;
  }
  sleepMode = "end";
  sleepEndsAt = 0;
  closeSleepPanel();
  startSleepTick();
}

function startSleepEndOfQueue() {
  if (state.queueIndex < 0 || !state.queue.length) {
    showToast("Keine Warteschlange vorhanden.");
    return;
  }
  sleepMode = "queue";
  sleepEndsAt = 0;
  invalidateSleepQueueEstimate();
  closeSleepPanel();
  startSleepTick();
}

function addSleepMinutes(mins) {
  if (sleepMode === "end") {
    const remMs = estimateMsUntilSongEnd();
    sleepMode = "duration";
    sleepEndsAt = Date.now() + (Number.isFinite(remMs) ? remMs : 0) + mins * 60 * 1000;
  } else if (sleepMode === "queue") {
    const remMs = estimateMsUntilQueueEnd();
    sleepMode = "duration";
    sleepEndsAt = Date.now() + (Number.isFinite(remMs) ? remMs : 0) + mins * 60 * 1000;
  } else if (sleepMode === "duration") {
    sleepEndsAt += mins * 60 * 1000;
  } else {
    return;
  }
  updateSleepUI();
}

function bindSleepTimer() {
  const btn = $("#btn-sleep");
  const panel = $("#sleep-panel");

  // hoist panel under body once
  if (panel && panel.parentElement !== document.body) {
    document.body.appendChild(panel);
  }

  btn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (sleepMode) return;
    const opening =
      panel?.classList.contains("hidden") || panel?.classList.contains("is-closing");
    if (opening) {
      closeAllPopovers("sleep");
      clearTimeout(sleepPanelCloseTimer);
      panel.classList.remove("is-closing");
      updateSleepEndLabel();
      panel.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
      requestAnimationFrame(() => {
        positionSleepPanel();
        updateSleepEndLabel();
      });
      // live-sync remaining while menu is open
      if (!sleepTickId) {
        sleepTickId = setInterval(() => {
          if (!panel.classList.contains("hidden") && !sleepMode) {
            updateSleepEndLabel();
          }
        }, 250);
      }
    } else {
      closeSleepPanel();
    }
  });

  panel?.addEventListener("click", (e) => e.stopPropagation());
  panel?.addEventListener("pointerdown", (e) => e.stopPropagation());

  panel?.querySelectorAll("[data-sleep-min]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      startSleepDuration(Number(b.dataset.sleepMin));
    });
  });

  panel?.querySelector('[data-sleep="end"]')?.addEventListener("click", (e) => {
    e.stopPropagation();
    startSleepEndOfSong();
  });

  panel?.querySelector('[data-sleep="queue"]')?.addEventListener("click", (e) => {
    e.stopPropagation();
    startSleepEndOfQueue();
  });

  const customInput = $("#sleep-custom-input");
  const customGo = $("#sleep-custom-go");

  function submitCustom() {
    const raw = customInput?.value ?? "";
    const n = Number(String(raw).replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) {
      customInput?.focus();
      return;
    }
    startSleepDuration(n);
    if (customInput) customInput.value = "";
  }

  customGo?.addEventListener("click", (e) => {
    e.stopPropagation();
    submitCustom();
  });
  customInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      submitCustom();
    }
  });
  customInput?.addEventListener("click", (e) => e.stopPropagation());

  $("#sleep-add5")?.addEventListener("click", (e) => {
    e.stopPropagation();
    addSleepMinutes(5);
  });
  $("#sleep-cancel")?.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelSleepTimer();
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest(".sleep-wrap") || e.target.closest("#sleep-panel")) return;
    if (typeof closeLoopMenu === "function") closeLoopMenu();
    closeSleepPanel();
  });

  window.addEventListener("resize", () => positionSleepPanel(), { passive: true });
}

init();