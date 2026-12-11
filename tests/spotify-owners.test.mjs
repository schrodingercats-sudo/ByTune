/**
 * Connect Spotify is kept per ByTune owner (electron/spotify.ts, the real module; only Electron and
 * YouTube search are stand-ins): signing out and back in finds it, another account never sees it,
 * a guest who creates an account brings theirs, Disconnect drops only the current owner's, and a
 * data reset drops everyone's. Its playlists are kept with it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const plain = (v) => JSON.parse(JSON.stringify(v));

function load(dir, timeout = 300_000) {
  const modules = new Map();
  const windows = [];
  const cookies = new EventEmitter();
  const ses = { cookies, clearStorageData: async () => {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
  class Window extends EventEmitter {
    constructor() { super(); windows.push(this); this.webContents = new EventEmitter(); this.webContents.session = ses; this.webContents.setWindowOpenHandler = (fn) => { this.open = fn; }; }
    static getAllWindows() { return windows.filter((w) => !w.isDestroyed()); }
    isDestroyed() { return !!this.destroyed; }
    focus() {}
    loadURL() { return Promise.resolve(); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit("closed"); }
  }
  const electron = {
    app: { getPath: () => dir },
    safeStorage: { isEncryptionAvailable: () => false },
    session: { fromPartition: () => ses },
    BrowserWindow: Window,
  };
  function get(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    const { code } = transformSync(fs.readFileSync(file, "utf8"), { loader: "ts", format: "cjs" });
    vm.runInNewContext(code, {
      module, exports: module.exports, console, Buffer, URL, setTimeout: (fn, ms, ...args) => setTimeout(fn, ms === 300_000 ? timeout : ms, ...args), clearTimeout,
      process: { env: {}, on() {} },
      require(name) {
        if (name === "electron") return electron;
        if (name === "./music-service") return { searchPage: async () => ({ rows: [], continuation: null }) };
        if (name.startsWith(".")) return get(path.resolve(path.dirname(file), `${name}.ts`));
        return require(name);
      },
    }, { filename: file });
    return module.exports;
  }
  const transition = get(path.join(root, "electron", "data-transition.ts"));
  transition.initializeOwner();
  return { spotify: get(path.join(root, "electron", "spotify.ts")), transition, disk: get(path.join(root, "electron", "persist.ts")), windows, cookies };
}

const connected = (name) => ({ cookie: `plain:${"c".repeat(40)}`, name, playlists: [{ id: "liked", name: "Liked Songs" }] });

test("Spotify is kept per ByTune owner, through sign-out and back in", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bytune-spowners-"));
  const { spotify, transition, disk } = load(dir);
  try {
    assert.equal(transition.currentOwner(), "guest");
    await disk.writeData("spotify", { owners: { guest: connected("Guest listener") } });
    assert.deepEqual(plain(spotify.spotifyStatus()), { connected: true, name: "Guest listener" });

    // The guest creates account A: main moves their Spotify along with their library.
    await transition.changeOwner("A", true);
    assert.equal(spotify.spotifyStatus().connected, false, "not A's until it's moved");
    await spotify.moveGuestSpotify("A");
    assert.deepEqual(plain(spotify.spotifyStatus()), { connected: true, name: "Guest listener" });
    assert.equal(plain(disk.readData("spotify")).owners.guest, undefined, "the guest no longer has it");
    assert.deepEqual(plain(disk.readData("spotify")).owners.A.playlists, [{ id: "liked", name: "Liked Songs" }], "its playlists came too");

    // Signing out, another account, and A back again.
    await transition.changeOwner("guest", false);
    assert.equal(spotify.spotifyStatus().connected, false);
    await transition.changeOwner("B", false);
    assert.equal(spotify.spotifyStatus().connected, false, "another account never sees A's");
    await transition.changeOwner("A", false);
    assert.equal(spotify.spotifyStatus().name, "Guest listener", "A signs back in: there it is");

    // Moving never overwrites an account's own Spotify.
    await disk.writeData("spotify", { owners: { guest: connected("Someone else"), A: connected("A's own") } });
    await spotify.moveGuestSpotify("A");
    assert.equal(spotify.spotifyStatus().name, "A's own");

    // Disconnect drops only the current owner's; a data reset drops everyone's.
    await spotify.disconnectSpotify();
    assert.equal(spotify.spotifyStatus().connected, false);
    assert.equal(plain(disk.readData("spotify")).owners.guest.name, "Someone else");
    await spotify.forgetSpotify();
    assert.deepEqual(plain(disk.readData("spotify")), {});
  } finally {
    await disk.drainWrites();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Spotify sign-in rejects embedded Google navigation and popups, then permits retry", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bytune-spconnect-"));
  const { spotify, windows, cookies, disk } = load(dir);
  try {
    for (const method of ["will-navigate", "will-redirect", "popup"]) {
      const pending = spotify.connectSpotify(null);
      assert.equal(spotify.connectSpotify(null), pending, "concurrent requests share the attempt");
      await Promise.resolve();
      const win = windows.at(-1);
      const url = "https://accounts.google.com/o/oauth2/v2/auth";
      let prevented = false;
      if (method === "popup") assert.equal(win.open({ url }).action, "deny");
      else {
        win.webContents.emit(method, { url, isMainFrame: true, preventDefault() { prevented = true; } });
        assert.equal(prevented, true);
      }
      await assert.rejects(pending, /Google sign-in isn't supported/);
      assert.equal(win.isDestroyed(), true);
      assert.equal(cookies.listenerCount("changed"), 0);
    }
    const pending = spotify.connectSpotify(null);
    await Promise.resolve();
    const win = windows.at(-1);
    assert.equal(win.open({ url: "https://accounts.spotify.com/login" }).action, "allow");
    assert.equal(win.open({ url: "https://accounts.google.com.evil.example/" }).action, "deny");
    spotify.cancelSpotifyConnect();
    await assert.rejects(pending, /cancelled/);
    assert.equal(win.isDestroyed(), true);
    assert.equal(cookies.listenerCount("changed"), 0);
  } finally {
    await disk.drainWrites();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Spotify timeout, late load failure, close and pre-window cancellation release the attempt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bytune-sptimeout-"));
  const { spotify, windows, cookies, disk } = load(dir, 20);
  try {
    const early = spotify.connectSpotify(null);
    spotify.cancelSpotifyConnect();
    await assert.rejects(early, /cancelled/);
    assert.equal(windows.length, 0);
    const timeout = spotify.connectSpotify(null);
    await assert.rejects(timeout, /timed out/);
    assert.equal(windows.at(-1).isDestroyed(), true);
    assert.equal(cookies.listenerCount("changed"), 0);
    const network = spotify.connectSpotify(null);
    await Promise.resolve();
    const win = windows.at(-1);
    win.webContents.emit("did-finish-load");
    win.webContents.emit("did-fail-load", {}, -3, "", "", true);
    win.webContents.emit("did-fail-load", {}, -105, "", "", true);
    await assert.rejects(network, /couldn't load/);
    const closed = spotify.connectSpotify(null);
    await Promise.resolve();
    windows.at(-1).destroy();
    await assert.rejects(closed, /cancelled/);
    assert.equal(cookies.listenerCount("changed"), 0);
  } finally {
    await disk.drainWrites();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a pending Spotify sign-in cannot adopt a cookie for a different ByTune owner", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bytune-spownerchange-"));
  const { spotify, transition, cookies, disk } = load(dir);
  try {
    const pending = spotify.connectSpotify(null);
    await Promise.resolve();
    await transition.changeOwner("B", false);
    cookies.emit("changed", {}, { name: "sp_dc", domain: ".spotify.com", value: "c".repeat(40) }, "explicit", false);
    await assert.rejects(pending, /cancelled/);
    assert.equal(spotify.spotifyStatus().connected, false);
    assert.equal(cookies.listenerCount("changed"), 0);
  } finally {
    await disk.drainWrites();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
