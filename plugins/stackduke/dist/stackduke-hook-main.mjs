#!/usr/bin/env node
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
var LIST_MAX = 5e3;
var NONBLOCK = constants.O_NONBLOCK ?? 0;
var NOFOLLOW = constants.O_NOFOLLOW ?? 0;
function openRegular(path, flags, links = false) {
  if (!links && NOFOLLOW === 0 && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("not_a_file");
  const fd = openSync(path, flags | NONBLOCK | (links ? 0 : NOFOLLOW), 384);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("not_a_file");
    return { fd, stat };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}
function readRegular(path, max, opts = {}) {
  const { fd, stat } = openRegular(path, constants.O_RDONLY, opts.links);
  try {
    opts.check?.(stat);
    if (stat.size > max) throw new Error("too_large");
    const buf = Buffer.allocUnsafe(stat.size + 1);
    let used = 0;
    for (let n = -1; n !== 0 && used < buf.length; used += n) n = readSync(fd, buf, used, buf.length - used, null);
    if (used > stat.size) throw new Error("still_growing");
    return buf.toString("utf8", 0, used);
  } finally {
    closeSync(fd);
  }
}
var KERNEL = /^\/(?:proc|sys|dev)(?:\/|$)/;
function makeDir(path) {
  for (let tries = 3; ; tries--) {
    try {
      return makeOnce(resolve(path));
    } catch (err) {
      if (err.code !== "ENOENT" || tries === 1) throw err;
    }
  }
}
function makeOnce(path) {
  const missing = [];
  let at2 = path;
  let stat = statSync(at2, { throwIfNoEntry: false });
  while (!stat && dirname(at2) !== at2) {
    missing.push(at2);
    at2 = dirname(at2);
    stat = statSync(at2, { throwIfNoEntry: false });
  }
  if (!stat?.isDirectory()) throw new Error("not_a_folder");
  if (KERNEL.test(realpathSync(at2))) throw new Error("kernel_folder");
  for (const dir of missing.reverse()) {
    try {
      mkdirSync(dir, { mode: 448 });
    } catch (err) {
      if (err.code !== "EEXIST" || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw err;
    }
  }
}
function list(path, max = LIST_MAX) {
  const names = [];
  try {
    const dir = opendirSync(path);
    try {
      for (let e = dir.readSync(); e && names.length < max; e = dir.readSync()) names.push(e.name);
    } finally {
      dir.closeSync();
    }
  } catch {
  }
  return names;
}
var GATEWAY = { url: "https://gateway.stackduke.com", allowLoopback: false, codexFiles: "codex" };
var HOOK_NAME = "stackduke-hook";
var HOOK_VERSION = "0.1.1";
var CODEX_NAME = "stackduke-codex";
var ConfigError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "ConfigError";
  }
  code;
};
var SETTINGS_MAX_BYTES = 256 * 1024;
var PROPOSE_TIMEOUT_MIN_MS = 500;
var TOKEN_MAX_BYTES = 16 * 1024;
var HOLD_WAIT_DEFAULT = 540;
var HOLD_WAIT_MAX = 570;
function home(env) {
  return env.HOME || homedir();
}
function expandHome(path, env = process.env) {
  return path === "~" || path.startsWith("~/") ? join(home(env), path.slice(1)) : path;
}
function configPath(env = process.env) {
  if (env.STACKDUKE_HOOK_CONFIG) return expandHome(env.STACKDUKE_HOOK_CONFIG, env);
  return join(env.XDG_CONFIG_HOME || join(home(env), ".config"), "stackduke", "hook.json");
}
function gatewayDir(stateDir) {
  return join(stateDir, new URL(GATEWAY.url).host);
}
function defaultStateDir(env = process.env) {
  if (env.STACKDUKE_HOOK_STATE_DIR) return gatewayDir(expandHome(env.STACKDUKE_HOOK_STATE_DIR, env));
  return gatewayDir(join(env.XDG_CACHE_HOME || join(home(env), ".cache"), "stackduke-hook"));
}
function checkTls(env, fix = "Remove it from your environment and from this project's Claude Code settings.") {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new ConfigError("tls_checks_off", `NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks, so your key could be read on the way. ${fix}`);
  }
}
function checkApiUrl(raw) {
  if (typeof raw !== "string") throw new ConfigError("bad_api_url", "apiUrl must be a URL.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("bad_api_url", "apiUrl must be a URL.");
  }
  const loopback = GATEWAY.allowLoopback && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new ConfigError("bad_api_url", "apiUrl must use https.");
  }
  if (!loopback && url.host !== new URL(GATEWAY.url).host) {
    throw new ConfigError("wrong_gateway", `apiUrl must be ${GATEWAY.url}.`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError("bad_api_url", "apiUrl must not carry credentials, a query or a fragment.");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}
function mode(raw, fallback) {
  if (raw === void 0) return fallback;
  if (raw === "watch" || raw === "enforce") return raw;
  throw new ConfigError("bad_mode", 'mode must be "watch" or "enforce".');
}
function identity(raw, fallback) {
  if (raw === void 0) return fallback;
  return raw === "git-email" || raw === "os-user" ? raw : "off";
}
function computerName(raw, who) {
  if (raw === void 0) return who === "off" ? false : void 0;
  const text = typeof raw === "string" ? raw.trim() : raw === true ? "on" : "";
  if (/^(?:on|true)$/i.test(text)) return void 0;
  return text === "" || /^(?:off|false)$/i.test(text) ? false : text;
}
function holdsKey(name, token) {
  const text = name.replace(/[\s\p{C}]+/gu, "").toLowerCase();
  const key = (token ?? "").replace(/^[a-z]+_/i, "").toLowerCase();
  return /sd_[0-9a-f]{16}/.test(text) || key.length >= 8 && text.includes(key);
}
function option(env, key) {
  const v = env[`CLAUDE_PLUGIN_OPTION_${key}`]?.trim();
  return v ? v : void 0;
}
function pluginMode(env = process.env) {
  const m = option(env, "MODE");
  return m === void 0 || m === "watch" ? "watch" : "enforce";
}
function announcesTools(env = process.env) {
  return option(env, "ANNOUNCE_TOOLS")?.toLowerCase() !== "false";
}
function realHome() {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
}
function pluginStateDir(env = process.env) {
  return gatewayDir(env.CLAUDE_PLUGIN_DATA ? join(env.CLAUDE_PLUGIN_DATA, "state") : join(realHome(), ".cache", "stackduke-hook"));
}
function loadPluginConfig(env = process.env, modeOverride) {
  checkTls(env);
  const m = modeOverride ?? pluginMode(env);
  const token = option(env, "AGENT_KEY");
  const who = identity(option(env, "IDENTITY"), "git-email");
  if (!token) throw new ConfigError("no_token", "The plugin has no key yet. Run /plugin configure and paste the agent key.");
  return { apiUrl: GATEWAY.url, token, mode: m, server: "claude-code", holdWaitSeconds: HOLD_WAIT_DEFAULT, proposeTimeoutMs: m === "watch" ? 2e3 : 5e3, ...m === "watch" ? { shortByDefault: true } : {}, hookTimeoutSeconds: m === "watch" ? 15 : 600, redaction: {}, stateDir: pluginStateDir(env), identity: who, computerName: computerName(option(env, "COMPUTER_NAME"), who) };
}
function loadConfig(env = process.env, modeOverride) {
  checkTls(env);
  const path = configPath(env);
  let text;
  try {
    text = readRegular(path, SETTINGS_MAX_BYTES, { links: true, check: (st) => {
      if ((st.mode & 63) !== 0) throw new ConfigError("config_mode", "The settings file must be readable and writable by its owner only (chmod 600).");
    } });
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError("no_config", "The settings file could not be read.");
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError("bad_config", "The settings file is not JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError("bad_config", "The settings file must hold an object.");
  return fromSettings(raw, path, env, modeOverride, {});
}
function fromSettings(raw, path, env, modeOverride, defaults) {
  raw = { apiUrl: defaults.apiUrl, tokenFile: defaults.tokenFile, ...raw, ...defaults.server ? { server: defaults.server } : {} };
  const m = modeOverride ?? mode(raw.mode, "watch");
  if (typeof raw.tokenFile !== "string" || raw.tokenFile.length === 0) throw new ConfigError("no_token_file", "tokenFile is required.");
  const server = raw.server === void 0 ? "claude-code" : raw.server;
  if (typeof server !== "string" || !/^[^\u0000-\u001f\u007f]{1,200}$/.test(server)) {
    throw new ConfigError("bad_server", "server must be 1 to 200 printable characters.");
  }
  const hold = raw.holdWaitSeconds === void 0 ? HOLD_WAIT_DEFAULT : Number(raw.holdWaitSeconds);
  if (!Number.isFinite(hold) || hold <= 0) throw new ConfigError("bad_hold_wait", "holdWaitSeconds must be a positive number.");
  const propose = raw.proposeTimeoutMs === void 0 ? m === "watch" ? 2e3 : 5e3 : Number(raw.proposeTimeoutMs);
  if (!Number.isFinite(propose) || propose <= 0 || propose > 3e4) throw new ConfigError("bad_timeout", "proposeTimeoutMs must be 1 to 30000.");
  const hookTimeout = raw.hookTimeoutSeconds === void 0 ? m === "watch" ? 15 : 600 : Number(raw.hookTimeoutSeconds);
  if (!Number.isFinite(hookTimeout) || hookTimeout <= 0 || hookTimeout > 600) {
    throw new ConfigError("bad_hook_timeout", "hookTimeoutSeconds must be 1 to 600, the same as the hook's timeout in Claude Code.");
  }
  const red = raw.redaction ?? {};
  const who = identity(raw.identity, "off");
  const strings = (v) => Array.isArray(v) ? v.filter((s) => typeof s === "string") : [];
  return { apiUrl: checkApiUrl(raw.apiUrl), tokenFile: expandHome(raw.tokenFile, env), mode: m, server, holdWaitSeconds: Math.min(hold, HOLD_WAIT_MAX), proposeTimeoutMs: Math.max(PROPOSE_TIMEOUT_MIN_MS, propose), ...m === "watch" && raw.proposeTimeoutMs === void 0 ? { shortByDefault: true } : {}, hookTimeoutSeconds: hookTimeout, redaction: { extraPaths: strings(red.extraPaths), extraPatterns: strings(red.extraPatterns) }, stateDir: typeof raw.stateDir === "string" && raw.stateDir ? gatewayDir(expandHome(raw.stateDir, env)) : defaults.stateDir ?? defaultStateDir(env), ...defaults.client ? { client: defaults.client } : {}, configFile: path, identity: who, computerName: computerName(raw.computerName, who) };
}
var CODEX_SETTINGS = ["mode", "identity", "computerName", "redaction", "holdWaitSeconds", "proposeTimeoutMs", "hookTimeoutSeconds", "tokenFile", "stateDir", "apiUrl", "server"];
var CODEX_REDACTION = ["extraPaths", "extraPatterns"];
var shownName = (name) => /^[A-Za-z][A-Za-z_-]{0,30}$/.test(name) ? `"${name}"` : "a name that is not one of its settings";
var quoted = (path) => /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
function codexFile(end, env) {
  return join(env.XDG_CONFIG_HOME || join(home(env), ".config"), "stackduke", GATEWAY.codexFiles + end);
}
function codexStateDir(env = process.env) {
  return gatewayDir(join(env.XDG_CACHE_HOME || join(home(env), ".cache"), "stackduke-codex"));
}
function codexSettings(env, check) {
  const path = codexFile(".json", env);
  let text;
  try {
    text = readRegular(path, SETTINGS_MAX_BYTES, { links: true, check });
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    if (err.code === "ENOENT") return {};
    throw new ConfigError("no_config", `${path} could not be read.`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError("bad_config", `${path} is not JSON.`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError("bad_config", `${path} must hold an object.`);
  const settings2 = raw;
  const red = settings2.redaction;
  if (red !== void 0 && (red === null || typeof red !== "object" || Array.isArray(red))) throw new ConfigError("bad_config", `"redaction" in ${path} must hold an object.`);
  const unknown = Object.keys(settings2).find((k) => !CODEX_SETTINGS.includes(k)) ?? Object.keys(red ?? {}).find((k) => !CODEX_REDACTION.includes(k));
  if (unknown !== void 0) throw new ConfigError("unknown_setting", `${path} has ${shownName(unknown)}, which is not a setting. Its settings are ${CODEX_SETTINGS.slice(0, 4).join(", ")}.`);
  return settings2;
}
function codexMode(env = process.env) {
  try {
    const m = codexSettings(env).mode;
    return m === void 0 || m === "watch" ? "watch" : "enforce";
  } catch {
    return "enforce";
  }
}
function loadCodexConfig(env = process.env, modeOverride) {
  checkTls(env, "Remove it from your environment.");
  const path = codexFile(".json", env);
  const raw = codexSettings(env, (st) => {
    if ((st.mode & 63) !== 0) throw new ConfigError("config_mode", `Only you may read and change ${path}. Run: chmod 600 ${quoted(path)}`);
  });
  const cfg = fromSettings(raw, path, env, modeOverride, { apiUrl: GATEWAY.url, tokenFile: codexFile("-key", env), server: "codex", client: CODEX_NAME, stateDir: codexStateDir(env) });
  cfg.tokenHelp = { missing: `There is no agent key in ${cfg.tokenFile}. Save it there from a terminal of your own, or turn the Stackduke hooks off with /hooks.`, readable: `Only you may read your agent key. Run: chmod 600 ${quoted(cfg.tokenFile)}` };
  return cfg;
}
function checkToken(token, name, again) {
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new ConfigError("bad_token", `${name} has a character that a key can't have, such as a space or a line break in the middle. Copy it again from Stackduke${again}.`);
  }
  return token;
}
function readToken(cfg) {
  if (cfg.token !== void 0) {
    if (!cfg.token.trim()) throw new ConfigError("no_token", "The key is empty.");
    return checkToken(cfg.token.trim(), "The agent key", " and paste it with /plugin configure");
  }
  if (!cfg.tokenFile) throw new ConfigError("no_token", "No token file is set.");
  let text;
  try {
    text = readRegular(cfg.tokenFile, TOKEN_MAX_BYTES, { links: true, check: (st) => {
      if ((st.mode & 63) !== 0) throw new ConfigError("token_readable", cfg.tokenHelp?.readable ?? "The token file (tokenFile in hook.json) must be readable by its owner only (chmod 600).");
    } });
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    if (err.code === "ENOENT") throw new ConfigError("no_token", cfg.tokenHelp?.missing ?? "The token file (tokenFile in hook.json) is not there.");
    throw new ConfigError("bad_token", `The agent key in ${cfg.tokenFile} could not be read. It must be a small file that you can read, with only the key in it.`);
  }
  const token = text.trim();
  if (!token) throw new ConfigError("no_token", cfg.tokenHelp?.missing ?? "The token file (tokenFile in hook.json) is empty.");
  return checkToken(token, `The agent key in ${cfg.tokenFile}`, "");
}
import { createHash as createHash2 } from "node:crypto";
var CanonicalizeError = class extends Error {
  kind;
  constructor(kind) {
    super(`Cannot canonicalize: ${kind}`);
    this.name = "CanonicalizeError";
    this.kind = kind;
  }
};
var LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function normalizeString(s) {
  if (LONE_SURROGATE.test(s)) throw new CanonicalizeError("lone_surrogate");
  return s.normalize("NFC");
}
function isPlainObject(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function write(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new CanonicalizeError("non_finite_number");
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(normalizeString(value));
    case "object":
      break;
    default:
      throw new CanonicalizeError("unsupported_type");
  }
  if (Array.isArray(value)) {
    const parts2 = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === void 0) throw new CanonicalizeError("unsupported_type");
      parts2.push(write(item));
    }
    return `[${parts2.join(",")}]`;
  }
  if (!isPlainObject(value)) throw new CanonicalizeError("unsupported_type");
  const obj = value;
  const members = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of Object.keys(obj)) {
    if (obj[raw] === void 0) continue;
    const key = normalizeString(raw);
    if (seen.has(key)) throw new CanonicalizeError("duplicate_key");
    seen.add(key);
    members.push([key, raw]);
  }
  members.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const parts = members.map(([key, raw]) => `${JSON.stringify(key)}:${write(obj[raw])}`);
  return `{${parts.join(",")}}`;
}
function canonicalize(value) {
  if (value === void 0) throw new CanonicalizeError("unsupported_type");
  return write(value);
}
async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return `sha256:${hex}`;
}
function argsHash(args) {
  return sha256(canonicalize(args));
}
var MAX_ITEMS = 20;
var MAX_REQUEST_BYTES = 25e4;
var MAX_TRIES = 8;
var MAX_AGAIN = 5;
var MAX_WAITING = 500;
var MAX_MARKS = 5e3;
var LATE_MS = 5e3;
var marks = /* @__PURE__ */ new Map();
var gateways = /* @__PURE__ */ new Map();
function entry(map, key, fresh) {
  const found = map.get(key);
  if (found) return found;
  if (map.size >= MAX_MARKS) map.delete(map.keys().next().value);
  map.set(key, fresh);
  return fresh;
}
var mark = (key) => entry(marks, key, { until: 0, again: 0 });
var Announcer = class {
  o;
  queue = /* @__PURE__ */ new Map();
  timer;
  due = 0;
  running = null;
  known;
  constructor(o) {
    this.o = o;
  }
  add(tool) {
    try {
      const id = canonicalize([tool.server, tool.name, tool.definition?.sendable ? tool.definition.canonical : null]);
      if (this.queue.size >= MAX_WAITING && !this.queue.has(id)) return;
      this.queue.set(id, { tool });
      this.schedule(0);
    } catch {
    }
  }
  poke() {
    if (this.queue.size > 0 && Date.now() > this.due + LATE_MS) this.schedule(0);
  }
  async again(tool) {
    try {
      const w = { tool };
      const m = mark((await this.prepare(w)).key);
      if (m.until !== Infinity && m.until > Date.now() || m.again >= MAX_AGAIN) return;
      m.again++;
      m.until = 0;
      const g = await this.gateway();
      g.tries = 0;
      if (g.until === Infinity) g.until = 0;
      this.add(tool);
    } catch {
    }
  }
  async flush(limitMs) {
    if (this.queue.size === 0) return;
    const deadline2 = Date.now() + limitMs;
    const run = this.run(true);
    let over = false;
    const done = run.done.then(() => void (over = true));
    for (; ; ) {
      const wait = Math.min(deadline2, run.until) - Date.now();
      if (over || wait <= 0) return;
      let timer;
      await Promise.race([done, new Promise((resolve2) => timer = setTimeout(resolve2, wait))]);
      clearTimeout(timer);
    }
  }
  schedule(delay) {
    const now = Date.now();
    if (this.due !== 0 && this.due <= now + delay && now <= this.due + LATE_MS) return;
    try {
      clearTimeout(this.timer);
      this.due = 0;
      this.timer = setTimeout(() => {
        this.due = 0;
        this.run(false);
      }, delay);
      this.due = now + delay;
      this.timer.unref?.();
    } catch {
    }
  }
  async gateway() {
    return this.known ??= entry(gateways, await sha256(this.o.scope), { until: 0, soonest: 0, tries: 0 });
  }
  async prepare(w) {
    if (w.ready) return w.ready;
    const { server, name, definition } = w.tool;
    const item = { tool: { server, name } };
    if (definition?.sendable) {
      item.definitionHash = await sha256(definition.canonical);
      item.definition = JSON.parse(definition.canonical);
    }
    const key = await sha256(canonicalize([this.o.scope, server, name, item.definitionHash ?? null]));
    return w.ready = { item, key, bytes: new TextEncoder().encode(JSON.stringify(item)).length + 1 };
  }
  run(force) {
    if (this.running && Date.now() < this.running.until) {
      this.running.force ||= force;
      return this.running;
    }
    const run = { done: Promise.resolve(), until: Date.now() + this.o.sendTimeoutMs, force };
    this.running = run;
    run.done = this.send(run).catch(() => void 0);
    return run;
  }
  async send(run) {
    try {
      const g = await this.gateway();
      for (; ; ) {
        for (const w of this.queue.values()) await this.prepare(w);
        if (g.until === Infinity) return this.queue.clear();
        const now = Date.now();
        if (now < (run.force ? g.soonest : g.until)) break;
        const picked = [];
        let bytes = 0;
        for (const [id, { ready }] of this.queue) {
          if (!ready) continue;
          const m = mark(ready.key);
          if (m.until === Infinity) this.queue.delete(id);
          else if (m.until <= now) {
            bytes += ready.bytes;
            if (picked.length === MAX_ITEMS || bytes > MAX_REQUEST_BYTES) break;
            m.until = run.until = now + this.o.sendTimeoutMs + 1e3;
            picked.push([id, ready.item, m]);
          }
        }
        if (picked.length === 0) break;
        const o = await this.o.send({ definitions: picked.map(([, item]) => item) });
        if (o.kind === "unavailable") {
          for (const [, , m] of picked) m.until = 0;
          this.failed(g);
          break;
        }
        if (o.kind === "refused" && ([404, 405].includes(o.status) || o.code === "token_scope")) {
          g.until = Infinity;
          return this.queue.clear();
        }
        const whole = o.kind === "refused" && o.status >= 400 && ![401, 403].includes(o.status);
        if (o.kind === "refused" && !whole) return this.giveUp();
        const mixed = whole && picked.some(([, item]) => item.definition);
        const results = o.data?.results;
        picked.forEach(([id, item, m], i) => {
          m.until = mixed && !item.definition ? 0 : Infinity;
          if (m.until === 0) return;
          this.queue.delete(id);
          const r = results?.[i];
          if (!item.definition || !(whole || r?.status === "rejected")) return;
          if (r?.reason !== "rate_limited") m.again = MAX_AGAIN;
          this.add({ ...item.tool, definition: null });
        });
        if (whole) {
          this.failed(g);
          break;
        }
        g.tries = 0;
      }
      if (this.queue.size > 0 && this.o.autoRetry) {
        const next = Math.min(...[...this.queue.values()].map(({ ready }) => ready ? mark(ready.key).until : 0));
        this.schedule(Math.max(0, Math.max(g.until, next) - Date.now()));
      }
    } finally {
      if (this.running === run) this.running = null;
    }
  }
  failed(g) {
    const { retryBaseMs, retryMaxMs } = this.o;
    const now = Date.now();
    g.soonest = now + retryBaseMs;
    g.until = now + Math.max(retryBaseMs, Math.min(retryMaxMs, retryBaseMs * 2 ** g.tries)) * (1 + Math.random() * 0.2);
    if (++g.tries >= MAX_TRIES) this.giveUp();
  }
  giveUp() {
    for (const { ready } of this.queue.values()) if (ready) mark(ready.key).until = Infinity;
    this.queue.clear();
  }
};
var MAX_SEND_ATTEMPTS = 5;
var MAX_DROPPED_PER_PROPOSE = 1e6;
var Outbox = class {
  items = [];
  dropped = 0;
  max;
  adapter;
  onError;
  saving = Promise.resolve();
  ready;
  constructor(max, adapter, onError) {
    this.max = max;
    this.adapter = adapter;
    this.onError = onError;
    this.ready = adapter ? this.load(adapter) : Promise.resolve();
  }
  async load(adapter) {
    try {
      const state = await adapter.load();
      if (!state) return;
      const restored = [];
      for (const item of state.items ?? []) {
        if (!item || typeof item.actionId !== "string") continue;
        let result = item.result ?? { status: "unknown", resultHash: null, errorCode: "sdk_restarted", durationMs: null };
        if (!item.result || item.propose) result = { ...result, ranBeforeDecision: true };
        restored.push({ ...item, result });
      }
      this.items = [...restored, ...this.items];
      this.dropped += Number.isFinite(state.dropped) && state.dropped > 0 ? Math.floor(state.dropped) : 0;
      while (this.items.length > this.max) {
        this.items.pop();
        this.dropped++;
      }
    } catch {
      this.onError("buffer_load_failed");
    }
  }
  persist() {
    if (!this.adapter) return Promise.resolve();
    const adapter = this.adapter;
    this.saving = this.saving.then(async () => {
      try {
        await adapter.save({ items: this.items.map((i) => ({ ...i })), dropped: this.dropped });
      } catch {
        this.onError("buffer_save_failed");
      }
    });
    return this.saving;
  }
  takeDropped() {
    const n = Math.min(this.dropped, MAX_DROPPED_PER_PROPOSE);
    this.dropped -= n;
    if (n > 0) void this.persist();
    return n;
  }
  giveBack(n) {
    if (n > 0) {
      this.dropped += n;
      void this.persist();
    }
  }
  add(item, refuse) {
    if (refuse || this.items.length >= this.max) {
      this.dropped += 1 + (item.propose?.context.droppedSinceLast ?? 0);
      void this.persist();
      return false;
    }
    this.items.push(item);
    void this.persist();
    return true;
  }
  find(actionId) {
    return this.items.find((i) => i.actionId === actionId);
  }
  remove(item) {
    const at2 = this.items.indexOf(item);
    if (at2 >= 0) this.items.splice(at2, 1);
    void this.persist();
  }
};
var NAMED = /^(properties|patternProperties|\$defs|definitions|dependentSchemas|dependencies)$/;
var NESTED = /^(items|prefixItems|additional(Items|Properties)|unevaluated(Items|Properties)|contains|propertyNames|not|if|then|else|(all|any|one)Of)$/;
var KEYWORDS = /^(type|enum|const|required|title|description|format|pattern|multipleOf|((exclusive)?(Min|Max)|min|max)imum|(min|max)(Length|Items|Properties|Contains)|uniqueItems|dependentRequired|nullable)$/;
var HINTS = ["title", "readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
var MAX_BYTES = 32768;
var MAX_DEPTH = 10;
var MAX_PROPERTIES = 200;
var MAX_NODES = 2e4;
function describe(name, d) {
  let sendable = true;
  let nodes = 0;
  let properties = 0;
  const count = (v) => {
    if (++nodes > MAX_NODES) throw new CanonicalizeError("unsupported_type");
    if (v !== null && typeof v === "object") Object.values(v).forEach(count);
    return v;
  };
  const clean3 = (node, depth, names = false) => {
    if (node === null || typeof node !== "object") return node;
    if (++nodes > MAX_NODES) throw new CanonicalizeError("unsupported_type");
    if (Array.isArray(node)) return node.map((item) => clean3(item, depth));
    if (!isPlainObject(node)) throw new CanonicalizeError("unsupported_type");
    if (!names && depth > MAX_DEPTH) sendable = false;
    const out = [];
    for (const [key, value] of Object.entries(node)) {
      if (names) out.push([key, clean3(value, depth)]);
      else if (NAMED.test(key)) {
        if (key === "properties" && value) properties += Object.keys(value).length;
        out.push([key, clean3(value, depth + 1, true)]);
      } else if (NESTED.test(key)) out.push([key, clean3(value, depth + 1)]);
      else if (KEYWORDS.test(key) || key === "$ref" && /^#/.test(value)) out.push([key, count(value)]);
    }
    return Object.fromEntries(out);
  };
  const text = (v) => typeof v === "string" ? v : void 0;
  const schema = (v) => v === void 0 || v === null ? void 0 : clean3(v, 1);
  const inputSchema = schema(d.inputSchema);
  if (inputSchema?.type !== "object") throw new CanonicalizeError("unsupported_type");
  let annotations;
  for (const hint of HINTS) {
    const v = d.annotations?.[hint];
    if (typeof v === (hint === "title" ? "string" : "boolean")) (annotations ??= {})[hint] = v;
  }
  const canonical = canonicalize({ name, title: text(d.title), description: text(d.description), inputSchema, outputSchema: schema(d.outputSchema), annotations });
  JSON.parse(canonical, (key, v) => {
    if (typeof v === "string" && (v.includes("\0") || v.length > 2e3 && [...v].length > (key === "description" ? 4e3 : 2e3))) {
      sendable = false;
    }
    return v;
  });
  if (properties > MAX_PROPERTIES || new TextEncoder().encode(canonical).length > MAX_BYTES) sendable = false;
  return { canonical, sendable };
}
var PASSING = /^(KUBERNETES_SERVICE_HOST|AWS_(LAMBDA_FUNCTION_NAME|EXECUTION_ENV)|ECS_CONTAINER_METADATA_URI(_V4)?|K_SERVICE|CLOUD_RUN_JOB|GAE_SERVICE|FUNCTIONS_WORKER_RUNTIME|WEBSITE_INSTANCE_ID|CONTAINER_APP_NAME|VERCEL|NETLIFY|FLY_MACHINE_ID|DYNO|CI|TF_BUILD)$/;
var INIT = /^(systemd|init|runit|openrc-init|shepherd|dinit)(\(|$)/m;
var clean = (name) => typeof name === "string" ? name.slice(0, 512).replace(/[\0\ud800-\udfff]/gu, "").trim() || null : null;
function read() {
  try {
    const { process: process2, Deno } = globalThis;
    if (!process2 || Deno) return null;
    const { env } = process2;
    if (env.STACKDUKE_COMPUTER_NAME !== void 0) return clean(env.STACKDUKE_COMPUTER_NAME);
    if (Object.keys(env).some((key) => PASSING.test(key) && !/^(false|0)$/i.test(env[key])) || /^Container(Administrator|User)$/.test(env.USERNAME)) return null;
    const node = (name) => process2.getBuiltinModule(name);
    const fs = node("node:fs");
    if (process2.platform === "linux") {
      if (fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv")) return null;
      if (!INIT.test(fs.readFileSync("/proc/1/comm", "utf8"))) return null;
    }
    return clean(node("node:os").hostname());
  } catch {
    return null;
  }
}
var own;
function computerName2(option2) {
  if (option2 !== void 0) return clean(option2);
  return own === void 0 ? own = read() : own;
}
var StackdukeError = class extends Error {
  code;
  actionId;
  constructor(code, message, actionId = null) {
    super(message);
    this.name = "StackdukeError";
    this.code = code;
    this.actionId = actionId;
  }
};
var StackdukeBlockedError = class extends StackdukeError {
  reason;
  ruleId;
  constructor(actionId, reason, ruleId) {
    super("blocked", `Stackduke blocked this tool call (reason: ${reason}).`, actionId);
    this.name = "StackdukeBlockedError";
    this.reason = reason;
    this.ruleId = ruleId;
  }
};
var StackdukeDeniedError = class extends StackdukeError {
  approvalId;
  reason;
  constructor(actionId, approvalId, reason) {
    super("denied", "A reviewer denied this tool call.", actionId);
    this.name = "StackdukeDeniedError";
    this.approvalId = approvalId;
    this.reason = reason;
  }
};
var StackdukeApprovalTimeoutError = class extends StackdukeError {
  approvalId;
  constructor(actionId, approvalId) {
    super("approval_timeout", "No approval arrived in time for this tool call.", actionId);
    this.name = "StackdukeApprovalTimeoutError";
    this.approvalId = approvalId;
  }
};
var StackdukeHeldError = class extends StackdukeError {
  approvalId;
  expiresAt;
  constructor(actionId, approvalId, expiresAt) {
    super("held", "This tool call is waiting for approval; resume it with sd.resume(actionId).", actionId);
    this.name = "StackdukeHeldError";
    this.approvalId = approvalId;
    this.expiresAt = expiresAt;
  }
};
var StackdukeUnavailableError = class extends StackdukeError {
  status;
  constructor(actionId, status, code) {
    super(code, "Stackduke is unavailable, so this tool call was not run.", actionId);
    this.name = "StackdukeUnavailableError";
    this.status = status;
  }
};
var StackdukeRequestError = class extends StackdukeError {
  status;
  constructor(actionId, status, code) {
    super(code, `Stackduke refused the request (${status ? `HTTP ${status}, ` : ""}${code}), so this tool call was not run.`, actionId);
    this.name = "StackdukeRequestError";
    this.status = status;
  }
};
var StackdukeInvalidArgumentsError = class extends StackdukeError {
  kind;
  constructor(actionId, kind) {
    super("invalid_arguments", `The tool's arguments are not plain JSON (${kind}), so this tool call was not run.`, actionId);
    this.name = "StackdukeInvalidArgumentsError";
    this.kind = kind;
  }
};
var CODE = /^[a-z][a-z0-9_]{0,63}$/;
function errorCode(body, status, flat) {
  if (body && typeof body === "object" && "error" in body) {
    const err = flat && "code" in body ? body : body.error;
    if (err && typeof err === "object" && "code" in err) {
      const code = err.code;
      if (typeof code === "string" && CODE.test(code)) return code;
    }
  }
  return `http_${status}`;
}
function isUnavailableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}
async function call(cfg, method, path, body, timeoutMs, flat = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const headers = { authorization: `Bearer ${cfg.apiKey}`, accept: "application/json" };
    const init = { method, headers, signal: controller.signal, redirect: "manual" };
    if (body !== void 0) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await cfg.fetch(`${cfg.baseUrl}${path}`, init);
    } catch {
      return { kind: "unavailable", status: 0, code: controller.signal.aborted ? "timeout" : "network_error" };
    }
    const status = response.status;
    let parsed = null;
    try {
      const text = await response.text();
      parsed = text ? JSON.parse(text) : null;
    } catch {
      if (controller.signal.aborted) return { kind: "unavailable", status: 0, code: "timeout" };
      parsed = null;
    }
    if (status >= 200 && status < 300) {
      if (parsed && typeof parsed === "object" && "data" in parsed) {
        return { kind: "ok", status, data: parsed.data };
      }
      return { kind: "unavailable", status, code: "bad_response" };
    }
    if (isUnavailableStatus(status)) return { kind: "unavailable", status, code: errorCode(parsed, status, flat) };
    if (status === 0 || status >= 300 && status < 400) return { kind: "refused", status, code: "redirect" };
    return { kind: "refused", status, code: errorCode(parsed, status, flat) };
  } finally {
    clearTimeout(timer);
  }
}
var ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function ulid(now = Date.now()) {
  let time = "";
  let t = Math.floor(now);
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let random = "";
  for (let i = 0; i < 16; i++) random += ALPHABET[bytes[i] % 32];
  return time + random;
}
var SDK_NAME = "stackduke-ts";
var SDK_VERSION = "0.3.0";
var MAX_HELD = 1e3;
var MAX_CONTENT_BYTES = 65536;
var SHORT_TEXT = /^[^\u0000-\u001f\u007f]{1,200}$/;
var REF = /^[^\u0000-\u001f\u007f]{1,256}$/;
function integration(v) {
  if (v === void 0) return { name: SDK_NAME, version: SDK_VERSION };
  if (!v || !/^[a-z0-9][a-z0-9._@/-]{0,63}$/.test(v.name) || !/^[0-9A-Za-z.+-]{1,32}$/.test(v.version)) {
    throw new TypeError("Stackduke: integration needs a lower-case name and a version.");
  }
  return { name: v.name, version: v.version };
}
var ERROR_CODE_CHARS = /[^A-Za-z0-9_.:-]/g;
var NOT_STARTED = { kind: "refused", status: 0, code: "missing_api_key" };
function positive(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
function oneOf(value, allowed2, what) {
  if (value === void 0) return void 0;
  if (typeof value === "string" && allowed2.includes(value)) return value;
  throw new TypeError(`Stackduke: ${what} must be one of ${allowed2.join(", ")}.`);
}
var sleep = (ms) => new Promise((resolve2) => setTimeout(resolve2, ms));
function copyJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new CanonicalizeError("non_finite_number");
    return value;
  }
  if (typeof value !== "object") throw new CanonicalizeError("unsupported_type");
  if (Array.isArray(value)) {
    const out2 = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === void 0) throw new CanonicalizeError("unsupported_type");
      out2.push(copyJson(item));
    }
    return out2;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new CanonicalizeError("unsupported_type");
  const out = {};
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (item === void 0) continue;
    Object.defineProperty(out, key, { value: copyJson(item), enumerable: true, writable: true, configurable: true });
  }
  return out;
}
function errorName(err) {
  let name = "NonError";
  try {
    if (err !== null && (typeof err === "object" || typeof err === "function")) {
      const n = err.name;
      name = typeof n === "string" ? n : "Error";
    }
  } catch {
    name = "Error";
  }
  return name.replace(ERROR_CODE_CHARS, "_").slice(0, 100) || "Error";
}
function isStream(value) {
  if (value === null || typeof value !== "object" && typeof value !== "function") return false;
  return Symbol.asyncIterator in value || typeof value.getReader === "function";
}
var fits = (canonical) => new TextEncoder().encode(canonical).length <= MAX_CONTENT_BYTES;
async function describeResult(value) {
  try {
    if (isStream(value)) return { hash: null, content: null };
    const text = JSON.stringify(value === void 0 ? null : value);
    const json = text === void 0 ? null : JSON.parse(text);
    const canonical = canonicalize(json);
    const hash = await sha256(canonical);
    const storable2 = !canonical.includes("\\u0000") && fits(canonical);
    return { hash, content: storable2 ? { value: json } : null };
  } catch {
    return { hash: null, content: null };
  }
}
function withContent(req, content, storeContent) {
  const body = storeContent === true && content ? { ...req, result: content.value } : { ...req };
  if (body.ranBeforeDecision !== true || body.status === "not_run") delete body.ranBeforeDecision;
  return body;
}
var DECISIONS = ["allow", "block", "hold"];
function isProposeResult(data) {
  return !!data && typeof data === "object" && DECISIONS.includes(data.decision) && typeof data.argsHash === "string";
}
function isAuthStatus(status) {
  return status === 401 || status === 403;
}
function killSwitch(actionId, o) {
  if (o.status === 403 && o.code === "kill_switch") throw new StackdukeBlockedError(actionId, "kill_switch", null);
}
var nameless = /* @__PURE__ */ new Set();
var Engine = class {
  http;
  s;
  outbox;
  announcer;
  name;
  logger;
  held = /* @__PURE__ */ new Map();
  resuming = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  flushing = null;
  retryTimer = null;
  retryAttempt = 0;
  serverMode;
  answeredMode;
  proposed = false;
  get serverEnforces() {
    return this.serverMode === "enforce";
  }
  refusalBlocks(mode2, status) {
    if (mode2 === "enforce" || this.serverMode === "enforce") return true;
    const content = status === null || status === 413 || status === 422 || status === 429;
    return content && this.serverMode !== "watch";
  }
  constructor(o) {
    const fetchImpl = o.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : void 0);
    const baseUrl = o.baseUrl ?? "https://gateway.stackduke.com";
    if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1])(:\d+)?(\/|$))/i.test(baseUrl)) {
      throw new TypeError("Stackduke: baseUrl must use https.");
    }
    this.http = typeof o.apiKey === "string" && o.apiKey.length > 0 && fetchImpl ? { apiKey: o.apiKey, baseUrl: baseUrl.replace(/\/+$/, ""), fetch: fetchImpl } : null;
    this.s = { mode: oneOf(o.mode, ["watch", "enforce"], "mode") ?? "watch", onUnavailable: oneOf(o.onUnavailable, ["allow", "block"], "onUnavailable"), onHold: oneOf(o.onHold, ["wait", "throw"], "onHold") ?? "wait", holdTimeoutMs: positive(o.holdTimeoutMs, 15 * 6e4), proposeTimeoutMs: positive(o.proposeTimeoutMs, 2e3), firstMs: positive(o.proposeTimeoutMs, 5e3), requestTimeoutMs: positive(o.requestTimeoutMs, 1e4), pollIntervalMs: positive(o.pollIntervalMs, 2e3), retryBaseMs: positive(o.retryBaseMs, 1e3), retryMaxMs: positive(o.retryMaxMs, 6e4), autoRetry: o.autoRetry !== false, context: o.context, sdk: integration(o.integration) };
    this.answeredMode = this.serverMode = oneOf(o.knownServerMode, ["watch", "enforce"], "knownServerMode") ?? null;
    this.logger = o.logger === false ? null : o.logger ?? (typeof console !== "undefined" ? { warn: (m) => console.warn(m) } : null);
    if (o.computerName && typeof o.computerName !== "string") throw new TypeError("Stackduke: computerName must be a string or false.");
    this.name = o.computerName;
    this.outbox = new Outbox(Math.floor(positive(o.bufferMax, 1e3)), o.buffer ?? null, (event) => this.warnOnce(event, `Stackduke buffer storage failed (${event}).`));
    this.announcer = this.http && o.announceTools !== false ? new Announcer({ scope: `${this.http.baseUrl} ${this.http.apiKey}`, send: (body) => this.send("POST", "/v1/tools/definitions", body, this.s.proposeTimeoutMs, true), sendTimeoutMs: this.s.proposeTimeoutMs, retryBaseMs: this.s.retryBaseMs, retryMaxMs: this.s.retryMaxMs, autoRetry: this.s.autoRetry }) : null;
    if (!this.http) this.warnOnce("missing_api_key", "Stackduke has no API key; tool calls are not recorded.");
  }
  warnOnce(key, message) {
    if (!this.logger || this.warned.has(key)) return;
    this.warned.add(key);
    try {
      this.logger.warn(`[stackduke] ${message}`);
    } catch {
    }
  }
  lost(key, message) {
    this.outbox.dropped++;
    void this.outbox.persist();
    this.warnOnce(key, message);
  }
  send(method, path, body, timeoutMs, flat) {
    return this.http ? call(this.http, method, path, body, timeoutMs, flat) : Promise.resolve(NOT_STARTED);
  }
  async sendPropose(body, timeoutMs) {
    const { computerName: saved, ...context } = body.context;
    const started = performance.now();
    const send = (context2) => this.send("POST", "/v1/actions/propose", { ...body, context: context2 }, timeoutMs - (performance.now() - started));
    const gateway = this.http?.baseUrl ?? "";
    const name = saved && computerName2(this.name);
    if (!name || nameless.has(gateway)) return send(context);
    const first = await send({ ...context, computerName: name });
    if (first.kind !== "refused" || first.status !== 422 || first.code !== "invalid_request") return first;
    const second = await send(context);
    if (second.kind === "ok" && isProposeResult(second.data)) nameless.add(gateway);
    return second;
  }
  context(tool) {
    const pick = (option2) => {
      try {
        return (typeof option2 === "function" ? option2() : option2) ?? {};
      } catch {
        return {};
      }
    };
    const merged2 = { ...pick(this.s.context), ...pick(tool.context) };
    const ref = (v) => {
      if (v === null || v === void 0) return null;
      if (typeof v === "string" && REF.test(v)) return v;
      this.warnOnce("invalid_context", "A context id was not 1 to 256 printable characters and was sent as null.");
      return null;
    };
    return { sessionId: ref(merged2.sessionId), runId: ref(merged2.runId), userRef: ref(merged2.userRef), modelRequestId: ref(merged2.modelRequestId), late: false, droppedSinceLast: 0 };
  }
  async invoke(tool, fn, callArgs) {
    const actionId = ulid();
    const occurredAt = (/* @__PURE__ */ new Date()).toISOString();
    const mode2 = tool.mode ?? this.s.mode;
    const failMode = mode2 === "enforce" || this.serverEnforces ? "enforce" : "watch";
    const onUnavailable = tool.onUnavailable ?? this.s.onUnavailable ?? (failMode === "enforce" ? "block" : "allow");
    const onHold = tool.onHold ?? this.s.onHold;
    const [rawArgs, ...rest] = callArgs;
    let args;
    let hash;
    let toolArgs;
    try {
      if (rawArgs !== void 0 && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
        throw new CanonicalizeError("unsupported_type");
      }
      args = rawArgs === void 0 ? {} : copyJson(rawArgs);
      hash = await argsHash(args);
      toolArgs = rawArgs === void 0 ? void 0 : copyJson(args);
    } catch (err) {
      const kind = err instanceof CanonicalizeError ? err.kind : "unsupported_type";
      if (this.refusalBlocks(mode2, null)) throw new StackdukeInvalidArgumentsError(actionId, kind);
      this.lost(`invalid_arguments:${kind}`, `A tool call's arguments are not plain JSON (${kind}); the call ran unrecorded.`);
      return fn(...callArgs);
    }
    const runArgs = callArgs.length === 0 ? [] : [toolArgs, ...rest];
    const { answer, body, dropped } = await this.propose(tool, actionId, occurredAt, mode2, failMode, args, hash);
    if (answer.kind === "unavailable") {
      this.warnOnce("unavailable", `Stackduke is unavailable (${answer.code}); onUnavailable applies.`);
      if (onUnavailable === "block") {
        this.outbox.giveBack(dropped);
        throw new StackdukeUnavailableError(actionId, answer.status, answer.code);
      }
      const { item, kept } = this.bufferLate(body);
      return this.run(fn, runArgs, async (req, content) => {
        if (!kept || !this.outbox.items.includes(item)) return;
        item.result = { ...req, ranBeforeDecision: true };
        item.content = content;
        void this.outbox.persist();
        if (item.propose === null) void this.flush();
        else this.scheduleRetry();
      });
    }
    if (answer.kind === "refused") {
      this.outbox.giveBack(dropped);
      this.warnOnce(`refused:${answer.code}`, `Stackduke refused a propose (HTTP ${answer.status}, ${answer.code}).`);
      killSwitch(actionId, answer);
      if (this.refusalBlocks(mode2, answer.status)) throw new StackdukeRequestError(actionId, answer.status, answer.code);
      this.outbox.dropped++;
      void this.outbox.persist();
      return fn(...runArgs);
    }
    const r = answer.data;
    this.apiIsBack();
    if (mode2 === "watch") this.serverMode = r.mode === "enforce" ? "enforce" : "watch";
    const storeContent = r.storeContent === true;
    const report = (req, content) => this.reportResult(actionId, req, content, storeContent);
    if (r.decision === "allow") return this.run(fn, runArgs, report);
    if (r.decision === "block") {
      await this.reportNotRun(actionId);
      throw new StackdukeBlockedError(actionId, String(r.reason), r.policy?.ruleId ?? null);
    }
    const held = { actionId, fn, callArgs: runArgs, claimHash: r.argsHash, storeContent, approvalId: r.approval?.id ?? null, expiresAt: r.approval?.expiresAt ?? null };
    if (onHold === "throw") {
      this.remember(held);
      throw new StackdukeHeldError(actionId, held.approvalId, held.expiresAt);
    }
    await this.waitForApproval(held);
    return this.claimAndRun(held);
  }
  async propose(tool, actionId, occurredAt, mode2, failMode, args, hash, argsRedacted = false) {
    this.announcer?.poke();
    await this.outbox.ready;
    const body = { actionId, tool: { server: tool.server, name: tool.name, definitionHash: await this.fingerprint(tool) }, args, mode: mode2, occurredAt, context: this.context(tool), sdk: this.s.sdk };
    const dropped = this.outbox.takeDropped();
    body.context.droppedSinceLast = dropped;
    if (argsRedacted) body.context.argsRedacted = true;
    const name = computerName2(this.name);
    if (name) body.context.computerName = name;
    const limit = failMode === "enforce" || !this.proposed ? this.s.firstMs : this.s.proposeTimeoutMs;
    const outcome2 = await this.sendPropose(body, limit);
    this.proposed = true;
    let answer = outcome2.kind === "ok" && !isProposeResult(outcome2.data) ? { kind: "unavailable", status: outcome2.status, code: "bad_response" } : outcome2;
    if (answer.kind === "unavailable" && answer.code === "rate_limited") answer = { kind: "refused", status: 429, code: "rate_limited" };
    if (answer.kind === "ok" && (answer.data.actionId !== actionId || answer.data.argsHash !== hash)) {
      if (failMode === "enforce") {
        this.warnOnce("propose_mismatch:enforce", "A propose answer was for another action or other arguments; it was treated as no answer (bad_response).");
        answer = { kind: "unavailable", status: answer.status, code: "bad_response" };
      } else {
        this.warnOnce("propose_mismatch:watch", "A propose answer was for another action or other arguments; watch mode carries on with it.");
      }
    }
    if (answer.kind === "ok") {
      this.answeredMode = answer.data.mode === "enforce" ? "enforce" : "watch";
      if (answer.data.definitionKnown === false && tool.definition?.sendable) void this.announcer?.again(tool);
    }
    return { answer, body, dropped };
  }
  async fingerprint(tool) {
    if (tool.definition && tool.definitionHash === null) {
      try {
        tool.definitionHash = await sha256(tool.definition.canonical);
      } catch {
      }
    }
    return tool.definitionHash;
  }
  tool(o) {
    const tool = resolveTool(o);
    let usable = false;
    try {
      const { definition } = o;
      if (!definition) return tool;
      tool.definition = describe(tool.name, definition);
      usable = tool.definition.sendable;
    } catch {
    }
    if (!usable) {
      this.warnOnce("definition", `A tool's definition was not sent: it needs plain JSON Schema with type "object", within the size limits.`);
    }
    return tool;
  }
  bufferLate(body) {
    const item = { actionId: body.actionId, propose: { ...body, mode: "watch", context: { ...body.context, late: true } }, result: null, content: null, storeContent: null };
    const kept = this.outbox.add(item, !fits(canonicalize(body.args)));
    if (!kept) this.warnOnce("buffer_overflow", "A record was dropped (buffer full, or args over 64 KiB) and is reported as a gap.");
    this.scheduleRetry();
    return { item, kept };
  }
  async begin(tool, rawArgs, opts = {}) {
    const actionId = ulid();
    const occurredAt = (/* @__PURE__ */ new Date()).toISOString();
    const mode2 = tool.mode ?? this.s.mode;
    const failMode = mode2 === "enforce" || this.serverEnforces ? "enforce" : "watch";
    const onUnavailable = tool.onUnavailable ?? this.s.onUnavailable ?? (failMode === "enforce" ? "block" : "allow");
    const argsRedacted = opts.argsRedacted === true;
    const ticket = { actionId, recorded: false, buffered: false, storeContent: false };
    let args;
    let hash;
    try {
      if (rawArgs !== void 0 && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
        throw new CanonicalizeError("unsupported_type");
      }
      args = rawArgs === void 0 ? {} : copyJson(rawArgs);
      hash = await argsHash(args);
    } catch (err) {
      const kind = err instanceof CanonicalizeError ? err.kind : "unsupported_type";
      if (this.refusalBlocks(mode2, null)) throw new StackdukeInvalidArgumentsError(actionId, kind);
      this.lost(`invalid_arguments:${kind}`, `A tool call's arguments are not plain JSON (${kind}); the call ran unrecorded.`);
      return ticket;
    }
    const { answer, body, dropped } = await this.propose(tool, actionId, occurredAt, mode2, failMode, args, hash, argsRedacted);
    if (answer.kind === "unavailable") {
      this.warnOnce("unavailable", `Stackduke is unavailable (${answer.code}); onUnavailable applies.`);
      if (onUnavailable === "block") {
        this.outbox.giveBack(dropped);
        throw new StackdukeUnavailableError(actionId, answer.status, answer.code);
      }
      const { kept } = this.bufferLate(body);
      return { ...ticket, recorded: kept, buffered: kept };
    }
    if (answer.kind === "refused") {
      this.outbox.giveBack(dropped);
      this.warnOnce(`refused:${answer.code}`, `Stackduke refused a propose (HTTP ${answer.status}, ${answer.code}).`);
      killSwitch(actionId, answer);
      if (this.refusalBlocks(mode2, answer.status)) throw new StackdukeRequestError(actionId, answer.status, answer.code);
      this.outbox.dropped++;
      void this.outbox.persist();
      return ticket;
    }
    const r = answer.data;
    this.apiIsBack();
    if (mode2 === "watch") this.serverMode = r.mode === "enforce" ? "enforce" : "watch";
    const ok = { ...ticket, recorded: true, storeContent: r.storeContent === true };
    try {
      opts.onDecision?.(r.decision);
    } catch {
    }
    if (r.decision === "block") {
      await this.reportNotRun(actionId);
      throw new StackdukeBlockedError(actionId, String(r.reason), r.policy?.ruleId ?? null);
    }
    if (r.decision === "hold") {
      const held = { actionId, claimHash: r.argsHash, approvalId: r.approval?.id ?? null };
      if (opts.waitForHold === false) {
        await this.reportNotRun(actionId);
        throw new StackdukeApprovalTimeoutError(actionId, held.approvalId);
      }
      await this.waitForApproval(held);
      await this.claim(held);
    }
    return ok;
  }
  async finish(t, f) {
    await this.safely(async () => {
      if (!t || !t.recorded) return;
      const d = f.durationMs;
      const durationMs = typeof d === "number" && Number.isFinite(d) ? Math.min(Math.max(0, Math.round(d)), 2147483647) : null;
      const occurredAt = (/* @__PURE__ */ new Date()).toISOString();
      let req;
      let content = null;
      if (f.status === "not_run") {
        req = { status: "not_run", resultHash: null, errorCode: null, durationMs: null, occurredAt };
      } else {
        const ok = f.status === "succeeded";
        const { value, hashOnly, errorCode: errorCode3 } = f;
        const desc = ok || f.status === "unknown" && value !== void 0 ? await describeResult(value) : null;
        const code = String(errorCode3 ?? (f.status === "failed" ? "Error" : "unknown")).replace(ERROR_CODE_CHARS, "_").slice(0, 100);
        req = { status: f.status, resultHash: desc?.hash ?? null, errorCode: ok ? null : code || "Error", durationMs, occurredAt };
        if (desc && hashOnly !== true) content = desc.content;
      }
      if (!t.buffered) return this.reportResult(t.actionId, req, content, t.storeContent);
      await this.outbox.ready;
      const item = this.outbox.find(t.actionId);
      if (!item) return this.lost("finish_unbuffered", "A buffered call was no longer in the buffer; its result is counted as lost.");
      item.result = { ...req, ranBeforeDecision: true };
      item.content = content;
      void this.outbox.persist();
      if (item.propose === null) void this.flush();
      else this.scheduleRetry();
    });
  }
  async run(fn, runArgs, report) {
    const started = Date.now();
    const duration = () => Math.min(Math.max(0, Math.round(Date.now() - started)), 2147483647);
    let value;
    try {
      value = await fn(...runArgs);
    } catch (err) {
      await this.safely(() => report({ status: "failed", resultHash: null, errorCode: errorName(err), durationMs: duration(), occurredAt: (/* @__PURE__ */ new Date()).toISOString() }, null));
      throw err;
    }
    const durationMs = duration();
    const occurredAt = (/* @__PURE__ */ new Date()).toISOString();
    await this.safely(async () => {
      const { hash, content } = await describeResult(value);
      await report({ status: "succeeded", resultHash: hash, errorCode: null, durationMs, occurredAt }, content);
    });
    return value;
  }
  async safely(task) {
    try {
      await task();
    } catch {
    }
  }
  async reportResult(actionId, req, content, storeContent) {
    const o = await this.send("POST", `/v1/actions/${actionId}/result`, withContent(req, content, storeContent), this.s.proposeTimeoutMs);
    if (o.kind === "ok") return;
    if (o.kind === "unavailable" || isAuthStatus(o.status)) {
      this.warnOnce("result_unavailable", `A result could not be sent (${o.code}); it is buffered.`);
      const kept = this.outbox.add({ actionId, propose: null, result: req, content, storeContent });
      if (!kept) this.warnOnce("buffer_overflow", "The Stackduke buffer is full; records are dropped and reported as a gap.");
      this.scheduleRetry();
      return;
    }
    this.lost(`result_refused:${o.code}`, `Stackduke refused a result (HTTP ${o.status}, ${o.code}); it is counted as lost.`);
  }
  reportNotRun(actionId) {
    return this.safely(() => this.reportResult(actionId, { status: "not_run", resultHash: null, errorCode: null, durationMs: null, occurredAt: (/* @__PURE__ */ new Date()).toISOString() }, null, false));
  }
  remember(held) {
    if (this.held.size >= MAX_HELD) {
      const oldest = this.held.keys().next().value;
      if (oldest !== void 0) {
        this.held.delete(oldest);
        this.warnOnce("held_evicted", `More than ${MAX_HELD} held calls wait for resume; the oldest are dropped and reported not_run.`);
        void this.reportNotRun(oldest);
      }
    }
    this.held.set(held.actionId, held);
  }
  async settle(held, st) {
    switch (st.status) {
      case "approved":
        return "approved";
      case "pending_approval":
        return "pending";
      case "denied":
        await this.reportNotRun(held.actionId);
        throw new StackdukeDeniedError(held.actionId, st.approval?.id ?? held.approvalId, st.approval?.reason ?? null);
      case "expired":
        await this.reportNotRun(held.actionId);
        throw new StackdukeApprovalTimeoutError(held.actionId, st.approval?.id ?? held.approvalId);
      default:
        throw new StackdukeError("unexpected_state", `A held tool call is in state ${String(st.status)}; it was not run.`, held.actionId);
    }
  }
  async waitForApproval(held) {
    const deadline2 = performance.now() + this.s.holdTimeoutMs;
    for (; ; ) {
      const wait = Math.min(this.s.pollIntervalMs, deadline2 - performance.now());
      if (wait <= 0) {
        await this.reportNotRun(held.actionId);
        throw new StackdukeApprovalTimeoutError(held.actionId, held.approvalId);
      }
      await sleep(wait);
      const o = await this.send("GET", `/v1/actions/${held.actionId}`, void 0, this.s.requestTimeoutMs);
      if (o.kind === "ok") {
        if (await this.settle(held, o.data) === "approved") return;
      } else if (o.kind === "refused") {
        throw new StackdukeRequestError(held.actionId, o.status, o.code);
      }
    }
  }
  async claimAndRun(held) {
    await this.claim(held);
    return this.run(held.fn, held.callArgs, (req, content) => this.reportResult(held.actionId, req, content, held.storeContent));
  }
  async claim(held) {
    const attemptId = ulid();
    let o = NOT_STARTED;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(this.s.retryBaseMs * 2 ** (attempt - 1));
      o = await this.send("POST", `/v1/actions/${held.actionId}/claim`, { argsHash: held.claimHash, attemptId }, this.s.requestTimeoutMs);
      if (o.kind !== "unavailable") break;
    }
    if (o.kind === "unavailable") {
      await this.reportNotRun(held.actionId);
      throw new StackdukeUnavailableError(held.actionId, o.status, o.code);
    }
    if (o.kind === "refused") {
      if (o.code === "invalid_state") {
        if (await this.hasNoResult(held.actionId)) await this.reportNotRun(held.actionId);
      } else if (o.code !== "grant_consumed") {
        await this.reportNotRun(held.actionId);
      }
      throw new StackdukeRequestError(held.actionId, o.status, o.code);
    }
  }
  async hasNoResult(actionId) {
    const o = await this.send("GET", `/v1/actions/${actionId}`, void 0, this.s.requestTimeoutMs);
    return o.kind === "ok" && o.data.result === null;
  }
  resume(actionId) {
    const inFlight = this.resuming.get(actionId);
    if (inFlight) return inFlight;
    const p = this.resumeOnce(actionId).finally(() => this.resuming.delete(actionId));
    this.resuming.set(actionId, p);
    return p;
  }
  async resumeOnce(actionId) {
    const held = this.held.get(actionId);
    if (!held) throw new StackdukeError("unknown_action", "No held tool call with this actionId in this client.", actionId);
    const o = await this.send("GET", `/v1/actions/${actionId}`, void 0, this.s.requestTimeoutMs);
    if (o.kind === "unavailable") throw new StackdukeUnavailableError(actionId, o.status, o.code);
    if (o.kind === "refused") {
      this.held.delete(actionId);
      throw new StackdukeRequestError(actionId, o.status, o.code);
    }
    let state;
    try {
      state = await this.settle(held, o.data);
    } catch (err) {
      this.held.delete(actionId);
      throw err;
    }
    if (state === "pending") throw new StackdukeHeldError(actionId, held.approvalId, held.expiresAt);
    this.held.delete(actionId);
    return this.claimAndRun(held);
  }
  apiIsBack() {
    this.warned.delete("unavailable");
    this.warned.delete("result_unavailable");
    this.warned.delete("buffer_overflow");
    if (this.outbox.items.length > 0) {
      this.retryAttempt = 0;
      void this.flush();
    }
  }
  scheduleRetry() {
    if (this.retryTimer !== null || !this.http || !this.s.autoRetry) return;
    const delay = Math.min(this.s.retryMaxMs, this.s.retryBaseMs * 2 ** this.retryAttempt) * (0.8 + Math.random() * 0.4);
    this.retryAttempt = Math.min(this.retryAttempt + 1, 30);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
    this.retryTimer.unref?.();
  }
  flush() {
    if (!this.flushing) {
      this.flushing = this.sendBuffered().catch(() => void 0).finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }
  givesUp(item, o) {
    if (o.kind !== "unavailable" || o.status === 0 || o.status === 503 || o.status === 408 || o.status === 429) return false;
    item.attempts = (item.attempts ?? 0) + 1;
    if (item.attempts < MAX_SEND_ATTEMPTS) {
      void this.outbox.persist();
      return false;
    }
    this.outbox.remove(item);
    this.outbox.giveBack(1 + (item.propose?.context.droppedSinceLast ?? 0));
    this.warnOnce("buffered_gave_up", `Stackduke failed a buffered record ${MAX_SEND_ATTEMPTS} times (HTTP ${o.status}, ${o.code}); it is counted as lost.`);
    return true;
  }
  async sendBuffered() {
    await this.outbox.ready;
    if (!this.http) return;
    for (const item of [...this.outbox.items]) {
      if (!this.outbox.items.includes(item)) continue;
      if (item.propose) {
        const o = await this.sendPropose(item.propose, this.s.requestTimeoutMs);
        if (o.kind === "unavailable" || o.kind === "refused" && isAuthStatus(o.status)) {
          if (this.givesUp(item, o)) continue;
          this.scheduleRetry();
          return;
        }
        if (o.kind === "refused") {
          this.outbox.remove(item);
          this.outbox.giveBack(1 + item.propose.context.droppedSinceLast);
          this.warnOnce(`late_refused:${o.code}`, `Stackduke refused a buffered propose (HTTP ${o.status}, ${o.code}); it is counted as lost.`);
          continue;
        }
        item.propose = null;
        item.storeContent = o.data?.storeContent === true;
        void this.outbox.persist();
        const decided = isProposeResult(o.data) ? o.data.decision : "allow";
        if (decided !== "allow") {
          this.warnOnce("ran_before_decision", `A tool ran while Stackduke was unreachable, and the decision that arrived later was ${decided} (ran_before_decision); its result is recorded as run before the decision.`);
        }
      }
      if (item.result) {
        const body = withContent(item.result, item.content, item.storeContent);
        const o = await this.send("POST", `/v1/actions/${item.actionId}/result`, body, this.s.requestTimeoutMs);
        if (o.kind === "unavailable" || o.kind === "refused" && isAuthStatus(o.status)) {
          if (this.givesUp(item, o)) continue;
          this.scheduleRetry();
          return;
        }
        this.outbox.remove(item);
        if (o.kind === "refused") {
          this.lost(body.ranBeforeDecision ? `ran_before_decision_refused:${o.code}` : `late_refused:${o.code}`, body.ranBeforeDecision ? `Stackduke refused a result marked ranBeforeDecision (HTTP ${o.status}, ${o.code}); its version may be too old to take one. It is counted as lost.` : `Stackduke refused a buffered result (HTTP ${o.status}, ${o.code}); it is counted as lost.`);
        }
      }
    }
    this.retryAttempt = 0;
  }
};
var engines = /* @__PURE__ */ new WeakMap();
function engine(sd) {
  const e = engines.get(sd);
  if (!e) throw new TypeError("Stackduke: not a Stackduke client.");
  return e;
}
function resolveTool(tool) {
  if (!tool || typeof tool.server !== "string" || !SHORT_TEXT.test(tool.server)) {
    throw new TypeError("Stackduke: tool.server must be 1 to 200 printable characters.");
  }
  if (typeof tool.name !== "string" || !SHORT_TEXT.test(tool.name)) {
    throw new TypeError("Stackduke: tool.name must be 1 to 200 printable characters.");
  }
  return { server: tool.server, name: tool.name, mode: oneOf(tool.mode, ["watch", "enforce"], "mode"), onUnavailable: oneOf(tool.onUnavailable, ["allow", "block"], "onUnavailable"), onHold: oneOf(tool.onHold, ["wait", "throw"], "onHold"), context: tool.context, definition: null, definitionHash: null };
}
var Stackduke = class {
  constructor(options) {
    engines.set(this, new Engine(options ?? {}));
  }
  wrap(tool, fn) {
    const e = engine(this);
    const resolved = e.tool(tool);
    if (typeof fn !== "function") throw new TypeError("Stackduke: wrap needs a function.");
    e.announcer?.add(resolved);
    return (...args) => e.invoke(resolved, fn, args);
  }
  resume(actionId) {
    return engine(this).resume(actionId);
  }
  begin(tool, args, options) {
    const e = engine(this);
    return e.begin(e.tool(tool), args, options);
  }
  finish(ticket, outcome2) {
    return engine(this).finish(ticket, outcome2);
  }
  get serverMode() {
    return engine(this).answeredMode;
  }
  get computerNameRefused() {
    return nameless.has(engine(this).http?.baseUrl ?? "");
  }
  async persisted() {
    await engine(this).outbox.persist();
  }
  async flush() {
    const e = engine(this);
    await Promise.all([e.flush(), e.announcer?.flush(e.s.requestTimeoutMs)]);
  }
};
import { execFileSync } from "node:child_process";
import { userInfo as userInfo2 } from "node:os";
import { createHmac } from "node:crypto";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";
var REDACTED = "[REDACTED]";
var AFTER_ESCAPE = String.raw`(?<=\\[nrt]|\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}|%[0-9A-Fa-f]{2})`;
var START = String.raw`(?:(?<![A-Za-z0-9])|${AFTER_ESCAPE})`;
var Q = String.raw`\\{0,3}["']`;
var WORDS = "token|secret|passw(?:or)?d|passphrase|pwd|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key|signing[_-]?key|credential";
var UPPER = String.raw`[A-Z0-9_]{0,64}(?:TOKEN|SECRET|KEY|PASS|PWD|PW|JWT)[A-Z0-9_]{0,64}`;
var ANY_CASE = String.raw`(?:[\w.-]{0,64}(?:${WORDS})[\w.-]{0,64}|(?:[\w.-]{0,64}[_.-])?(?:db|root)?(?:pass|pw|jwt)|(?:proxy-)?authorization|(?:set-)?cookie)`;
var NAME = new RegExp(`^${ANY_CASE}$`, "i");
var NAME_UPPER = new RegExp(`^${UPPER}$`);
var isSecretName = (name) => name.length <= 160 && (NAME.test(name) || NAME_UPPER.test(name));
function isSecretLabel(label) {
  if (label.length > 160) return false;
  const words = label.trim().split(/[\s:*]+/).filter(Boolean);
  return words.length <= 5 && (words.some(isSecretName) || isSecretName(words.join("_")));
}
var SOURCE = String.raw`(?:[\w.-]{1,64}[ \t]{1,16}\|)?(?:[\w./@-]{0,200}[./][\w.@-]{1,64}[:-])?(?:[ \t]{0,64}\d{1,7}(?:[ \t]{0,4}[:|\u2502\u2192-]|(?=[ \t])))?`;
var INDENT = String.raw`[ \t]{0,64}(?:[-+<>|]{1,3}[ \t]{0,64})?(?:-[ \t]{1,8})?`;
var LINE_START = SOURCE + INDENT;
var FRONT = new RegExp(`^${SOURCE}(${INDENT})`);
var FIELD = new RegExp(String.raw`^(${LINE_START}(?:${Q})?([\w.-]{1,128})(?:${Q})?[ \t]{0,8}([:=])(?![:=])[ \t]{0,64})(.*)$`);
var BLOCK = /^[|>][-+\d]{0,3}(?:[ \t]+#.*)?$/;
var NO_VALUE = new RegExp(String.raw`^(?:(?:${Q})?[\w./-]{1,128}(?:${Q})?[ \t]{0,8}:(?:\s|$)|-(?:\s|$)|[[{)}\]#]|//)`);
var ENDS_SECRET = new RegExp(String.raw`(?:${WORDS}|(?:^|[_.-])(?:db|root)?(?:pass|pw)|client-key-data)$`, "i");
var ENDS_UPPER = /^[A-Z0-9_]{0,64}(?:KEY|PASS|PW)$/;
var NAME_FIELD = /^(?:name|key)$/i;
var VALUE_FIELD = /^value$/i;
var QUOTES = new RegExp(`^${Q}|${Q}$`, "g");
var QUOTED = new RegExp(String.raw`^(${Q})(?:(?!\1).)*(?:\1)?`);
function valuesOnLines(t) {
  const spans = [];
  const hide2 = (at3, text, whole = false) => {
    const length = (whole ? void 0 : QUOTED.exec(text)?.[0].length) ?? text.length;
    if (length > 0 && !/^(?:\\{0,3}["'])?\[REDACTED/.test(text)) spans.push({ from: at3, to: at3 + length, by: REDACTED });
  };
  const lines = t.split("\n");
  let named2 = false;
  let at2 = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    const start = at2;
    at2 += lines[i].length + 1;
    const isValue2 = named2;
    named2 = false;
    const m = FIELD.exec(line);
    if (!m) continue;
    const [before, name, sign, text] = [m[1], m[2], m[3], m[4]];
    if (NAME_FIELD.test(name) && isSecretName(text.replace(/[ \t]*[,;]$/, "").replace(QUOTES, ""))) {
      named2 = true;
      continue;
    }
    const value = isValue2 && VALUE_FIELD.test(name);
    if (!value && !(sign === ":" && (ENDS_SECRET.test(name) || ENDS_UPPER.test(name)))) continue;
    const block = BLOCK.test(text);
    if (text !== "" && !block) {
      if (value) hide2(start + before.length, text);
      continue;
    }
    const own2 = FRONT.exec(line)[1].length;
    for (let first = true; i + 1 < lines.length; first = false) {
      const next = lines[i + 1].trimEnd();
      const front = FRONT.exec(next);
      const inside = next.slice(front[0].length);
      if (inside === "" ? !block : front[1].length <= own2 || !block && first && NO_VALUE.test(inside)) break;
      hide2(at2 + front[0].length, inside, block);
      at2 += lines[++i].length + 1;
    }
  }
  return spans;
}
var ON_ONE_LINE = [ANY_CASE, UPPER].map((name, i) => new RegExp(String.raw`((?<![\w-])(?:${Q})?(?:[Nn]ame|NAME|[Kk]ey|KEY)(?:${Q})?[ \t]{0,8}(?:=>|:=|[:=](?![>=]))[ \t]{0,8}(?:${Q})?(?:${name})(?:${Q})?(?:[ \t]{0,8}[,;][ \t]{0,8}(?:(?:\\{1,2}[rn]){1,4}[ \t]{0,64})?|[ \t]{1,8}|\r?\n[ \t]{0,64})(?:${Q})?(?:[Vv]alue|VALUE)(?:${Q})?[ \t]{0,8}(?:=>|:=|[:=](?![>=]))[ \t]{0,8})` + String.raw`(?!\\{0,3}["']?\[REDACTED|\$\(|\x60)(?:'\\''[^'\n]*'\\''|(${Q})(?:(?!\2)[^\n])*(?:\2)?|[^\s"'&;,\\{}\[\]]+)`, i === 0 ? "gi" : "g"));
function jwts(t) {
  const spans = [];
  if (!t.includes("eyJ")) return spans;
  const start = new RegExp(`${START}eyJ`, "g");
  for (const run of t.matchAll(/[A-Za-z0-9_.-]+/g)) {
    const parts = run[0].split(".");
    const long = (k, least = 8) => (parts[k]?.length ?? 0) >= least;
    let at2 = run.index;
    for (let i = 0; i < parts.length; at2 += parts[i++].length + 1) {
      if (!long(i, 11) || !parts[i].includes("eyJ")) continue;
      const before = Math.max(0, at2 - 6);
      start.lastIndex = at2 - before;
      const found = start.exec(t.slice(before, at2 + parts[i].length));
      if (found === null) continue;
      const from = before + found.index;
      if (from + 11 > at2 + parts[i].length) continue;
      const five = parts[i + 1] === "" && long(i + 2) && parts[i + 3] !== void 0 && long(i + 4, 16);
      if (!five && !(long(i + 1) && long(i + 2))) continue;
      const last = i + (five ? 4 : 2);
      const to = at2 + parts.slice(i, last + 1).join(".").length;
      spans.push({ from, to, by: REDACTED });
      while (i < last) at2 += parts[i++].length + 1;
    }
  }
  return spans;
}
var REDACTED2 = "[REDACTED]";
var DONE = String.raw`(?!\\{0,3}["'\x60]{0,3}\[REDACTED)`;
var DOUBLE = String.raw`"(?:(?:\\[^]|""|[^"\\\n])*"|(?=[^"]*\\")(?:\\[^]|[^"\\])*")`;
var SINGLE = String.raw`'(?:(?:\\[^]|''|[^'\\\n])*'|(?=[^']*\\')(?:\\[^]|[^'\\])*')`;
var BACKTICKS = String.raw`\x60(?![\s,.;:)\]}])(?:\\[^]|[^\x60\\])*\x60`;
var TRIPLE = String.raw`"""(?:\\[^]|(?!""")[^\\])*"""(?!")|'''(?:\\[^]|(?!''')[^\\])*'''(?!')`;
var OPEN = String.raw`(?:"""|''')\n?[^\n]*|"(?:\\.|[^"\\\n])*|'(?:\\.|[^'\\\n])*`;
var ESCAPED = String.raw`(?<esc>\\{1,3}["'])(?:\\{3,7}["']|(?!\k<esc>)[^\n])*(?:\k<esc>)?`;
var IN_SINGLE = String.raw`'\\''[^'\n]*'\\''|'"'"'[^'\n]*'"'"'`;
var PLAIN = `(?:${IN_SINGLE}|${TRIPLE}|${DOUBLE}|${SINGLE}|${BACKTICKS})`;
var SIGNS = String.raw`(?:[ \t]{0,8}(?:\+|\.{1,2}|&|\\)[ \t]{0,8}(?:\r?\n[ \t]{0,64})?|[ \t]{0,8}\r?\n[ \t]{0,64}(?:\+|\.{1,2})[ \t]{0,8})`;
var BESIDE = String.raw`[ \t]{0,8}(?=["'][^\s,:;)}\]=>$])`;
var PREFIX = String.raw`(?:(?:[rbfu]|[rfb][rfb]|[LURENq]|u8|LR|@\$?|\$@?)#{0,3}|#{1,3})?`;
var WRAPS = String.raw`(?:(?:(?:new[ \t]{1,4})?(?:\[\]|(?:[\w]{1,40}(?:\.|::)){1,3})?(?:from|of|bytes?|str|[Ss]tring|[Ss]ome|Secret(?:Str(?:ing)?)?|SecureString))?\(\s{0,64}|string\(\d{1,9}\)[ \t]{1,4})?`;
var TEXT = String.raw`${DONE}(?:${PLAIN}(?:${SIGNS}${PLAIN}|${BESIDE}(?:${DOUBLE}|${SINGLE}))*(?:${SIGNS}(?:${OPEN}))?|${ESCAPED}|${OPEN})`;
var VALUE = `${WRAPS}${PREFIX}${TEXT}`;
var CLOSES = String.raw`(?:\\{0,3}["'\x60])?\]{0,2}(?:\[\w{0,16}\])?`;
var KIND = String.raw`(?:[ \t]{0,4}[?!]?:[ \t]{0,4}(?=[A-Za-z&*[(])(?:&'\w{1,16}[ \t])?[\w.<>[\]|&*?, \t]{1,64}?|[ \t]{1,4}\*?[A-Za-z_][\w.]{0,32})[ \t]{0,4}=(?![=>~])`;
var GIVES = String.raw`(?:=>|->|::?=|(?:\|\||&&|\?\?|[?+.|])=|=(?![=>~]))`;
var BREAK = String.raw`[ \t]{0,8}(?:\\?\r?\n[ \t]{0,64})?`;
var SIGN = String.raw`${CLOSES}(?:${KIND}${BREAK}|[ \t]{0,8}(?:${GIVES}${BREAK}|:(?![:=])[ \t]{0,8}))`;
var after = (front, value) => new RegExp(`(?<front>${front})(?<value>${value})`, "y");
var AFTER_NAME = [after(SIGN, VALUE), after(String.raw`(?!${CLOSES}[ \t]{0,8}->)${SIGN}[^\n;]{0,160}?(?:\|\||\?\?|\?:|\bor\b)\s{0,16}`, VALUE), after(String.raw`\\{0,3}["'][ \t]{0,8},\s{0,64}`, VALUE), after(String.raw`${SIGN}<<<?[~-]?["']?(?<word>[A-Za-z_]\w{0,63})["']?[^\n]{0,256}\n`, String.raw`[^]{0,8192}?(?=\n[ \t]{0,64}\k<word>\b)`), after(SIGN, String.raw`(?:%[qQwW]?|q{1,2}w?)[([{<|/!~][^\n]*?[)\]}>|/!~]`), after(String.raw`\][ \t]=>[ \t]`, String.raw`(?!Array\b|[\w\\]{1,128} Object\b)${DONE}[^\s"'][^\n]*`)];
var IN_LIST = 2;
var COMPARED = after(String.raw`${CLOSES}[ \t]{0,8}(?:[!=]==?|\.equals\()[ \t]{0,8}`, String.raw`${DONE}(?!["']["'])(?:${DOUBLE}|${SINGLE})`);
var PASSWORD = /passw|passphrase|pwd|secret|api[_-]?key|private[_-]?key/i;
var KINDS = /^["'](?:string|number|object|function|boolean|undefined|symbol|bigint|null|true|false|none|nil)["']$/i;
var GIVEN = after(String.raw`\(\s{0,64}`, String.raw`(?=(?<read>${VALUE}))\k<read>(?=\s{0,64}(?:\)|$))`);
var SECRET_END = "(?:passw(?:or)?d|passphrase|pwd|secret|token|(?:api|access|secret|private|signing)[_-]?key)$";
var SETS = new RegExp(String.raw`(?:(?:^|\.)(?:set|with)_?[A-Za-z_]{0,64}|\.(?:db|user|root)?_?)${SECRET_END}`, "i");
var FIRST = new RegExp(SECRET_END, "i");
var WEAK = /^(?:\w{0,64}_)?(?:pass|pw|jwt)$|credentials?[A-Z_]/i;
var NAMES = /[A-Za-z0-9_][\w.-]{1,400}/g;
var HEADER = /(?:authorization|cookie)$/i;
var ANY_NAME = /token|secret|passw|passphrase|pwd|pass|pw|key|credential|jwt/i;
function codeSecrets(t) {
  const spans = [];
  if (!/["'\x60]|<<|=>|%?q/.test(t) || !ANY_NAME.test(t)) return spans;
  NAMES.lastIndex = 0;
  let done = 0;
  for (let m = NAMES.exec(t); m !== null; m = NAMES.exec(t)) {
    const word = m[0].replace(/[.-]+$|\.equals$/, "");
    const end = m.index + word.length;
    if (end < done || !ANY_NAME.test(word) || HEADER.test(word)) continue;
    const names = [word.slice(-160), ...t[m.index - 1] === "\\" && /^[nrt]/.test(word) ? [word.slice(1)] : []];
    if (!names.some(isSecretName)) continue;
    const add2 = (re, ok = () => true) => {
      re.lastIndex = end;
      const { front, value } = re.exec(t)?.groups ?? {};
      if (!front || !value || !ok(value)) return;
      const from = end + front.length;
      const to = from + value.length;
      spans.push({ from, to, by: REDACTED2 });
      done = Math.max(done, to);
    };
    const quote = t[m.index - 1];
    const isValue2 = (v) => (t[end] !== "`" || PASSWORD.test(word) && /\d/.test(v)) && !/^["'\x60]{2}$/.test(v) && !(WEAK.test(word) && /^["'\x60]?[A-Za-z _-]*["'\x60]?$/.test(v));
    const isSecond = (v) => isValue2(v) && FIRST.test(word) && (/\d/.test(v) || PASSWORD.test(word) && !/\s/.test(v));
    AFTER_NAME.forEach((re, i) => {
      if (i !== IN_LIST || (quote === '"' || quote === "'") && /\(\s*\\{0,3}$/.test(t.slice(Math.max(0, m.index - 66), m.index - 1))) add2(re, i === IN_LIST ? isSecond : isValue2);
    });
    add2(COMPARED, (v) => v.length > 5 && !KINDS.test(v) && (PASSWORD.test(word) || /\d/.test(v)));
    if (t[end] === "(" && SETS.test((t[m.index - 1] === "." ? "." : "") + word)) add2(GIVEN);
    NAMES.lastIndex = Math.max(end, m.index + 1);
  }
  return spans;
}
var POWERSHELL_SIGNS = /[\u0085[\],@#$\u2018-\u201e]/;
var RUNS_TEXT = /(?:^|[^\w-])(?:[&.]|iex|Invoke-Expression|ii|Invoke-Item|Start-Process|saps|start|(?:cmd|powershell|pwsh|wsl)(?:\.exe)?|-c(?:ommand)?|-ArgumentList|-ScriptBlock|\/[ck])(?:\s{1,8}-\w{1,32}(?:\s{1,8}RunAs)?){0,3}[\s("'$]{0,16}$/i;
var ASSIGNS = /(?:=\s{1,8}|\$[\w:.{}[\]"']{1,128}[-+*/%?]{0,2}=|@\{[^\n]{0,190}=|\{\s{0,8})$/;
var straight = (t) => t.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201e]/g, '"').replace(/[\u2013-\u2015]/g, "-").replace(/\x60\r?\n/g, (m) => " ".repeat(m.length));
var inBashQuotes = (t) => straight(t).replace(/\\/g, "/").replace(/\x60/g, "\\");
var withHome = (t) => t.replace(/(?:\$\{?(?:HOME|env:USERPROFILE|env:HOME)\}?|%USERPROFILE%)(?=[\\/])/gi, "~");
var SCOPE = String.raw`(?:(?:env|global|script|local|private|using|variable):)?`;
var VARIABLE = String.raw`\$(?:\{${SCOPE}(\w{1,128})\}|${SCOPE}(\w{1,128}))`;
var variablesIn = (t) => [...t.matchAll(new RegExp(VARIABLE, "gi"))].map((m) => m[1] ?? m[2]);
var NAME2 = String.raw`(?:password|passwd|passphrase|passcode|(?<!by|com|tres|sur|over|under)pass|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|account[-_]?key|auth[-_]?key|subscription-key|authorization)`;
var SECRET_NAME = new RegExp(`${NAME2}$`, "i");
var PARAMETER = new RegExp(String.raw`(?<![^\s"',({[])(?:--?|/)(?!-?(?:no|with|show|use|print|get|has|is|skip|require|reset|change|generate|include|allow)[-A-Z_])[\w-]{0,64}?${NAME2}(?:[:=][ \t]{0,8}|[ \t]{1,8}|["'][ \t]{0,8},[ \t]{0,8})`, "gi");
var FLAGS = [[/\bschtasks\b/i, /[ \t][-/]r?p(?:[ \t]{1,8}|:)/gi], [/\bsc(?:\.exe)?["']?[ \t]/i, /\bpassword=[ \t]{0,8}/gi], [/\b(?:certutil|signtool|ps(?:exec|kill|list|info|service|shutdown|loggedon)(?:64)?|winrs|wbadmin|bcp|osql)\b/i, /[ \t][-/](?:p|password)(?:[ \t]{1,8}|:)/gi], [/\b(?:nuget|choco)\b/i, /[ \t](?:setapikey[ \t]{1,8}|--?k(?:ey)?(?:=|[ \t]{1,8}))/gi], [/\bnetsh\b/i, /\bkey(?:Material)?=[ \t]{0,8}(?!["']?clear\b)/gi]];
var READER = String.raw`(?:ConvertTo-SecureString\b|[^|;\n]{1,1024}?(?:--password-stdin|--with-token|--passphrase-fd[ =]0|--(?:api-?key|token|secret)-stdin|--stdin|-passin[ \t]{1,8}stdin)\b)`;
var READS_INPUT = new RegExp(String.raw`\|\s{0,64}${READER}`, "gi");
var EACH = /(?:(?<=\n)["']@|"[^"\n]{1,4096}"|'[^'\n]{1,4096}'|(?<=\b(?:echo|Write-Output)[ \t]{1,8})[^\s"'|;]{1,4096})(?=[ \t)]{0,8}\|\s{0,8}(?:%|foreach(?:-object)?|Out-String|Select-Object)(?![\w-]))/gi;
var SECURE = /\bConvertTo-SecureString\b(?:[ \t]{1,8}-(?!k|se)[a-z]\w{0,32}(?::\$\w{1,8})?){0,8}(?::|[ \t]{1,8})/gi;
var CREDENTIAL = /\b(?:NetworkCredential|AuthenticationHeaderValue)["']?(?:\][ \t]{0,8}::new)?[ \t]{0,8}(?:-\w{1,32}[ \t]{1,8})?@?\(?[ \t]{0,8}[^,;\n]{1,256},\s{0,8}/gi;
var BASIC = /\b(?:GetBytes|ToBase64String)[ \t]{0,8}\([\s(]{0,16}/gi;
var BY_NAME = /(?:\bSetEnvironmentVariable|\.(?:Add|Set|SetRequestHeader|TryAddWithoutValidation))[ \t]{0,8}\(\s{0,8}["']([^"'\n]{1,128})["']\s{0,8},\s{0,8}/gi;
var ENTRY = new RegExp(String.raw`(?<![\w-])[\w-]{0,64}?${NAME2}["']?\]?[ \t]{0,8}\+?=(?!=)[ \t]{0,8}(?=["'@([$])`, "gi");
var IN_JSON = new RegExp(String.raw`${NAME2}(?:[\\\x60]{1,3}"|"")[ \t]{0,8}:[ \t]{0,8}(?:[\\\x60]{1,3}"|"")([^"\\\x60\n]{1,4096})`, "gi");
var SETS2 = /(?<![\w-])(?:setx|si|sv|sp|nv|ni|Set-(?:Item|Variable|ItemProperty|Content)|New-(?:Item|Variable|ItemProperty)|reg(?:\.exe)?[ \t]{1,8}add)(?:\.exe)?(?![\w-])([^;|\n]*)/gi;
var NET = /(?<![\w-])net1?(?:\.exe)?["']?[ \t]{1,8}(use|user)(?![\w-])([^;|\n]*)/gi;
var GIVEN2 = new RegExp(String.raw`(?:\b(?:login|mysql\w{0,8}|mariadb\w{0,8}|sshpass|sqlcmd|redis-cli|cqlsh|mongosh|7za?|zip|unzip|plink|pscp|putty|bcp|osql)(?:\.exe)?["']?[ \t][^\n;|]{0,512}?(?<=[ \t])-(?:pw?|a)[ \t]{0,4}["']?|(?<=[ \t])(?:-u|--user)[ \t=]{1,4}["']?[^\s:"';|]{1,128}:|\b(?:Bearer|Basic|Token)[ \t]{1,4}|\b(?:password|passwd|pwd|pass|token|secret|api_?key)=["']?|://[^\s:/@]{1,128}:)${VARIABLE}`, "gi");
var WORDS2 = /(?:"[^"]*"?|'[^']*'?|[^\s"'])+/g;
var ASSIGNED = new RegExp(String.raw`${VARIABLE}[ \t]{0,8}\+?=(?!=)\s{0,8}`, "gi");
var TEXT2 = /"[^"]*"|'[^']*'/y;
var ONE_VARIABLE = new RegExp(String.raw`("?)${VARIABLE}(?:\.\w{1,64}|\[\w{0,16}\]){0,4}\1(?=[\s;|)},]|$)`, "iy");
var NO_TEXT = /^\$(?:\{[\w:]{1,128}\}|\([^()"']{0,256}\)|[\w:]{1,128})$/;
var SCHEME = /^["'](?:Bearer|Basic|Token|Bot|ApiKey|SharedKey|Digest)[ \t]{1,4}/i;
var BARE = /[^\s;|&<>(){}\x60"',]+(?=[\s;|)},]|$)/y;
var GOES_ON = /[ \t]{0,64}(?:\+|-(?:f|join|c?replace|split)\b)|[^\s;|&<>)}\],]/iy;
var USER = /^(?![a-z]:[/\\])(?:\$\{[^}]{0,256}\}|\$\([^()]{0,256}\)|\$(?:env:)?\w{1,128}(?!\w)|[^\s:$"'/]){1,256}:(?!\/\/)/i;
var at = (re, t, from) => {
  re.lastIndex = from;
  return re.exec(t);
};
function powerShellSecrets(text, isSecret2) {
  const t = straight(text);
  const spans = [];
  let unclear = false;
  const given = /* @__PURE__ */ new Map();
  const give2 = (name, kind = "whole") => void (given.get(name.toLowerCase()) !== "whole" && given.set(name.toLowerCase(), kind));
  const add2 = (from, to) => void (from < to && spans.push({ from, to }));
  const statement = (from) => /^[^;\n|)]*/.exec(t.slice(from, from + 1024))[0];
  const take = (from, kind = "whole") => {
    const variable = at(ONE_VARIABLE, t, from);
    if (variable !== null) {
      give2(variable[2] ?? variable[3], kind === "pair" ? kind : "whole");
      if (at(GOES_ON, t, from + variable[0].length)?.[0].includes("+")) unclear ||= /["']/.test(statement(from));
      return;
    }
    const c = t[from] ?? "";
    if (c === "@" && /["']/.test(t[from + 1] ?? "")) unclear = true;
    else if (c === '"' || c === "'") {
      const quoted2 = at(TEXT2, t, from)?.[0];
      if (quoted2 === void 0) return void (unclear ||= kind !== "set" || /^.[^\s;|)]/.test(t.slice(from, from + 2)));
      const more = at(GOES_ON, t, from + quoted2.length) !== null;
      const skip = (kind === "pair" ? (USER.exec(quoted2.slice(1))?.[0].length ?? quoted2.length) + 1 : SCHEME.exec(quoted2)?.[0].length) ?? 1;
      const own2 = quoted2.slice(skip, -1);
      if (more && kind === "pair") unclear ||= /["']/.test(statement(from).replace(/^"\{0\}:\{1\}"|":"/g, ""));
      else if (c === '"' && NO_TEXT.test(own2)) variablesIn(own2).forEach((name) => give2(name));
      else if (own2 !== "*") add2(from + skip, from + quoted2.length - 1);
      if (more && kind !== "pair") unclear = true;
    } else if (c === "(" || c === "$" && t[from + 1] === "(" || c === "[") {
      const rest = t.slice(from, from + 300);
      unclear ||= /^\$\([^()]{0,256}\)[^\s;|)},\]]/.test(rest) || /^(?:[$(\s]{0,16}(?:\[[\w.[\]]{1,64}\][ \t]{0,8}(?=["'(]))?)[$(\s]{0,16}@?["']/.test(rest);
    } else if (kind === "whole") {
      const word = at(BARE, t, from)?.[0];
      if (word === void 0) unclear ||= /[^\s;|&<>(){},]/.test(c);
      else if (!/^(?:[-/]|\*$)/.test(word)) add2(from, from + word.length);
    } else if (kind === "set") unclear ||= /^[\w+=/.-]{0,256}\d[\w+=/.-]{0,256}[ \t]{0,8}(?:[;}\r\n]|$)/.test(t.slice(from, from + 530)) && !/^(?:[\d.]+(?![\w-])|[A-Za-z]+-)/.test(t.slice(from, from + 64));
  };
  const after2 = (m) => m.index + m[0].length;
  const isName = (word) => {
    const name = /^["']?(?:(?:env|variable):[\\/]?)?([\w.-]{1,128})["']?$/i.exec(word)?.[1];
    return name !== void 0 && (SECRET_NAME.test(name) || isSecret2(name));
  };
  const wordsOf2 = (m, args) => [...args.matchAll(WORDS2)].map((w) => ({ from: after2(m) - args.length + w.index, text: w[0] }));
  for (const re of [PARAMETER, SECURE, CREDENTIAL, ...FLAGS.filter(([program]) => program.test(t)).map(([, flag]) => flag)]) for (const m of t.matchAll(re)) take(after2(m));
  for (const m of t.matchAll(ENTRY)) take(after2(m), "set");
  for (const m of t.matchAll(BY_NAME)) if (isName(m[1])) take(after2(m));
  for (const m of t.matchAll(IN_JSON)) add2(after2(m) - m[1].length, after2(m));
  for (const m of t.matchAll(GIVEN2)) give2(m[1] ?? m[2]);
  if (/ToBase64String/i.test(t)) for (const m of t.matchAll(BASIC)) take(after2(m), "pair");
  if (new RegExp(READER, "i").test(t)) for (const m of t.matchAll(EACH)) {
    if (m[0].length > 2 && /(?:^|[;\n({=|]|\b(?:echo|Write-Output)[ \t])\s{0,8}$/i.test(t.slice(Math.max(0, m.index - 32), m.index))) take(m.index);
    else unclear = true;
  }
  for (const m of t.matchAll(SETS2)) {
    const words = wordsOf2(m, m[1]);
    const value = words.findIndex((w) => /^(?:-v(?:a\w{0,8})?:?|\/d)$/i.test(w.text));
    const name = words.findIndex((w) => isName(w.text));
    if (name < 0) continue;
    const word = value >= 0 ? words[value + 1] : /^reg/i.test(m[0]) ? void 0 : words.slice(name + 1).find((w) => !/^[-/]\w/.test(w.text));
    if (word) take(word.from);
  }
  for (const m of t.matchAll(NET)) {
    const words = wordsOf2(m, m[2]).filter((w) => !/^["']?[-/]/.test(w.text));
    for (const w of /^user$/i.test(m[1]) ? words.slice(1, 2) : words.filter((x) => !/^["']?(?:\\\\|[A-Za-z]:["']?$|\*$)/.test(x.text))) take(w.from);
  }
  for (const m of t.matchAll(READS_INPUT)) {
    const start = Math.max(...[";", "\n", "|", "{", "(", "="].map((c) => m.index === 0 ? -1 : t.lastIndexOf(c, m.index - 1))) + 1;
    const input = t.slice(start, m.index);
    const lead = /^\s*(?:(?:echo|write|Write-Output|Write-Host|printf)(?:[ \t]{1,8}-\w{1,32}){0,4}[ \t]{1,8})?/i.exec(input)[0];
    const own2 = input.slice(lead.length).trimEnd().replace(/\)+$/, "");
    if (own2.split('"').length % 2 === 0 || own2.split("'").length % 2 === 0 || own2.includes("`")) unclear = true;
    else if (/\w/.test(lead) ? (own2.match(WORDS2) ?? []).length !== 1 : /^["']/.test(own2) && !/^(?:"[^"]*"|'[^']*')$/.test(own2)) unclear = true;
    else if (/\w/.test(lead) || /^["'$[]/.test(own2)) take(start + lead.length);
  }
  const assigned = [...t.matchAll(ASSIGNED)].map((m) => ({ name: (m[1] ?? m[2]).toLowerCase(), from: after2(m) }));
  for (const a of assigned) {
    const found = spans.length;
    if (given.has(a.name)) take(a.from, given.get(a.name) === "pair" ? "pair" : "set");
    if (spans.length > found) unclear ||= [...t.matchAll(new RegExp(VARIABLE, "gi"))].some((m) => (m[1] ?? m[2]).toLowerCase() === a.name && (RUNS_TEXT.test(t.slice(Math.max(0, m.index - 100), m.index)) || /^\s{0,8}\|\s{0,8}(?:iex|Invoke-Expression|cmd|powershell|pwsh)\b/i.test(t.slice(after2(m), after2(m) + 40))));
  }
  return { spans, unclear };
}
var PRINTS_SECRETS = [/(?<![\w$:{.])(?:(?:env|variable):[\\/]?(?:[\w-]{0,128}[*?[]|(?![\w\\/-]))|[\w.\\]{0,64}\bEnvironment::)/i, /\bGet-PSDrive\b[^;\n]{0,256}?\b(?:Env|Variable)\b/i, /\bcmd(?:\.exe)?["']?\s[^\n;]{0,512}?(?:\/[ck]|[&(])[\s"'@]{0,8}set(?![\w-])(?![^"'&|;\n]{0,512}=)/i, /\b(?:Get)?EnvironmentVariables\b|\bWin32_Environment\b|\\Environment(?=["'\s;|)]|$)|\bGetNetworkCredential\b|\bConvertFrom-SecureString\b|\bSecureStringTo\w{1,64}\b/i, /\bGet-(?:AzAccessToken|LapsADPassword|AdmPwdPassword|StoredCredential)\b|\bms-Mcs-AdmPwd\b/i, /\bnetsh\b[^\n;|]{0,1024}?\bkey["']?\s{0,8}=\s{0,8}["']?clear\b/i, /\bDefaultPassword\b|\bWinlogon\b|\bConsoleHost_history\b|\bHistorySavePath\b/i, /\bgit(?:\.exe)?\b[^\n;|]{0,256}?\bcredential(?:-[\w-]{1,32})?["']?\s{1,8}(?:fill|get)\b/i, /\bmanage-bde\b[^\n;|]{0,256}?-protectors\b[^\n;|]{0,256}?-get\b|\bKeyProtector\b/i, /\b(?:powershell|pwsh)(?:-preview)?(?:\.exe)?\b[^\n;|]{0,1024}?[\s"',(][-/]e(?:c|n\w{0,20})?(?=[\s"',:)]|$)/im];
var NAMED2 = /(?<![\w$:{.])(?:env|variable):[\\/]?([\w-]{1,128})|\bGetEnvironmentVariable\s{0,8}\(\s{0,8}(?:["']([^"'\n]{0,128})["'])?|%(\w{1,128})%|!(\w{1,128})!/gi;
var GET_VARIABLE = /(?<![\w-])(?:Get-Variable|gv)(?![\w-])([^;|\n)]{0,512})/gi;
function printsSecrets(text, isSecret2) {
  const t = straight(text).replace(/\x60(?=\S)/g, "");
  if (PRINTS_SECRETS.some((re) => re.test(t))) return true;
  for (const m of t.matchAll(NAMED2)) {
    const name = m.slice(1).find((n) => n !== void 0);
    if (name === void 0 || isSecret2(name)) return true;
  }
  return [...t.matchAll(GET_VARIABLE)].some((m) => {
    const names = m[1].split(/[\s"',]+/).filter((w) => w !== "" && !w.startsWith("-"));
    return names.length === 0 || names.some((n) => /[*?[$(]/.test(n) || isSecret2(n));
  });
}
var READ_MAX = 1e6;
var LIST_READ_MAX = 2e5;
var MARKER = "[REDACTED]";
var CLOSERS = ["\u2000", "\u2001"];
var quoteOf = (c) => c === CLOSERS[0] ? '"' : c === CLOSERS[1] ? "'" : c;
var OPENS_AFTER = /(?:^|[\s=([{,:;|&<>$`+]|(?:^|[^\w])[rbfuRBFU]{1,2})$/;
var CLOSES_BEFORE = /^(?:[\s;|&)<>]|$|\$\w)/;
function closers(t) {
  const out = /* @__PURE__ */ new Map();
  let mark2 = null;
  let from = 0;
  for (let k = 0; k < t.length; k++) {
    const c = quoteOf(t[k]);
    if (c === "\n") mark2 = null;
    else if (c === "\\") k++;
    else if (c !== '"' && c !== "'") continue;
    else if (mark2 === null) {
      if (OPENS_AFTER.test(t.slice(Math.max(0, k - 3), k)) && !/[\s,;)\]}|&]/.test(t[k + 1] ?? " ")) {
        mark2 = c;
        from = k;
      }
    } else if (c === mark2) {
      mark2 = null;
      if (CLOSES_BEFORE.test(t.slice(k + 1, k + 3))) out.set(k, from + 1);
    }
  }
  return out;
}
var NAME_ENDS = /(?:token|secret|key|passw(?:or)?d|passphrase|passcode|pass|pwd|pswd|pw|auth\w{0,16}|cookie|by|as|requirepass|masterauth)[\w-]{0,64}\\?["']?[ \t]{0,8}[=:(]?[ \t]{0,8}$/i;
function hideClosed(t) {
  if (!/[=:( \t]["']/.test(t) || /[\u2000\u2001]/.test(t)) return t;
  let out = "";
  let done = 0;
  for (const [k, after2] of closers(t)) {
    if (!/[=:( \t]/.test(t[k - 1]) || !NAME_ENDS.test(t.slice(Math.max(after2, k - 160), k))) continue;
    if (/[=:( \t]$/.test(t.slice(0, after2 - 1)) && NAME_ENDS.test(t.slice(Math.max(0, after2 - 161), after2 - 1))) continue;
    out += t.slice(done, k) + CLOSERS[t[k] === '"' ? 0 : 1];
    done = k + 1;
  }
  return done === 0 ? t : out + t.slice(done);
}
var ENDS = /* @__PURE__ */ new Set([" ", "	", "\r", "\n", ";", "|", "&", "<", ">", ")"]);
var AFTER_QUOTE = /* @__PURE__ */ new Set([void 0, " ", "	", "\r", "\n", ";", "|", "&", ")", ",", "]", "}", '"', "'", "`", "\\"]);
var Reader = class {
  constructor(t) {
    this.t = t;
  }
  t;
  left = READ_MAX;
  isCut = false;
  doubles = null;
  closed = null;
  stop(i) {
    if (this.left > 0) return this.t.length;
    this.isCut = true;
    return i;
  }
  closes(at2) {
    this.closed ??= closers(this.t);
    return this.closed.has(at2);
  }
  inDouble(at2) {
    if (this.doubles === null) {
      const { t } = this;
      this.doubles = new Uint8Array(t.length);
      let open = false;
      for (let k = 0; k < t.length; k++) {
        if (t[k] === '"') open = !open;
        this.doubles[k] = open ? 1 : 0;
        if (t[k] === "\\" && k + 1 < t.length) this.doubles[++k] = open ? 1 : 0;
      }
    }
    return this.doubles[at2] === 1;
  }
  closing(i, mark2) {
    const stop = this.stop(i);
    for (let k = i + mark2.length; k < stop; k++) {
      if (this.t.startsWith(mark2, k)) return k + mark2.length;
      if (mark2 === '"' && this.t[k] === "\\") k++;
    }
    this.left -= stop - i;
    return -1;
  }
  wordEnd(i) {
    const { t } = this;
    const stop = this.stop(i);
    let k = i;
    let unclosed = false;
    while (k < stop) {
      const c = t[k];
      if (ENDS.has(c)) return { to: k, last: false };
      if (c === CLOSERS[0] || c === CLOSERS[1]) return { to: k, last: true };
      if (c === "\\") {
        const next = t[k + 1];
        if (next === "\n" || t.startsWith("\r\n", k + 1)) {
          k += next === "\n" ? 2 : 3;
          continue;
        }
        if (next === '"' && this.inDouble(k)) {
          if (k > i && AFTER_QUOTE.has(t[k + 2]) && !t.startsWith('\\"', k + 2)) return { to: k, last: true };
          const end = this.closing(k, '\\"');
          k = end < 0 ? k + 2 : end;
          continue;
        }
        k += next === "\\" && /[;|&<>)]/.test(t[k + 2] ?? "") && this.inDouble(k) ? 3 : 2;
        continue;
      }
      if (c === '"' || c === "'") {
        const next = t[k + 1];
        const empty = next === c;
        const value = k > i && (/[=:$/%]/.test(t[k - 1]) || /^-{1,2}[\w-]{0,40}$/.test(t.slice(i, Math.min(k, i + 48))));
        if (!empty && (k === i ? next === void 0 || next === "\n" || this.closes(k) : AFTER_QUOTE.has(next) && next !== "\\" && (!value || this.closes(k)))) return { to: k, last: true };
        const end = this.closing(k, c);
        if (end < 0) {
          const line = t.indexOf("\n", k);
          return { to: line < 0 || line > stop ? stop : line, last: true };
        }
        if (k > i && !empty && !value && /[;|&\n]/.test(t.slice(k, end))) {
          this.left -= end - k;
          return { to: k, last: true };
        }
        k = end;
      } else if (c === "`" || c === "$" && t[k + 1] === "(") {
        if (c === "`" && k > i && !/[=:"]/.test(t[k - 1]) && !COMMAND.test(t.slice(k, k + 1200))) return { to: k, last: true };
        const end = c === "`" ? this.closing(k, c) : unclosed ? -1 : bracketEnd(t, k + 1, stop);
        if (end > 0 && end <= stop) k = end;
        else if (c === "`") return { to: k, last: true };
        else {
          if (!unclosed) this.left -= (t.indexOf("\n", k) + 1 || stop) - k;
          k += 2;
          unclosed = true;
        }
      } else k++;
    }
    return { to: Math.min(k, stop), last: k >= t.length };
  }
};
function bracketEnd(t, i, stop) {
  let open = 0;
  for (let k = i; k < stop; k++) {
    if (t[k] === "(") open++;
    else if (t[k] === ")" && --open === 0) return k + 1;
    else if (t[k] === "\n") break;
  }
  return -1;
}
function skipSpace(t, i) {
  for (; ; ) {
    if (t[i] === " " || t[i] === "	") i++;
    else if (t[i] === "\\" && t[i + 1] === "\n") i += 2;
    else if (t[i] === "\\" && t.startsWith("\r\n", i + 1)) i += 3;
    else return i;
  }
}
function readCommand(reader, i) {
  const { t } = reader;
  const out = { words: [], fed: [], until: null, end: i };
  const stop = reader.stop(i);
  let k = i;
  let ended = false;
  const next = () => {
    k = skipSpace(t, k);
    const { to, last } = reader.wordEnd(k);
    const word = to > k ? { from: k, to, raw: t.slice(k, to) } : null;
    ended = last || word === null;
    k = to;
    return word;
  };
  while (!ended) {
    k = skipSpace(t, k);
    if (k >= stop) break;
    if (t[k] === "<" || t[k] === ">" || t[k] === "&" && t[k + 1] === ">") {
      const from = k;
      while (k < stop && "<>&|-".includes(t[k]) && k - from < 3) k++;
      const op = t.slice(from, k);
      const word2 = next();
      if (word2 === null) break;
      const written = op.startsWith("<<") && op !== "<<<" ? word2.raw.indexOf("\\n") + 2 : 1;
      if (op === "<<<") out.fed.push(word2);
      else if (written > 1) out.fed.push({ from: word2.from + written, to: word2.to, raw: word2.raw.slice(written) });
      else if (op.startsWith("<<")) out.until = word2.raw.replace(/["'\\]/g, "");
      continue;
    }
    const word = next();
    if (word && !(/^\d$/.test(word.raw) && (t[word.to] === ">" || t[word.to] === "<"))) out.words.push(word);
  }
  out.end = k;
  reader.left -= k - i;
  return out;
}
var plain = (w) => w === void 0 ? "" : w.raw.replace(/^\\?["']|\\?["']$/g, "");
var isFlag = (w) => plain(w).startsWith("-");
var isValue = (w) => w !== void 0 && !w.raw.startsWith("-");
var others = (words, after2) => words.slice(after2 === void 0 ? 0 : words.findIndex((w) => plain(w) === after2) + 1 || words.length).filter((w) => !isFlag(w));
var SETS_SECRET = /(?:password|passwd|passphrase|secret|secret_?(?:access_?)?key|token|api_?key|authtoken|_auth)$/i;
var named = (words, take) => {
  if (words.some((w) => /^(?:set|config|--arg)$/.test(plain(w)))) words.forEach((w, i) => SETS_SECRET.test(plain(w)) && !isFlag(w) && isValue(words[i + 1]) && take.value(words[i + 1]));
};
var settings = (words, take) => {
  if (words.slice(0, 3).some((w) => /^secrets?:?/.test(plain(w)))) {
    for (const w of others(words, "set")) if (plain(w).includes("=")) take.pair(w, "=");
  }
};
var isSecret = (words) => words.slice(0, 4).some((w) => /^secrets?$/.test(plain(w)));
var MYSQL = { near: "p" };
var MONGO = { secret: "p" };
var LDAP = { secret: "w", joined: "xvnWZAc" };
var ZIP = { secret: "P", joined: "*" };
var RAR = { near: "p", joined: "h" };
var REDIS = { next: "a", words: ["requirepass", "masterauth"], more: (words, take) => {
  const at2 = words.findIndex((w) => /^auth$/i.test(plain(w)));
  if (at2 >= 0) take.value(words.slice(at2 + 1).filter((w) => !isFlag(w)).pop());
} };
var MSSQL = { secret: "P" };
var CURL = { pair: "uUE", joined: "sSfkLvgGIjNOJRZ0123456#ailnpq", words: ["--oauth2-bearer"], pairs: ["--user", "--proxy-user", "--cert", "--proxy-cert"], more: (words, take) => {
  words.forEach((w, i) => {
    const m = /^(-[sSfkLvgGIjNOJRZ#ailnpq0-6]{0,16}b|--cookie(?:=|$))/.exec(w.raw);
    if (!m) return;
    const rest = w.raw.slice(m[1].length);
    if (rest === "" && plain(words[i + 1]).includes("=")) take.value(words[i + 1]);
    else if (rest.includes("=")) take.value(w, m[1].length);
  });
} };
var HTTPIE = { pair: "a", pairs: ["--auth"] };
var ORACLE = { more: (words, take) => {
  for (const w of words) {
    const m = /^["']?(?:userid=)?[\w$#]{1,128}\//i.exec(w.raw);
    if (m && !isFlag(w)) return take.pair(w, "/", 0, "@");
  }
} };
var LAST_OF = (after2, from) => ({ more: (words, take) => {
  const at2 = words.findIndex((w) => after2.includes(plain(w)));
  if (at2 >= 0) take.value(others(words.slice(at2 + 1))[from]);
} });
var HTPASSWD = { more: (words, take) => void (words.some((w) => /^-[A-Za-z0-9]{0,8}b/.test(plain(w))) && take.value(others(words).pop())) };
var SECRETS_SET = { more: settings };
var PDF = { words: ["-upw", "-opw"] };
var PROGRAMS = /* @__PURE__ */ new Map();
var add = (names, program) => names.split(" ").forEach((n) => PROGRAMS.set(n, program));
add("sshpass", { secret: "p", first: { takes: "fdP" } });
add("plink pscp psftp putty nodetool kadmin", { words: ["-pw"] });
add("xfreerdp xfreerdp3 wfreerdp", { more: (words, take) => words.forEach((w) => /^\/p:/.test(w.raw) && take.value(w, 3)) });
add("rdesktop evil-winrm crackmapexec netexec nxc smbmap beeline psexec mydumper myloader ncftpput ncftpget mycli influx cqlsh cypher-shell hdbsql", { secret: "p" });
add("smbclient rpcclient winexe", { pair: "U", between: "%", pairs: ["--user"] });
add("lftp", { pair: "u", between: "," });
add("useradd usermod", { secret: "p" });
add("nmcli", { words: ["password"] });
add("wpa_passphrase", { more: (words, take) => take.value(others(words)[1]) });
add("net", { more: (words, take) => void (plain(words[0]).toLowerCase() === "user" && !plain(words[2]).startsWith("/") && take.value(words[2])) });
add("vault", { more: (words, take) => void (plain(words[0]) === "login" && !plain(others(words)[1]).includes("=") && take.value(others(words)[1])) });
add("doctl", { next: "t" });
add("ngrok", LAST_OF(["authtoken", "add-authtoken"], 0));
add("snyk", LAST_OF(["auth"], 0));
add("twine", { secret: "p" });
add("cargo", { more: (words, take) => void (plain(words[0]) === "login" && take.value(others(words, "login").pop())) });
add("mc", LAST_OF(["set", "add"], 3));
var KEYCHAIN = [[/^add-(?:generic|internet)-password$/, { secret: "w" }], [/^(?:unlock|create)-keychain$/, { secret: "p" }], [/^set-keychain-password$/, { secret: "op" }], [/^set-key-partition-list$/, { secret: "k" }], [/^import$/, { secret: "P" }]];
add("security", { more: (words, take) => KEYCHAIN.forEach(([kind, program]) => kind.test(plain(words[0])) && look(program, words, take)) });
add("mysql mysqldump mysqladmin mysqlimport mysqlcheck mysqlshow mysqlpump mysqlslap mysqlsh mysqlbinlog mariadb mariadb-dump mariadb-admin mariadb-import mariadb-check mariadb-show mariadb-backup mariabackup xtrabackup mytop", MYSQL);
add("mongo mongosh mongodump mongorestore mongoexport mongoimport mongostat mongotop mongofiles", MONGO);
add("redis-cli valkey-cli keydb-cli redis-benchmark valkey-benchmark", REDIS);
add("sqlcmd osql bcp mssql-cli tsql", MSSQL);
add("sqlplus sqlldr expdp impdp rman", ORACLE);
add("db2", { words: ["using"] });
add("neo4j-admin", LAST_OF(["set-initial-password"], 0));
add("rabbitmqctl", LAST_OF(["add_user", "change_password", "authenticate_user"], 1));
add("rabbitmqadmin", { secret: "p" });
add("mosquitto_pub mosquitto_sub mosquitto_rr ipmitool", { secret: "P" });
add("htpasswd mosquitto_passwd", HTPASSWD);
add("snmpget snmpwalk snmpset snmpbulkwalk", { secret: "AXc" });
add("curl", CURL);
add("http https xh xhs", HTTPIE);
add("ab", { pair: "AP" });
add("hey", { pair: "a" });
add("zip unzip zipcloak zipnote", ZIP);
add("7z 7za 7zr 7zz p7zip", { near: "p" });
add("rar unrar", RAR);
add("ldapsearch ldapadd ldapmodify ldapdelete ldapwhoami ldapcompare ldapmodrdn ldapexop", LDAP);
add("ldappasswd", { ...LDAP, secret: "wsa" });
add("ssh-keygen", { secret: "NP" });
add("openssl", { more: (words, take) => {
  const kind = plain(words[0]);
  words.forEach((w, i) => {
    if (/^["']?pass:/.test(w.raw)) take.pair(w);
    if (/^-(?:k|K)$/.test(w.raw) && kind !== "s_client" || w.raw === "-hmac") take.value(words[i + 1]);
    if (/^["']?(?:hex)?key:/.test(w.raw)) take.pair(w);
  });
  if (kind === "passwd") take.value(others(words)[1]);
} });
add("apksigner", { more: (words, take) => words.forEach((w) => /^["']?pass:/.test(w.raw) && take.pair(w)) });
add("pdftotext pdftoppm pdfinfo pdfimages pdftocairo pdftohtml", PDF);
add("pdftk", { words: ["input_pw", "user_pw", "owner_pw"] });
add("ansible-vault", LAST_OF(["encrypt_string"], 0));
add("aws", { words: ["--secret-string", "--secret-binary"], more: (words, take) => {
  named(words, take);
  if (words.some((w) => plain(w) === "SecureString")) words.forEach((w, i) => plain(w) === "--value" && take.value(words[i + 1]));
} });
add("az", { more: (words, take) => void (words.slice(0, 3).some((w) => plain(w) === "secret") && words.forEach((w, i) => plain(w) === "--value" && take.value(words[i + 1]))) });
add("git npm pnpm yarn jq pip poetry composer", { more: named });
add("gh glab", { more: (words, take) => void (isSecret(words) && words.forEach((w, i) => /^(?:-b|--body|-v|--value)$/.test(plain(w)) && take.value(words[i + 1]))) });
add("fly flyctl supabase", SECRETS_SET);
add("kubectl oc", { more: (words, take) => words.forEach((w) => /^["']?--from-literal=/.test(w.raw) && take.pair(w, "=", w.raw.indexOf("=") + 1)) });
var NO_LOGIN = new Set("ssh scp sftp mosh telnet nc ncat nmap echo printf grep rg git cat mkdir tmux screen run exec compose start build up create".split(" "));
var LOGINS = new Set("docker podman buildah skopeo nerdctl helm oras crane az oc cf".split(" "));
var escape = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
var NAME3 = new RegExp(String.raw`(?<![\w.-])(${[...PROGRAMS.keys()].sort((a, b) => b.length - a.length).map(escape).join("|")})(?:\.exe)?(?=["']?(?:[ \t<]|\\\r?\n))`, "g");
var LOGIN = /(?<![\w.-])([\w.-]{1,64})(?=(?:[ \t]{1,8}[\w.:/=@-]{1,64}){0,2}[ \t]{1,8}login(?:[ \t]|\\\r?\n))/g;
var LONG = /(?<![\w-])(?:--?(?:(?:src|dest|new)?(?:store|key)pass|pw|pass|password|passwd|passphrase|passcode|token|secret|api-?key|access-?key|requirepass|masterauth)|--auth-?key|--(?!no-|with-|show-|use-|print-|get-)[A-Za-z][\w.-]{0,48}?[-._](?:pw|pass|password|passwd|passphrase|passcode|token|secret|api-?key|access-?key|secret-?key|auth-?key|account-?key))(?:=|(?=[ \t]|\\\r?\n))/gi;
var LONG_WORD = new RegExp(`^${LONG.source}`, "i");
var USER2 = /(?<![\w-])(?:-u|--user)(?=[ \t])/g;
var FEEDS = /(?<![\w.-])(echo|printf|yes|cat|sudo|doas|chpasswd|passwd|docker|podman|cryptsetup|gh|glab|helm|oras|gpg2?|openssl|kinit|npx|wrangler|ssh|kubectl)(?=[ \t]|\\\r?\n)/g;
var READS = new Set("passwd smbpasswd cryptsetup kinit".split(" "));
var READS_FLAG = /^--?(?:(?:[\w-]{0,32}-)?(?:password|passphrase|pass|token|secret|pw)-(?:stdin|fd)|with-token)(?:=|$)/;
var READS_SECRET = /(?:^| )(?:secrets? (?:set|put|create|import|versions add)|env add|pass insert)(?: |$)/;
var WRAPPERS = new Set("sudo doas env time nohup command exec npx bunx".split(" "));
var ELSEWHERE = new Set("ssh docker docker-compose podman kubectl oc nsenter lxc".split(" "));
var base = (w) => plain(w).replace(/^.*[/\\]/, "");
function reads(words, depth = 0) {
  let i = 0;
  while (i < words.length && (WRAPPERS.has(base(words[i])) || /^\w{1,64}=/.test(plain(words[i])))) {
    const wrapper = base(words[i++]);
    const sudo = wrapper === "sudo" || wrapper === "doas";
    let asks = false;
    let root = false;
    while (isFlag(words[i])) {
      const flag = plain(words[i++]);
      if (!sudo) continue;
      root ||= /^(?:-[A-Za-z]{0,8}[is]|--login|--shell)$/.test(flag);
      asks ||= /^(?:-[A-Za-z]{0,8}S|--stdin$)/.test(flag);
      if (/^-[A-Za-z]{0,8}[ugpCThDR]$/.test(flag)) i++;
    }
    if (asks) {
      const then = reads(words.slice(i), depth);
      const left = words.slice(i);
      const at2 = left.findIndex((w) => /^(?:(?:ba|z|da|k|mk|a|fi)?sh|su)$/.test(base(w)));
      const shell = left.length === 0 ? root : at2 >= 0 && left.slice(at2 + 1).every((w) => /^-(?:[a-z]{0,8}[abd-z])?$/.test(plain(w)));
      return { first: "whole", rest: then?.first ?? null, runs: then === null, shell };
    }
  }
  const program = base(words[i]);
  if (program === "chpasswd") return { first: "pair", rest: "pair", runs: false };
  if (READS.has(program)) return { first: "whole", rest: "whole", runs: false };
  const rest = words.slice(i, i + 64);
  if (ELSEWHERE.has(program) && depth < 3) {
    for (let k = 1; k < rest.length; k++) {
      const inner = plain(rest[k]).split(/[;|&\n]/, 1)[0].trim().split(/\s+/);
      const name = inner[0].replace(/^.*\//, "");
      if (name !== "sudo" && name !== "doas" && name !== "chpasswd" && !READS.has(name)) continue;
      const found = reads(inner.length > 1 ? inner.map((raw) => ({ from: 0, to: 0, raw })) : rest.slice(k), depth + 1);
      if (found) return found;
    }
  }
  const texts = words.slice(i).map(plain);
  const secret = texts.some((w) => READS_FLAG.test(w)) || READS_SECRET.test(texts.slice(0, 6).join(" ")) || texts.some((w, k) => w === "stdin" && /^-pass/.test(texts[k - 1] ?? "")) || (program === "htpasswd" || program === "mosquitto_passwd") && texts.some((w) => /^-[A-Za-z]{0,8}i/.test(w));
  return secret ? { first: "whole", rest: null, runs: false } : null;
}
function linesIn(w) {
  const open = /^\$?["']/.exec(w.raw)?.[0].length ?? 0;
  if (!/\\n|\n/.test(w.raw)) return [[open === 2 ? { ...w, from: w.from + 1, raw: w.raw.slice(1) } : w]];
  const close = open > 0 && /["']$/.test(w.raw) ? 1 : 0;
  const out = [];
  let from = open;
  for (const m of w.raw.matchAll(/(?:\\r)?\\{1,2}n|\r?\n|["']?$/g)) {
    const to = Math.max(from, m[0] === "" || /["']/.test(m[0]) ? w.raw.length - close : m.index);
    out.push(to > from ? [{ from: w.from + from, to: w.from + to, raw: w.raw.slice(from, to) }] : []);
    from = m.index + m[0].length;
    if (from >= w.raw.length) break;
  }
  return out;
}
function printed(name, words) {
  if (name === "printf") {
    const format = words[0] ? linesIn(words[0]) : [];
    const values = words.slice(1);
    if (!words[0]?.raw.includes("%")) return format;
    const text = (l) => l[0]?.raw ?? "";
    const lines2 = [];
    for (let k = 0; k < format.length; k++) {
      const takes = text(format[k]).split("%").length - 1;
      lines2.push(takes === 0 ? format[k] : values.splice(0, takes));
    }
    if (format.length > 1) for (const w of values) lines2.push([w]);
    else lines2[0].push(...values);
    return lines2;
  }
  const lines = [[]];
  for (const w of words) {
    if (name === "echo" && /^-[neE]{1,3}$/.test(w.raw)) continue;
    const [head, ...more] = linesIn(w);
    lines[lines.length - 1].push(...head);
    lines.push(...more);
  }
  return lines;
}
function shortFlag(program, words, i, take) {
  const { raw } = words[i];
  const start = /^\\?["']/.exec(raw)?.[0].length ?? 0;
  if (raw[start] !== "-" || raw[start + 1] === "-") return;
  for (let k = start + 1; k < raw.length; k++) {
    const c = raw[k];
    const pair = program.pair?.includes(c) ?? false;
    if (pair || program.secret?.includes(c) || program.near?.includes(c) || program.next?.includes(c)) {
      const skip = raw[k + 1] === "=" ? k + 2 : k + 1;
      const alone = skip >= raw.length || /^\\?["']$/.test(raw.slice(skip));
      if (alone ? program.near?.includes(c) || !isValue(words[i + 1]) : program.next?.includes(c)) return;
      if (pair) take.pair(alone ? words[i + 1] : words[i], program.between, alone ? 0 : skip);
      else take.value(alone ? words[i + 1] : words[i], alone ? 0 : skip);
      return;
    }
    if (!/[A-Za-z0-9#]/.test(c) || !(program.joined === "*" || program.joined?.includes(c))) return;
  }
}
function look(program, words, take) {
  for (let i = 0; i < words.length; i++) {
    const word = plain(words[i]);
    if (program.first && !word.startsWith("-")) return;
    shortFlag(program, words, i, take);
    if (program.first && word.length === 2 && (program.first.takes + (program.secret ?? "")).includes(word[1])) i++;
    else if (program.words?.includes(word) && isValue(words[i + 1])) take.value(words[i + 1]);
    else if (program.pairs) {
      const [name] = word.split("=", 1);
      if (!program.pairs.includes(name)) continue;
      if (name === word) take.pair(words[i + 1], program.between);
      else take.pair(words[i], program.between, words[i].raw.indexOf("=") + 1);
    }
  }
  program.more?.(words, take);
}
function lookLogin(words, take) {
  const at2 = words.findIndex((w) => plain(w) === "login");
  if (at2 < 1 || at2 > 3 || words.slice(0, at2).some((w) => NO_LOGIN.has(base(w)))) return;
  const sure = LOGINS.has(base(words[0]));
  look({ secret: "p" }, words.slice(at2 + 1), { ...take, value: (w, skip) => (sure || !/^\d{1,5}(?::\d{1,5})?$/.test(plain(w).slice(skip ?? 0))) && take.value(w, skip) });
}
var PROGRAM = String.raw`(?:[\w.~-]{0,64}/){0,8}[a-z]{2,32}[a-z_-]{0,32}\d{0,2}[ \t]`;
var BACKTICKS2 = String.raw`\x60${PROGRAM}[^\x60\n]{0,1024}\x60`;
var RUNS = String.raw`(?:\$\(${PROGRAM}[^\n)]{0,1024}\)|(?<=^|[=:,;"']|REDACTED\]|-[\w-]{1,40}[ \t]{0,8}|(?:requirepass|masterauth|\bby|password)[ \t]{1,8})${BACKTICKS2})`;
var COMMAND = new RegExp(`^(?:${RUNS}|${BACKTICKS2})`);
var LEFT_ALONE = new RegExp(String.raw`^\\?"?[^"\n]{0,1024}?${RUNS}`, "i");
function literals(raw) {
  if (raw.startsWith("'") || !/\$\(|`/.test(raw)) return [{ from: 0, to: raw.length }];
  const out = [];
  let from = 0;
  let quoted2 = false;
  let unclosed = false;
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (c === "\\") k++;
    else if (c === '"') quoted2 = !quoted2;
    else if (c === "'" && !quoted2) k = raw.indexOf("'", k + 1) < 0 ? raw.length : raw.indexOf("'", k + 1);
    else if (c === "`" || c === "$" && raw[k + 1] === "(") {
      const end = c === "`" ? raw.indexOf("`", k + 1) + 1 : unclosed ? -1 : bracketEnd(raw, k + 1, raw.length);
      if (c === "$" && end < 0) unclosed = true;
      const inside = raw.slice(k, end);
      if (end <= 0 || !COMMAND.test(inside) || c === "`" && !/^$|[=:,;"']$|REDACTED\]$|\\\r?\n$/.test(raw.slice(Math.max(0, k - 9), k))) continue;
      out.push({ from, to: k });
      from = k + inside.length;
      k = from - 1;
    }
  }
  if (from < raw.length) out.push({ from, to: raw.length });
  return out;
}
var IS_VARIABLE = /^\$(?:[A-Za-z_]\w{0,127}|\d|\{\w{1,128}\})$/;
function taker(spans, asIs = false) {
  const push = (from, raw, text = asIs) => {
    const parts = text ? [{ from: 0, to: raw.length }] : literals(raw);
    for (const p of parts) {
      let part = raw.slice(p.from, p.to);
      let at2 = from + p.from;
      const open = /^\\?["']/.exec(part)?.[0].length ?? 0;
      const bare = part.slice(open).replace(/\\?["']$/, "");
      if (/^["']*$/.test(bare) || bare === MARKER || !text && !part.startsWith("'") && IS_VARIABLE.test(bare)) continue;
      if (parts.length > 1 || p.to - p.from < raw.length) {
        at2 += open;
        part = bare;
      }
      spans.push({ from: at2, to: at2 + part.length });
    }
  };
  const value = (w, skip = 0) => {
    if (w) push(w.from + skip, w.raw.slice(skip));
  };
  return { value, pair: (w, between = ":", skip = 0, until) => {
    if (!w) return;
    const quote = /^\\?["']/.exec(w.raw.slice(skip))?.[0] ?? "";
    const from = skip + quote.length;
    const text = asIs || quote.endsWith("'");
    const user = (text ? [{ from: 0, to: w.raw.length - from }] : literals(w.raw.slice(from))).find((p) => w.raw.slice(from + p.from, from + p.to).includes(between));
    if (!user) return;
    const at2 = w.raw.indexOf(between, from + user.from);
    let to = quote !== "" && w.raw.endsWith(quote) ? w.raw.length - quote.length : w.raw.length;
    if (until !== void 0 && w.raw.lastIndexOf(until) > at2 + 1) to = w.raw.lastIndexOf(until);
    if (at2 + 1 >= to) {
      if (between === ":") push(w.from + from, w.raw.slice(from, at2), text);
    } else push(w.from + at2 + 1, w.raw.slice(at2 + 1, to), text);
  } };
}
function merged(spans) {
  const out = [];
  for (const s of spans.sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && s.from < last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}
function give(lines, input, take, name = "") {
  let kind = input.first;
  if (input.shell) {
    const all = lines[Symbol.iterator]();
    const [first, second] = [all.next(), all.next()];
    if (first.done || second.done) return;
    lines = [first.value];
  }
  for (const line of lines) {
    const text = line.map(plain).join(" ");
    if (kind === "whole" && !(input.runs && kind === input.first && /\s/.test(text.trim()))) for (const w of line) take.value(w);
    if (kind === "pair") {
      const k = line.findIndex((w) => w.raw.includes(":"));
      if (k >= 0) take.pair(line[k]);
      else if (name === "printf") take.value(line[line.length - 1]);
    }
    if (input.rest === null) return;
    kind = input.rest;
    input = { ...input, runs: false };
  }
}
function* document(reader, end, until) {
  const { t } = reader;
  const start = t.indexOf("\n", end) + 1;
  const stop = reader.stop(start);
  for (let line = start; line > 0 && line < stop; ) {
    const next = t.indexOf("\n", line);
    let to = next < 0 ? t.length : next;
    reader.left -= to - line + 1;
    line += /^\t*/.exec(t.slice(line, Math.min(to, line + 64)))[0].length;
    if (t[to - 1] === "\r") to--;
    const raw = t.slice(line, to);
    if (raw.trim() === until) return;
    yield raw.trim() === "" ? [] : [{ from: line, to, raw }];
    if (next < 0) return;
    line = next + 1;
  }
}
function fed(reader, name, at2, command, take) {
  const { t } = reader;
  const lines = () => command.until !== null ? document(reader, command.end, command.until) : command.fed.flatMap(linesIn);
  const given = command.fed.length > 0 || command.until !== null;
  if (given) {
    const input = reads([{ from: at2, to: at2 + name.length, raw: name }, ...command.words]);
    if (input) give(lines(), input, take);
  }
  const prints2 = name === "echo" || name === "printf" || name === "yes";
  if (!prints2 && !(name === "cat" && given)) return;
  let { end } = command;
  let first = true;
  const group = /^(?:[;\n][^|(){}]{0,512})?[ \t]{0,8}[)}][ \t]{0,8}(?=\|)/.exec(t.slice(end, end + 600));
  if (group) {
    end += group[0].length;
    first = /(?:^|[({])\s*$/.test(t.slice(Math.max(0, at2 - 64), at2));
  }
  for (let stage = 0; stage < 4 && t[end] === "|" && t[end + 1] !== "|"; stage++) {
    let from = end + (t[end + 1] === "&" ? 2 : 1);
    while (t[from] === "\n" || t[from] === " ") from++;
    const next = readCommand(reader, from);
    const input = reads(next.words);
    if (input) {
      if (first || input.rest !== null) give(prints2 ? printed(name, command.words) : lines(), first ? { ...input, shell: input.shell && !/^[;\n]/.test(group?.[0] ?? "") } : { first: input.rest, rest: input.rest, runs: false }, take, name);
      return;
    }
    if (next.end <= end) return;
    end = next.end;
  }
}
var PASS_WORD = String.raw`(?:[A-Za-z0-9_.-]{0,64}[_.-])?(?:db|root)?(?:pw|pass|pswd|passcode)`;
var NOT_PASS = String.raw`(?!\\?["']?(?:\[REDACTED|(?<!')\$[\w({]|<[\w -]{1,64}>|${RUNS}|(?:\d{1,5}|true|false|null|none|nil|undefined|yes|no|ok|fail|failed|pass|passed|await|new|self|this|pw|p|x)\b(?![-_.!@#%*])))`;
var UPPER_PW = /(?<![A-Za-z0-9_.-])[A-Z0-9_]{0,64}PW=/g;
var LOWER_PW = new RegExp(String.raw`(?<![\w.-])${PASS_WORD}=${NOT_PASS}`, "gi");
var NAME_RUNS = /(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,64}(?:token|secret|key|password|passwd|passphrase|pass|pwd|pw)[A-Za-z0-9_]{0,64}\\?["']?[ \t]{0,8}[=:][ \t]{0,8}(?=\\?"?[^\s"']{0,256}(?:\$\(|`)|\\?"[^"\n]{0,1024}(?:\$\(|`))/gi;
function commandSecrets(t) {
  const spans = [];
  const reader = new Reader(t);
  readSecrets(t, reader, taker(spans));
  return reader.isCut ? [{ from: 0, to: t.length }] : merged(spans);
}
function readSecrets(t, reader, take) {
  const read4 = /* @__PURE__ */ new Map();
  const from = (re, each) => {
    for (const m of t.matchAll(re)) {
      const name = m[1] ?? "";
      if (reader.isCut) return;
      if (read4.get(re.source + name)?.has(m.index)) continue;
      let at2 = m.index + m[0].length;
      if (t[at2] === '"' || t[at2] === "'") at2++;
      const command = readCommand(reader, at2);
      read4.set(re.source + name, new Set(command.words.map((w) => w.from)));
      each(name, command, m.index);
    }
  };
  const word = (at2) => {
    const { to } = reader.wordEnd(at2);
    reader.left -= to - at2;
    return { from: at2, to, raw: t.slice(at2, to) };
  };
  from(NAME3, (name, { words }) => look(PROGRAMS.get(name), words, take));
  if (t.includes("login")) from(LOGIN, (name, { words }, at2) => lookLogin([{ from: at2, to: at2 + name.length, raw: name }, ...words], take));
  from(FEEDS, (name, command, at2) => fed(reader, name, at2, command, take));
  for (const m of t.matchAll(LONG)) {
    if (reader.isCut) return;
    const equals = m[0].endsWith("=");
    const w = word(equals ? m.index + m[0].length : skipSpace(t, m.index + m[0].length));
    if (equals || isValue(w)) take.value(w);
  }
  for (const m of t.matchAll(USER2)) {
    if (reader.isCut) return;
    const w = word(skipSpace(t, m.index + m[0].length));
    if (/^\\?["']?[^\s:]{1,256}:./.test(w.raw)) take.pair(w);
  }
  for (const re of [UPPER_PW, LOWER_PW]) {
    for (const m of t.matchAll(re)) {
      if (reader.isCut) return;
      const w = word(m.index + m[0].length);
      const end = /,(?:[\w.-]{1,64}=|$)/.exec(w.raw)?.index ?? w.raw.length;
      if (re === UPPER_PW || !/[(){}[\]]/.test(w.raw)) take.value({ from: w.from, to: w.from + end, raw: w.raw.slice(0, end) });
    }
  }
  let looks = 100;
  if (/\$\(|`/.test(t)) for (const m of t.matchAll(NAME_RUNS)) {
    if (reader.isCut) return;
    const w = word(m.index + m[0].length);
    if (--looks < 0 || literals(w.raw).some((p) => p.to - p.from < w.raw.length) || LEFT_ALONE.test(t.slice(w.from, w.from + 2100))) take.value(w);
  }
}
function secretsInList(items) {
  if (!items.every((v) => typeof v === "string")) return [];
  const spans = [];
  const take = taker(spans, true);
  let at2 = 0;
  const words = items.map((raw) => {
    const w = { from: at2, to: at2 + raw.length, raw };
    at2 = w.to + 1;
    return w;
  });
  let left = LIST_READ_MAX;
  words.forEach((w, i) => {
    const program = PROGRAMS.get(base(w).replace(/\.exe$/, ""));
    if (program && (left -= words.length - i) > 0) look(program, words.slice(i + 1), take);
    if (LONG_WORD.exec(`${w.raw} `)?.[0] === w.raw && !w.raw.endsWith("=") && isValue(words[i + 1])) take.value(words[i + 1]);
  });
  lookLogin(words, take);
  if (left <= 0) return words.map((w) => w.raw === "" ? [] : [{ from: 0, to: w.raw.length }]);
  const found = merged(spans);
  let next = 0;
  return words.map((w) => {
    const own2 = [];
    for (; next < found.length && found[next].to <= w.to; next++) own2.push({ from: found[next].from - w.from, to: found[next].to - w.from });
    return own2;
  });
}
function secretsInArgs(program, args) {
  const at2 = program.length + 1;
  return commandSecrets(`${program} ${args}`).filter((s) => s.from >= at2).map((s) => ({ from: s.from - at2, to: s.to - at2 }));
}
var LOOPS = /\b(?:for|select)[ \t]{1,8}([A-Za-z_]\w{0,127})|\bread\b([^\n;|&]{0,256})/g;
var TEE = /(?<![\w.-])tee(?=[ \t]|\\\r?\n)/g;
var EDITORS = /(?<![\w.-])(?:g?sed|perl|ruby|[gmn]?awk)(?=[ \t]|\\\r?\n)/g;
var IN_PLACE = /^\\?["']?-(?:[a-zE0-9]{0,8}[iI]|-in-?place)/;
function writesIntoWildcard(t) {
  const loops = new Set([...t.matchAll(LOOPS)].flatMap((m) => m[1] ?? m[2].split(/\s+/)));
  const wild = (raw) => {
    if (raw.includes("{}")) return true;
    const open = raw.replace(/\\[^]|'[^']*'/g, "");
    if ([...open.matchAll(/\$\{?([A-Za-z_]\w{0,127})/g)].some((m) => loops.has(m[1]))) return true;
    return /[*?[]/.test(open.replace(/"[^"]*"/g, ""));
  };
  const reader = new Reader(t);
  for (let i = t.indexOf(">"); i >= 0; i = t.indexOf(">", i + 1)) {
    if (t[i - 1] === "=" || t[i - 1] === "-") continue;
    while (t[i + 1] === ">" || t[i + 1] === "|" || t[i + 1] === "&") i++;
    const at2 = skipSpace(t, i + 1);
    const { to } = reader.wordEnd(at2);
    reader.left -= to - at2;
    if (reader.left <= 0 || wild(t.slice(at2, to))) return true;
    i = Math.max(i, at2 - 1);
  }
  const after2 = (re, test) => {
    let read4 = /* @__PURE__ */ new Set();
    for (const m of t.matchAll(re)) {
      if (read4.has(m.index)) continue;
      const { words } = readCommand(reader, m.index + m[0].length);
      if (reader.left <= 0 || test(words)) return true;
      read4 = new Set(words.map((w) => w.from));
    }
    return false;
  };
  return after2(TEE, (words) => words.some((w) => wild(w.raw))) || after2(EDITORS, (words) => words.some((w) => IN_PLACE.test(w.raw)) && words.some((w) => wild(w.raw)));
}
var REDACTED3 = "[REDACTED]";
var DROPPED = "[REDACTED: sensitive file]";
var HIDDEN_HINT = "Put the secret in an environment variable that the program reads itself, and try again.";
var HIDDEN = `[REDACTED: this command is hidden, because a secret in it contains shell characters or cannot be told apart from the rest. ${HIDDEN_HINT}]`;
var MAX_ARG_STRING = 32 * 1024;
var MAX_ARGS_BYTES = 48 * 1024;
var SHRINK_STRING_LIMITS = [MAX_ARG_STRING, 4096, 256];
var MAX_RESULT_BYTES = 64 * 1024;
var MAX_NESTED_JSON = 64 * 1024;
var SENSITIVE_NAMES = [/^\.env/i, /\.env$/i, /^\.dev\.vars(?:\.|$)/i, /\.(pem|key|p12|pfx|jks|keystore|tfvars)$/i, /\.tfstate/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /credentials/i, /secret/i, /^[._]netrc$/i, /^\.(pgpass|npmrc|pypirc|git-credentials|vault-token|htpasswd|dockercfg)$/i, /_history$/i, /^environ$/];
var SENSITIVE_DIRS = /(^|\/)(\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|\.config\/(gh|gcloud|stackduke)|\.codex\/auth\.json[^/]{0,64})(\/|$)/i;
var GLOB_SAMPLES = [".env", ".env.local", ".dev.vars", "id_rsa", "credentials", "credentials.json", "secrets.yaml", "server.pem", "server.key", ".netrc", ".npmrc", ".git-credentials"];
var ORDINARY_NAMES = ["README.md", "package.json", "index.ts", "index.html", "main.py", "app.js", "server.js", "style.css", "config.yaml", "notes.txt", "data.csv", "run.sh", "Makefile", "src", "docs", "test", "build", ".gitignore", ".github"];
var SECRET_FOLDERS = [".ssh", ".aws", ".gnupg", ".docker", ".kube", ".azure", ".codex"];
var STRONG_NAMES = [/^\.env[\w.-]{0,64}$/i, /^\.dev\.vars(?:\.[\w.-]{0,64})?$/i, /^[\w.-]{0,200}\.(env|pem|key|p12|pfx|jks|keystore|tfvars|tfstate|tfstate\.backup)$/i, /^id_(rsa|dsa|ecdsa|ed25519)[\w.-]{0,64}$/i, /^[._]netrc$/i, /^\.(pgpass|npmrc|pypirc|git-credentials|vault-token|htpasswd|dockercfg)$/i, /^\.\w{1,32}_history$/i, /^(?:credentials?|secrets?)$/i];
var SEGMENT = 1;
var ANY = 2;
var ONE = 3;
var SECRET_WORD = /secret|credential/i;
var DATA_FILE = /^[\w.-]{1,200}\.(json|ya?ml|toml|txt|ini|xml|properties|conf|cfg|csv|plist|enc)$/i;
var strongName = (name) => STRONG_NAMES.some((r) => r.test(name)) || SECRET_WORD.test(name) && DATA_FILE.test(name);
var withoutCopy = (name) => name.slice(-300).replace(/(?:(?: - copy| copy)(?: \d{1,3}| \(\d{1,3}\))?| \(\d{1,3}\))(?=\.[A-Za-z0-9]{1,10}$|$)/i, "");
var COLOURS = /\u001b\[[0-9;:?]{0,32}[A-Za-z]|\u001b\]8;[^\u0007\u001b]{0,2048}(?:\u0007|\u001b\\)/g;
var CODES = /(?:\u001b[\]PX^_]|[\u009d\u0090\u0098\u009e\u009f])[^\u0007\u001b\u0090\u0098\u009b-\u009f]*(?:\u0007|\u001b\\|\u009c)|(?:\u001b\[|\u009b)[0-?]*[ -/]*([@-~])|\u001b[ -/]+[0-~]|\u001b[\]\^6-9DEHMNOZc\\]?/g;
var MOVES = /^[A-HSTadef`]$/;
var OVERSTRUCK = /[^\n\u0008]\u0008/gu;
var SILENT = /[\u0001-\u0008\u000e-\u001a\u007f]/g;
var HAS_CODES = /[\u0001-\u0008\u000e-\u001b\u007f\u0090\u0098\u009b-\u009f]/;
var WRITTEN_CODES = /(?:\\{1,2}(?:u001[bB]|x1[bB]|0?33|[eE])|\^\[)\[[0-9;:?]{0,32}([A-Za-z])/g;
var CLEAN = [CODES, OVERSTRUCK, SILENT];
var AS_IS = { codes: [], move: "" };
var IN_COLOUR = { codes: [COLOURS], move: "" };
var JOINED = { codes: CLEAN, move: "" };
var SHOWN = { codes: CLEAN, move: " " };
var SHOWN_WRITTEN = { codes: [WRITTEN_CODES], move: " ", after: SHOWN };
var APART = { codes: CLEAN, move: " ", other: " " };
var FORMS = [JOINED, SHOWN, APART, IN_COLOUR, { codes: [WRITTEN_CODES], move: "", after: JOINED }, SHOWN_WRITTEN, { codes: [WRITTEN_CODES], move: " ", other: " ", after: APART }];
var LINES = { codes: [...CLEAN, WRITTEN_CODES, /\r(?!\n)/g], move: "\n" };
var hasCodes = (s) => HAS_CODES.test(s) || s.search(WRITTEN_CODES) >= 0;
var inPlace = (code, letter, form) => code === "\r" || typeof letter === "string" && MOVES.test(letter) ? form.move : form.other ?? "";
function textIn(form, s) {
  if (form.after) s = textIn(form.after, s);
  for (const re of form.codes) s = s.replace(re, (code, letter) => inPlace(code, letter, form));
  return s;
}
function readings(s, forms = FORMS) {
  return hasCodes(s) || forms.includes(LINES) && s.includes("\r") ? [.../* @__PURE__ */ new Set([s, ...forms.map((f) => textIn(f, s))])] : [s];
}
var KEY_MARKER = "[REDACTED PRIVATE KEY]";
var NOWHERE = -1;
function replaced(r, parts) {
  if (parts.length === 0) return r;
  const text = [];
  const at2 = new Int32Array(r.text.length + parts.reduce((n2, p) => n2 + p.by.length, 0));
  let n = 0;
  let from = 0;
  for (const p of parts) {
    if (from < p.from) text.push(r.text.slice(from, p.from));
    while (from < p.from) at2[n++] = r.at[from++];
    if (p.by !== "") text.push(p.by);
    for (let i = 0; i < p.by.length; i++) at2[n++] = p.place;
    from = p.to;
  }
  text.push(r.text.slice(from));
  while (from < r.text.length) at2[n++] = r.at[from++];
  return { text: text.join(""), at: at2.subarray(0, n) };
}
function placedIn(form, whole, done) {
  let r = done.get(form);
  if (r) return r;
  r = form.after ? placedIn(form.after, whole, done) : whole;
  for (const re of form.codes) {
    const parts = [];
    const { text, at: at2 } = r;
    re.lastIndex = 0;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) parts.push({ from: m.index, to: re.lastIndex, by: inPlace(m[0], m[1], form), place: at2[m.index] });
    r = replaced(r, parts);
  }
  done.set(form, r);
  return r;
}
function hide(r, parts, gone) {
  let any = false;
  for (const { from, to, by } of parts) {
    let first = from;
    let last = to - 1;
    while (first <= last && r.at[first] === NOWHERE) first++;
    while (last >= first && r.at[last] === NOWHERE) last--;
    if (first > last) continue;
    for (let i = r.at[first]; i <= r.at[last]; i++) {
      if (gone[i] !== void 0) continue;
      gone[i] = by;
      any = true;
    }
  }
  return any;
}
function without(r, gone) {
  const out = [];
  for (let i = 0; i < r.text.length; ) {
    const from = i;
    const marker = gone[r.at[i]];
    while (i < r.text.length && gone[r.at[i]] === void 0 === (marker === void 0)) i++;
    out.push(marker ?? r.text.slice(from, i));
  }
  return out.join("");
}
var SHELL_SIGNS = /[\s;|&<>(){}\x60"']|[\\$]$/;
var IS_CODE = /^(?:[^\p{L}\p{N}"']+$|\x60(?:[A-Za-z]{1,16} )?(?:\$\{[^{}]*\})+\x60$|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\(|(?:string|number|boolean|unknown|any|str|int|bytes)\)|(?:Readonly)?(?:Map|Set|Record|Promise|Array|Partial)<|\((?:await$|[a-z]\w*[:),]|\)))/u;
var ANY_QUOTE = String.raw`(?:'\\{1,7}''|'"'"'|"""|'''|\\{0,7}["'])`;
var OPENING = new RegExp(String.raw`^[rbfuRBFULEN@$]{0,2}${ANY_QUOTE}`);
var CLOSING = new RegExp(String.raw`(?:${ANY_QUOTE}\)?$|\}+$(?<=^[^,]*))`);
var OR_ELSE = /^(\\?["']?\$\{\w+:?[-=])([^{}]*)\}\\?["']?$/;
var GOES_ON2 = /^(?:[^\s;|&<>()\x60"'\\]*\\(?!\\{0,6}["']|\\?[nrtu])|(?:\\{0,7}["']){1,6}(?:[^\s;|&<>(){}[\],:.@/$"'\\]|\\(?![\\"'nrtu])))/;
var OPENED = new RegExp(`${ANY_QUOTE}$`);
var CLOSED = new RegExp(`^${ANY_QUOTE}`);
var NO_VALUE2 = /(?:^|[^\w-])[A-Za-z_]\w{0,127}=[ \t]{1,8}["'\\$]{0,4}$/;
var SHELL_WORD = String.raw`(?:"[^"]*"|'[^']*'|\\[^]|[^\s"'\\<>])`;
var LEADS_ON = String.raw`(?:[\s"'\\$]|(?:(?:then|do|else|elif|if|while|until|!|time|coproc|exec|eval|command|builtin|nohup|sudo|doas|env|xargs)|(?:[\w.-]{0,64}\/){0,8}(?:source|\.|(?:ba|z|da|k|fi|a)?sh)(?:[ \t]-\w{1,8}){0,4}|[A-Za-z_]\w{0,127}=${SHELL_WORD}*|\d?[<>]{1,2}&?[ \t]{0,8}${SHELL_WORD}+)(?=\s))*$`;
var CAN_START = new RegExp(String.raw`(?:^|[\n\r;|&({\x60]|\)\s|(?:^|[^\w-])[A-Za-z_]\w{0,127}=[ \t]|[ \t]-[abefhiklnprtuvx]{0,6}c[ \t])${LEADS_ON}`);
var READS_BREAKS = /\$'|\beval\b|(?:^|[\s/|])(?:ba|z|da|k|fi|a)?sh\b/;
var FEEDS_SHELL = /\|\s*(?:\S{0,64}\/|env\s|sudo\s)?(?:ba|z|da|k|fi|a)?sh\b|(?:^|[\s/|])(?:ba|z|da|k|fi|a)?sh\s[^|;&\n]{0,200}</;
var FED = new RegExp(String.raw`(?:\b(?:echo|printf)|<<<)(?:[ \t]{1,8}-\w{1,8}){0,4}${LEADS_ON}`);
var WRITTEN_BREAK = /\\(?:[nr]|x0[ad]|0?1[25])/g;
var DOCUMENT = /(?<!<)<<(?!<)-?[ \t]{0,8}(?:'([^'\n]{1,64})'|"([^"\n]{1,64})"|\\?([A-Za-z_][\w.-]{0,63}))/y;
function quotesIn(text, dollar = false) {
  const at2 = new Array(text.length).fill("");
  const documents = [];
  let quote = "";
  let escapes = true;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    at2[i] = quote;
    const c = text[i];
    if (c === "\\" && escapes) at2[++i] = quote;
    else if (c === quote) [quote, escapes] = ["", true];
    else if (quote !== "") continue;
    else if (c === '"' || c === "'") [quote, escapes] = [c, c === '"' || dollar && text[i - 1] === "$"];
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === "#" && /^\s?$/.test(text[i - 1] ?? "")) while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    else if (c === "<") {
      DOCUMENT.lastIndex = i;
      const word = DOCUMENT.exec(text);
      if (!word) continue;
      documents.push(word[1] ?? word[2] ?? word[3]);
      i = DOCUMENT.lastIndex - 1;
    } else if (c === "\n") {
      for (let word = documents.shift(); word !== void 0; word = documents.shift()) {
        for (let ends = false; !ends; ) {
          if (i >= text.length) return { at: at2, open: true };
          const next = text.indexOf("\n", i + 1);
          const end = next < 0 ? text.length : next;
          ends = text.slice(i + 1, end).replace(/^\t+|\r$/g, "") === word;
          at2.fill("<", i + 1, end);
          i = end;
        }
      }
    }
  }
  return { at: at2, open: quote !== "" || depth > 0 || documents.length > 0 };
}
function shownCommand(text, gone, known, ahead) {
  const [breaks, feeds] = [READS_BREAKS.test(text), FEEDS_SHELL.test(text)];
  const { at: at2, open } = quotesIn(text);
  const out = [];
  let any = false;
  for (let i = 0; i < text.length; ) {
    const from = i;
    const kept = gone[i] === void 0;
    while (i < text.length && gone[i] === void 0 === kept) if (gone[i++] === HIDDEN) return HIDDEN;
    const part = text.slice(from, i);
    const [, front, own2] = !kept && OR_ELSE.exec(part) || [];
    const start = kept ? 0 : (front ?? OPENING.exec(part)?.[0] ?? "").length;
    const end = kept ? 0 : own2 !== void 0 ? start + own2.length : Math.max(start, part.length - (CLOSING.exec(part.slice(start))?.[0].length ?? 0));
    const sure = !kept && known.some((s) => s.from < i && s.to > from);
    if (start === end || !sure && /^["'\\]*\$\{\w+\}["'\\]*$/.test(part) || !sure && /^["'\\]*(?<!')\$\w+["'\\]*$/.test(part) && at2[from + part.indexOf("$")] !== "'") {
      out.push(part);
      continue;
    }
    const next = text.slice(from + end, from + end + 512);
    const [opened, closed] = [OPENED.exec(part.slice(0, start))?.[0], CLOSED.exec(next)?.[0]];
    if (!sure && start === 0 && /\s/.test(text[from - 1] ?? "") && SHELL_SIGNS.test(part) && IS_CODE.test(part)) {
      out.push(part);
      continue;
    }
    if (SHELL_SIGNS.test(part.slice(start, end)) || GOES_ON2.test(next) || closed !== void 0 && (opened ? closed !== opened : /^(?:(?:\\|'\\)+'|\\{2,}")/.test(closed))) return HIDDEN;
    const before = (ahead + text.slice(Math.max(0, from + start - 200), from + start)).slice(-200);
    if (CAN_START.test(breaks ? before.replace(WRITTEN_BREAK, "\n") : before) || feeds && FED.test(before)) return HIDDEN;
    any = true;
    out.push(part.slice(0, start), REDACTED3, part.slice(end));
  }
  return any && (open || quotesIn(text, true).at.join() !== at2.join()) ? HIDDEN : out.join("");
}
var PRINTED = /^(?:[^](?:\\{0,3}")?(?:[A-Za-z]{1,16} )?[$<]\((?:(?:[^()]|\([^()]*\))*\)(?:\\{0,3}")?|\s*[\w./-]+(?:\s[^)]*)?)|=(?:\\{0,3}")?\x60[^\x60]*\x60(?:\\{0,3}")?)$/;
var ONLY_PRINTED = /^[$<]\((?:[^()]|\([^()]*\))*\)(?=[\s;|&<>)]|$)/;
function valueInCommand(text, { from, to, by }, quotes) {
  const before = text.slice(Math.max(0, from - 200), from);
  const more = /(?:^|[\s;|&("'])[\w.=-]{1,190}=$/.test(before) && !/^,[\w.-]{1,64}=/.test(text.slice(to, to + 70));
  if (!quotes) {
    if (NO_VALUE2.test(before) || /[;|&]/.test(text[from]) || ONLY_PRINTED.test(text.slice(from, from + 1024))) return null;
    const word = /^(?:\\[^]|"(?:\\[^]|[^"\\])*"|'[^']*'|[^\s;|&<>()\\"'\x60])+/.exec(text.slice(from, more ? Math.max(to, from + 1024) : to))?.[0];
    if (word && word !== "$") to = from + word.length;
  } else if (more) to += /^[^\s;|&<>()\x60"'\\]*/.exec(text.slice(to, to + 1024))[0].length;
  if (to - from > 1 && text[to - 1] === "$" && text[to] === "(") to--;
  if (PRINTED.test(text.slice(from - 1, to))) return null;
  const scheme = /auth/i.test(before) ? /^\\{0,3}["']?[A-Za-z][\w-]{0,31}(?:\\?[ \t]){1,8}(?=[^\s]+$)/.exec(text.slice(from, to)) : null;
  return { from: from + (scheme?.[0].length ?? 0), to, by };
}
var GRAPH = /^[*|\\/_ ]{0,64}(?=diff -|--- )/;
var COMMIT = /^(?:[|\\/_ ]{0,64}\*[|\\/_ ]{0,64})?commit [0-9a-f]{7,64}\b/;
var DIFF_HEADER = /^(?:index |--- |\+\+\+ |new file |deleted file |old mode |new mode |similarity |dissimilarity |rename |copy |mode |={10,}$|Binary files )/;
var PATH_MAX = 4096;
var TEXT_PATH_MAX = 1024;
var PATH_WORDS = new Set("path paths pathname file files filename filenames filepath filepaths dir directory folder uri uris cwd root glob globs".split(" "));
var FOLDER_WORDS = new Set("dir directory folder cwd root glob globs".split(" "));
var TEXT_WORDS = new Set("description prompt query message messages title body text content contents question questions note notes comment comments subject summary instruction instructions reason plan string source pattern args arguments code data output".split(" "));
var lastWord = (key) => (key ?? "").slice(-64).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z]+/).filter(Boolean).pop() ?? "";
var ROOTED = /^(?:file:\/\/|~[^\s/\\]{0,64}[/\\]|\.{1,2}[/\\]|\$\{?\w{1,64}\}?[/\\]|%\w{1,64}%[/\\]|[A-Za-z]:[/\\]|\\\\[^\\\s]|\/(?![\s/*])[^/\n]{1,1024}\/)/;
var ROOT_COLON = /^(?:[A-Za-z]:|file:|\\\\\?\\[A-Za-z]:)/;
var COMMAND_KEYS = new Map([...["command", "cmd", "shellcommand", "cmdline", "commandline", "exec"].map((k) => [k, "argv"]), ...["commands", "script", "scripts", "bash", "shell", "sh"].map((k) => [k, "shell"]), ...["run", "code"].map((k) => [k, "code"])]);
var PROGRAM_KEYS = /* @__PURE__ */ new Set(["program", "executable"]);
var ARGS_KEYS = /* @__PURE__ */ new Set(["args", "arguments", "argv", "params", "parameters"]);
var kindOf = (key) => (key ?? "").replace(/[_-]/g, "").toLowerCase();
var PATH_KEYS = /* @__PURE__ */ new Set(["file_path", "filePath", "path", "paths", "notebook_path"]);
var CONTENT_KEY = /content|text|body|data|blob|source|string|patch|original|lines?$|value|preview|snippet|match|excerpt/i;
var SECRET_KEY = /token|secret|passw|passphrase|api[_-]?key|apikey|access[_-]?key|private[_-]?key|account[_-]?key|authorization|credential|^cookie$|^key$|^pwd$|^x-(?:[a-z0-9]{1,32}-){0,3}auth(?:entication)?(?:-key)?$|subscription-key$|^x-(?:functions|master)-key$|(?:^|_)(?:db|root)?pw$|signing[_-]?key/i;
var MAYBE_KEY = /(?:^|[_.-])(?:db|root)?pass$|^auth$|^jwt$|^bearer$|(?:^|[_-])cookies?$/i;
var MAYBE_LAST = /[a-z](?:Pass|Cookies?|Jwt)$/;
var ORDINARY = /^(?:\d{1,5}|true|false|null|none|nil|undefined|yes|no|on|off|ok|pass(?:ed)?|fail(?:ed)?|required|optional|enabled|disabled|default|auto|anonymous|public|private|basic|bearer|digest|ntlm|kerberos|negotiate|oauth(?:[ _-]?2(?:\.0)?)?|oidc|pkce|saml|sso|ldap|iam|mtls|jwt|api[ _-]?key|token|password|cookie|session|x|p|pw)$/i;
var PASSWORD_KEY = /passw|passphrase|^pwd$/i;
var SECRET_VAR = /token|secret|passw|passphrase|pwd|api_?key|access_?key|private_?key|account_?key|credential|_key$|^key$|_pass$|^pass$|auth(?!or)/i;
var NOT_SECRET_VAR = /^(?:OLD)?PWD$/;
var isSecretVariable = (name) => !NOT_SECRET_VAR.test(name) && SECRET_VAR.test(name);
var VAR_REF = /\$(?:env:)?\{?!?([A-Za-z_][A-Za-z0-9_]{0,127})/gi;
var LEADS = String.raw`(?:(?:(?:then|do|else|elif|if|while|until|!|\{)|[A-Za-z_]\w{0,127}=(?:"[^"\n]{0,512}"|'[^'\n]{0,512}'|[^\s"';&|]{0,512}))[ \t]{1,8}){0,16}`;
var WRAPPER = [String.raw`(?:sudo|doas|(?<!\b(?:docker|podman|kubectl)[ \t-][^\n;&|"']{0,256})exec|command|builtin|nohup|time|nice|xargs|watch|setsid|stdbuf|ionice)[ \t]{1,8}(?:-\S{1,16}[ \t]{1,8}(?:\d{1,6}[ \t]{1,8})?){0,4}`, String.raw`timeout[ \t]{1,8}(?:-\S{1,32}[ \t]{1,8}(?:(?:[A-Z]{1,8}|\d[\d.]{0,8}[smhd]?)[ \t]{1,8})?){0,4}\d[\d.]{0,8}[smhd]?[ \t]{1,8}`, String.raw`ssh(?:[ \t]{1,8}-[A-Za-z0-9]{1,16}(?:=\S{0,256})?(?:[ \t]{1,8}[^\s;&|"'-][^\s;&|"']{0,256})?){0,16}[ \t]{1,8}[^\s;&|"'-][^\s;&|"']{0,256}[ \t]{1,8}(?:--[ \t]{1,8})?["']?`].join("|");
var CMD_START = String.raw`(?:^|[;&|(\x60\n]|\$\(|\b(?:${WRAPPER})|-c[ \t]{1,8}["']?)[ \t]{0,8}${LEADS}(?:[^\s;&|"'\x60]{0,256}/)?`;
var CMD_END = String.raw`(?=[ \t]|$|[;&|)\x60\n"'])`;
var WORD = String.raw`(?:[^\s;&|"'$\x60]|\$(?!\()|\$\([^\n)]{0,256}\)|"[^"\n]{0,512}"|'[^'\n]{0,512}'|\x60[^\x60\n]{0,256}\x60){1,256}`;
var SWITCH = String.raw`-(?:[itdTPq]{1,6}|-(?:rm|init|detach|interactive|tty|stdin|privileged|no-deps|no-TTY|quiet|quiet-pull|build|service-ports|use-aliases|remove-orphans))(?=[ \t])`;
var FLAG = String.raw`(?:[ \t]{1,8}(?:${SWITCH}|(?!${SWITCH}|--[ \t])(?=-)${WORD}(?:[ \t]{1,8}(?!-)${WORD})?))`;
var IN_CONTAINER = String.raw`\b(?:(?:docker|podman)(?:(?:[ \t]{1,8}|-)compose|[ \t]{1,8}container)?|kubectl)${FLAG}{0,16}[ \t]{1,8}(?:exec|run)${FLAG}{0,32}[ \t]{1,8}(?!-)${WORD}(?:${FLAG}{0,8}[ \t]{1,8}--)?[ \t]{1,8}` + String.raw`(?:(?:sudo|doas|exec|command|nohup|time|nice)[ \t]{1,8}(?:-\S{1,16}[ \t]{1,8}){0,4}|[\w./-]{0,64}sh[ \t]{1,8}(?:-[A-Za-z]{1,16}[ \t]{1,8}){1,4})?["']?`;
var OPTIONS = String.raw`${FLAG}{0,16}`;
var prints = (...words) => new RegExp(String.raw`\b${words.join(String.raw`${OPTIONS}[ \t]{1,64}`)}`, "m");
var ENV_DUMP = [new RegExp(CMD_START + "(?:env|printenv)" + CMD_END, "m"), new RegExp(CMD_START + String.raw`(?:export(?:[ \t]{1,8}-p)?|set|declare[ \t]{1,8}-[A-Za-z]{0,6}[px][A-Za-z]{0,6}|typeset[ \t]{1,8}-[A-Za-z]{0,6}x)[ \t]{0,8}(?=$|[;&|)\x60\n"'])`, "m"), /\bprocess\.env\b|\bos\.(?:environ|getenv)\b|\bENV\[|%ENV\b|\$ENV\{|\bDeno\.env\b/, prints("gh", "auth", "token"), /\bgh[ \t]+auth[ \t]+status[^\n;&|]{0,64}(?:--show-token|-t\b)/, prints("aws", "configure", "(?:get|export-credentials)"), prints("aws", "sts", "(?:get-session-token|assume-role)"), prints("aws", "ecr", "get-login-password"), prints("aws", "secretsmanager", "(?:get-secret-value|batch-get-secret-value)"), prints("aws", "ssm", "get-parameters?"), prints("gcloud", "auth", "print-(?:access|identity)-token"), prints("gcloud", "auth", "application-default", "print-access-token"), prints("gcloud", "secrets", "versions", "access"), prints("az", "account", "get-access-token"), prints("kubectl", "get", String.raw`secrets?\b`), prints("kubectl", "config", String.raw`view[^\n;&|]{0,256}--raw`), prints("(?:terraform|tofu|terragrunt)", String.raw`output\b`), prints("(?<!-)(?:pass|gopass)", String.raw`show\b`), /\bsops\b[^\n;&|]{0,512}?[ \t](?:-d|--decrypt|decrypt)(?=[ \t"']|$)/m, prints("heroku", String.raw`(?:config|auth:token)\b`), prints("op", String.raw`(?:read|item[ \t]{1,8}get)\b`), prints("vault", String.raw`(?:read|kv[ \t]{1,8}get)\b`), prints("doppler", String.raw`secrets\b`), /\b(?:docker|podman)(?:[ \t]{1,8}|-)compose(?:[ \t]{1,8}--?[\w-]{1,64}(?:(?:=|[ \t]{1,8})[^\s;&|-][^\s;&|]{0,1024})?){0,16}[ \t]{1,8}(?:config|convert)(?![\w./-])(?![^\n;&|]{0,512}[ \t](?:-q|--(?:quiet|services|images|profiles|volumes|networks|models|hash))\b)/, prints("(?:docker|podman)", String.raw`(?:container[ \t]{1,8})?inspect\b`), new RegExp(IN_CONTAINER + String.raw`(?:(?:/[\w./-]{0,64})?printenv${CMD_END}|(?:/[\w./-]{0,64}bin/)?env["']?(?:[ \t]{1,8}(?:(?:-u|--unset)[ \t]{1,8}\w{1,128}|-\S{1,64}|\w{1,128}=(?:${WORD})?)){0,16}(?=["']?[ \t]{0,8}(?:$|[;&|)<>#\x60\n]|\d>)))`, "m"), /\b(?:docker|podman)\b[^\n;&|]{0,512}[ \t]--entrypoint(?:=|[ \t]{1,8})["']?(?:\/[\w./-]{0,64})?(?:env|printenv)(?=["' \t]|$)/m, /\bsecurity[ \t]+find-(?:generic|internet)-password/, /\bnpm[ \t]+token\b/];
var VALUE2 = String.raw`(\\"[^"]*?\\"|"[^"]*"|'[^']*'|"[^"\n]*|'[^'\n]*|[^\s"'&;,\\]+)`;
var VALUE_IN_COMMAND = String.raw`(\\"(?![^"\n]{0,1024}?${RUNS})[^"]*?\\"|"(?![^"\n]{0,1024}?${RUNS})[^"]*"|'[^']*'|"(?![^"\n]{0,1024}?${RUNS})[^"\n]*|'[^'\n]*|(?:(?!${RUNS})[^\s"'&;,\\])+)`;
var gives = (loose, strict) => String.raw`(\\?["']?[ \t]{0,8}(?:(?:${strict})(?=[^\s]|[ \t]{1,8}(?:\\?["']|(?=[^\s"',;(){}[\]]{0,256}\d)[^\s"',;(){}[\]]+(?:[\s,;)}\]]|$)))|${loose}\?=|={2,}(?=[^\s=])|=(?![=>]|~[ \t/])|:(?!:?=))[ \t]{0,8})`;
var SEP_UPPER = gives(String.raw`:?:=|\+=(?![ \t]{0,8}[\d.]+(?!\w))|`, "=>");
var SEP = gives("", "=>|:?:=");
var AUTH_HEADER = "(?:(?:Proxy-)?Authorization|X-(?:[A-Za-z0-9]{1,32}-){0,3}Auth(?:entication)?(?:-(?:Key|Token|Secret|Password))?|Ocp-Apim-Subscription-Key|X-(?:Functions|Master)-Key)";
var authHeader = (re) => new RegExp(re.source.replaceAll("AUTH_HEADER", AUTH_HEADER), re.flags);
var PASS_NAME = String.raw`(?:(?<![\w.-])|${AFTER_ESCAPE})(${PASS_WORD})`;
var SQL_QUOTED = String.raw`(?!\\?'\[REDACTED)(?![^'\n]{0,8}'[^'\n]{0,512}?${RUNS})(?:'\\''[^'\n]+'\\''|[NnEe]?\\?'[^'\n]+'|(?:\\?\$){2}[^$\n\\]+(?:\\?\$){2})`;
var SQL_VALUE = String.raw`(?:${SQL_QUOTED}|\\?"[^"\n]+")`;
var COMMANDS = "commands";
var TOKENS = ["sd_[0-9a-f]{64,}", "sk-[A-Za-z0-9_-]{16,}", "(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}", "whsec_[A-Za-z0-9+/=]{16,}", "gh[pousr]_[A-Za-z0-9]{20,}", "github_pat_[A-Za-z0-9_]{20,}", String.raw`gl(?:pat|oas|dt|rt|rtr|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat)-[\w-]{20,}(?:\.[\w-]{2,})*`, String.raw`GR1348941[\w-]{20,}`, "xox[a-ce-z]-[A-Za-z0-9-]{10,}", "xoxd-[A-Za-z0-9%+/=_-]{10,}", String.raw`xapp-\d{1,3}-[A-Za-z0-9-]{10,}`, "(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])", "AIza[0-9A-Za-z_-]{35,}", String.raw`ya29\.[A-Za-z0-9._-]{20,}`, "GOCSPX-[A-Za-z0-9_-]{20,}", "npm_[A-Za-z0-9]{36,}", "pypi-[A-Za-z0-9_-]{40,}", "(?:sbp|sb_secret)_[A-Za-z0-9_-]{20,}", String.raw`\bre_[A-Za-z0-9_]{24,}`, "re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}", "(?:hf|phx)_[A-Za-z0-9]{30,}", "lin_api_[A-Za-z0-9]{30,}", String.raw`SG\.[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{16,}`, "do[por]_v1_[A-Fa-f0-9]{32,}", String.raw`hv[sbr]\.[\w-]{20,}`, String.raw`dckr_[po]at_[\w-]{20,}`, "shp(?:at|ca|pa|ss)_[A-Za-z0-9]{24,}", "AT[AC]TT3[A-Za-z0-9_=-]{20,}", "ATBB[A-Za-z0-9]{28,}", "ntn_[A-Za-z0-9]{40,}", "secret_[A-Za-z0-9]{43}(?![A-Za-z0-9])", String.raw`dapi[0-9a-f]{32}(?:-\d{1,2})?(?![A-Za-z0-9])`, "sntry[a-z]_[A-Za-z0-9_+/=-]{20,}", "glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}", "glc_[A-Za-z0-9+/=]{32,}", String.raw`figd_[\w-]{20,}`, "gsk_[A-Za-z0-9]{40,}", "xai-[A-Za-z0-9]{40,}", "vc[piark]_[A-Za-z0-9]{24,}", "vercel_blob_rw_[A-Za-z0-9]{8,64}_[A-Za-z0-9]{20,}", String.raw`cf(?:k|ut|at|oat)_[\w.-]{40,}`, String.raw`\d{8,10}:AA[\w-]{33,}`];
var TOKEN = new RegExp(`${START}(?:${TOKENS.join("|")})`, "g");
var TOKEN_MASKS = [[/((?:AKIA|ASIA)[0-9A-Z]{16}[^\nA-Za-z0-9+/](?:[^\n]{0,80}[^\nA-Za-z0-9+/])?)(?![0-9a-f]{40}(?![A-Za-z0-9+/]))[A-Za-z0-9+/]{40}(?![A-Za-z0-9+/=])/g, `$1${REDACTED3}`], [TOKEN, REDACTED3], [/https:\/\/hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{10,}/g, REDACTED3], [/https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/[0-9]{1,32}\/[A-Za-z0-9_-]{16,}/gi, REDACTED3], jwts];
var HEADER_MASKS = [[authHeader(/((["'`])AUTH_HEADER[ \t]{0,8}:[ \t]{0,8})(?:\\.|(?!\2)[^\\\n])+/gi), `$1${REDACTED3}`], [authHeader(/((?:\bAUTH_HEADER\\?["'`]?\]?[ \t]{0,8}(?:=>|[:=])|(?:set|add|append|put|header|property|validation)[ \t]{0,8}\(\s{0,64}\\?["'`]AUTH_HEADER\\?["'`][ \t]{0,8},)\s{0,64})(?:\\"[^"\n]*?\\"|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`[^`\n]*`?)/gi), `$1${REDACTED3}`], [authHeader(/(\bAUTH_HEADER[ \t]{0,8}:[ \t]{0,8}(?:[>|][+-]?)?\r?\n[ \t]{1,64})(?![\w.-]{1,64}["']?[ \t]{0,8}:(?:\s|$)|-\s|[[{])[^\s][^\n]*/gi), `$1${REDACTED3}`], [authHeader(/(\bAUTH_HEADER[ \t]{0,8}:)(?![ \t]{0,8}\[REDACTED\])([ \t]{0,8})[^\s][^\n]*/gi), `$1$2${REDACTED3}`], [/\b(Bearer|Basic)([ \t]{1,8})[A-Za-z0-9._~+/=-]{8,}/gi, `$1$2${REDACTED3}`], [/\b(Token)([ \t]{1,8})[A-Za-z0-9._~+/=-]{16,}/gi, `$1$2${REDACTED3}`], [/(\b(?:Set-)?Cookie:[ \t]{0,8})[^\n"']+/gi, `$1${REDACTED3}`]];
var URL_MASKS = [[/(\/bot)\d{5,16}(?::|%3A)[A-Za-z0-9_-]{20,}/gi, `$1${REDACTED3}`], [new RegExp(String.raw`(${START}https?://)[^\s:/@?#"'<>]{16,}(?=@|:[^\s@/]*@)`, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`((?:\b|${AFTER_ESCAPE})(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|valkeys?|amqps?|mssql|sqlserver|clickhouse|cockroachdb|oracle|db2|neo4j|bolt)(?:\+[\w.-]{1,32})?://[^\s:/@]*:)(?:(?!://)[^\s"'<>\\])+@(?=[\w[%.-])`, "gi"), `$1${REDACTED3}@`], [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]*:)[^\s@/]+@/gi, `$1${REDACTED3}@`], [/([?&][A-Za-z0-9_.-]{0,64}(?:key|sig|signature|token|secret|password|credential)[A-Za-z0-9_.-]{0,64}=)[^&\s"'#]+/gi, `$1${REDACTED3}`]];
var MASKS = [[/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g, KEY_MARKER], ...TOKEN_MASKS, ...HEADER_MASKS, [new RegExp(String.raw`(--?(?:password|passwd|pass|token|secret|api-?key|access-?key|auth-?token|client-?secret)(?:[ \t]{1,8}|=))` + VALUE2, "gi"), `$1${REDACTED3}`], [/(\bmysql(?:dump|admin)?\b[^\n]{0,512}?[ \t]-p)([^\s-][^\s]*)/g, `$1${REDACTED3}`], [/((?:^|[ \t])(?:-u|--user)[ \t]{1,8}[^\s:]{1,256}:)\S+/g, `$1${REDACTED3}`], ...URL_MASKS, [new RegExp(String.raw`\b([A-Z0-9_]{0,64}(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|PASS|PWD)[A-Z0-9_]{0,64})` + SEP_UPPER + VALUE2, "g"), `$1$2${REDACTED3}`], [new RegExp(String.raw`\b([A-Za-z0-9_.-]{0,64}(?:token|secret|password|passwd|passphrase|pwd|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key|client[_-]?secret)[A-Za-z0-9_]{0,64})` + SEP + VALUE2, "gi"), `$1$2${REDACTED3}`]];
var IN_ORDER = [valuesOnLines, ...ON_ONE_LINE.map((re) => [re, `$1${REDACTED3}`])];
var MORE_MASKS = [COMMANDS, [new RegExp(String.raw`(\bpassword\s{0,8}=\s{0,8})(?=[NnEe]')` + SQL_QUOTED, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`\b([A-Z0-9_]{0,64}PW)` + SEP_UPPER + VALUE_IN_COMMAND, "g"), `$1$2${REDACTED3}`], [new RegExp(PASS_NAME + String.raw`(\\?["']?[ \t]{0,8}[=:][ \t]{0,8})` + NOT_PASS + String.raw`(?:\\"(?![^"\n]{0,1024}?${RUNS})[^"\n]+?\\"|"(?![^"\n]{0,1024}?${RUNS})[^"\n]+"|'[^'\n]+')`, "gi"), `$1$2${REDACTED3}`], [new RegExp(PASS_NAME + "(=)" + NOT_PASS + String.raw`[^\s"'&;,\\()=]+`, "gi"), `$1$2${REDACTED3}`], [new RegExp(String.raw`^(${LINE_START})(${PASS_WORD}:[ \t]{1,8})` + NOT_PASS + String.raw`[^\s"'#{}[\],()]+(?=[ \t]{0,8}\r?$)`, "gim"), `$1$2${REDACTED3}`], ...IN_ORDER, [/((?<![\w-])(?:secret[ \t]access|api|secret|private|access|account|signing|encryption|master)[ \t]key["']?[ \t]{0,8}[:=][ \t]{0,8})(?!["']?(?:\[REDACTED|https?:))(?=["']?(?:[^\s"',;&|]{0,256}?[\d+=]|[^\s"',;&|]{24}))(?:"[^\s"]{8,}"?|'[^\s']{8,}'?|[^\s"',;&|]{8,})/gi, `$1${REDACTED3}`], [/((?:^|[\s:/"'])_auth[ \t]{0,4}=[ \t]{0,4})["']?[A-Za-z0-9+/=]{8,}["']?(?![\w(.])/gm, `$1${REDACTED3}`], [/(client-key-data["']?[ \t]{0,8}:[ \t]{0,8})["']?[A-Za-z0-9+/=]{8,}["']?/g, `$1${REDACTED3}`], [/(\\{0,3}"auth\\{0,3}"[ \t]{0,8}:[ \t]{0,8})\\{0,3}"(?=[A-Za-z+/]{0,512}[A-Z0-9+/=])[A-Za-z0-9+/=]{8,}\\{0,3}"/g, `$1${REDACTED3}`], [new RegExp(String.raw`(\bidentified\s{1,8}(?:with\s{1,8}\S{1,64}\s{1,8})?(?:by|as)\s{1,8}(?:password\s{1,8})?)` + SQL_VALUE, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`(\b(?:create|alter)\s{1,8}user\s{1,8}\S{1,128}\s{1,8}identified\s{1,8}by\s{1,8})(?!\[REDACTED\]|${RUNS})(?:(?!${RUNS})[^\s;"'\\|&])+`, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`((?<![\w-])(?:password(?:\s{1,8}for\s{1,8}\S{1,256}(?:\s{0,8}@\s{0,8}\S{1,256})?)?\s{0,8}[=(]?|crypt\()\s{0,8})(?<=[\s(=])` + SQL_QUOTED, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`(\b(?:requirepass|masterauth)["']?[ \t]{1,8})(?!\[REDACTED\]|["']?${RUNS})(?:"[^"\n]+"|'[^'\n]+'|(?:(?!${RUNS})[^\s"';|&<>])+)`, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`(\blogin\s{1,8}\S{1,256}\s{1,8}password\s{1,8})(?!\[REDACTED\]|${RUNS})(?:(?!${RUNS})[^\s"';|&<>])+`, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`\b([A-Za-z0-9_.-]{0,64}(?:token|secret|password|passwd|passphrase|pwd|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_]{0,64})(\\?["']?[ \t]{0,8}(?:=>|:=|[=:])[ \t]{0,8})\\"[^"\n]+(?=\n|$)`, "gi"), `$1$2${REDACTED3}`], [authHeader(/(\\[rn](?:AUTH_HEADER|(?:Set-)?Cookie)[ \t]{0,8}:[ \t]{0,8})(?!\[REDACTED\]|\s)(?:(?!\\[rn])[^\n])+/gi), `$1${REDACTED3}`]];
var DONE2 = String.raw`(?!\[REDACTED\]\\?["']?\)?(?:\s|$|[;|&<>][^\s"'\\\u0000-\u001f\u007f-\u009f]{0,256}(?:\s|$)|${RUNS}))`;
var VARIABLE2 = String.raw`"?\$(?:[A-Za-z_]\w{0,127}|\d|\{\w{1,128}\})"?(?:[\s;|&)]|$)`;
var LESS_EXACT = [[new RegExp(String.raw`(\bmysql(?:dump|admin)?\b[^\n;|&]{0,512}?[ \t]-p)${DONE2}(?!["']?${RUNS}|${VARIABLE2})([^\s-](?:(?!${RUNS})[^\s])*)`, "g"), `$1${REDACTED3}`], [new RegExp(String.raw`((?:^|[ \t])(?:-u|--user)[ \t]{1,8}[^\s:]{1,256}:)${DONE2}(?!["']?${RUNS}|${VARIABLE2})(?:(?!${RUNS})\S)+`, "g"), `$1${REDACTED3}`]];
var MASKS_IN_COMMAND = [...TOKEN_MASKS, [authHeader(/((["'`])AUTH_HEADER[ \t]{0,8}:[ \t]{0,8})(?:\\.|(?!\2)[^\\\n\u2000\u2001])+/gi), `$1${REDACTED3}`], [authHeader(/(\\[rn](?:AUTH_HEADER|(?:Set-)?Cookie)[ \t]{0,8}:[ \t]{0,8})(?!\[REDACTED\]|\s)(?:\\{1,3}"[^"\n]*"|(?:(?!\\[rn])[^\n"'\u2000\u2001])+)/gi), `$1${REDACTED3}`], ...HEADER_MASKS.slice(1, -1), [/(\b(?:Set-)?Cookie:[ \t]{0,8})[^\n"'\u2000\u2001]+/gi, `$1${REDACTED3}`], COMMANDS, [new RegExp(String.raw`(\bpassword\s{0,8}=\s{0,8})(?=[NnEe]')` + SQL_QUOTED, "gi"), `$1${REDACTED3}`], [new RegExp(String.raw`(?<!\w(?=[\w-]{1,32}[ \t]{1,8}--?[A-Za-z][\w-]{0,40}(?:[\s=]|$)))(--?(?:password|passwd|pass|token|secret|api-?key|access-?key|auth-?token|client-?secret)(?:[ \t]{1,8}|=))(?![<>|]{1,3}[ \t]|${VARIABLE2})` + VALUE_IN_COMMAND, "gi"), `$1${REDACTED3}`], ...LESS_EXACT, ...URL_MASKS, [new RegExp(String.raw`\b([A-Z0-9_]{0,64}(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|PASS|PWD)[A-Z0-9_]{0,64})` + SEP_UPPER + VALUE_IN_COMMAND, "g"), `$1$2${REDACTED3}`], [new RegExp(String.raw`\b([A-Za-z0-9_.-]{0,64}(?:token|secret|password|passwd|passphrase|pwd|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key|client[_-]?secret)[A-Za-z0-9_]{0,64})` + SEP + VALUE_IN_COMMAND, "gi"), `$1$2${REDACTED3}`], ...MORE_MASKS.slice(2, -2).filter((m) => !IN_ORDER.includes(m))];
var IN_CODE = [codeSecrets];
var IN_CODE_IN_COMMAND = [codeSecrets, ...IN_ORDER];
var KEY_LINE = /-----(?:BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----/g;
var isBase64 = (text) => /[A-Z]/.test(text) && /[a-z]/.test(text) && /[\d+]/.test(text) && (text.match(/[a-z](?=[A-Z\d])|\d(?=[A-Za-z])|[A-Z](?=\d)/g)?.length ?? 0) * 6 >= text.length;
function hasPrivateKey(t) {
  const [before, ...rest] = t.split(KEY_LINE);
  return before !== void 0 && rest.some((part, i) => (part.match(/[A-Za-z0-9+/=]{4,}/g) ?? []).some((run) => run.length >= 16 && isBase64(run) || i < rest.length - 1 && /[A-Z\d]/.test(run)));
}
function home2() {
  return (process.env.HOME || homedir2()).replace(/\\/g, "/");
}
function expand(p) {
  const s = p.replace(/\\/g, "/");
  return s === "~" || s.startsWith("~/") ? home2() + s.slice(1) : s;
}
function classMatcher(inside) {
  const not = /^[!^]/.test(inside);
  const list2 = not ? inside.slice(1) : inside;
  if (list2 === "") return () => false;
  const parts = [...list2.matchAll(/([^])-([^])|([^])/g)].map((m) => m[3] !== void 0 ? [m[3], m[3]] : [m[1], m[2]]);
  return (c) => c !== "/" && parts.some(([from, to]) => c >= from && c <= to) !== not;
}
function globMatcher(glob, opts = {}) {
  const g = expand(glob);
  const steps = [];
  const lastBracket = opts.classes ? g.lastIndexOf("]") : -1;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        steps.push(ANY);
        while (g[i + 1] === "*") i++;
      } else steps.push(SEGMENT);
    } else if (c === "?") steps.push(ONE);
    else if (c === "[" && i + 1 < lastBracket) {
      const end = g.indexOf("]", i + 2);
      steps.push(opts.classes === "exact" ? classMatcher(g.slice(i + 1, end)) : ONE);
      i = end;
    } else steps.push(c);
  }
  const n = steps.length;
  const restart = opts.anywhere === true && !g.includes("/");
  return (s) => {
    let at2 = new Uint8Array(n + 1);
    let next = new Uint8Array(n + 1);
    const enter = (states, i) => {
      while (states[i] === 0) {
        states[i] = 1;
        if (steps[i] !== SEGMENT && steps[i] !== ANY) break;
        i++;
      }
    };
    enter(at2, 0);
    for (let k = 0; k < s.length; k++) {
      const c = s[k];
      next.fill(0);
      for (let i = 0; i < n; i++) {
        if (at2[i] === 0) continue;
        const step = steps[i];
        if (step === ANY || step === SEGMENT && c !== "/") enter(next, i);
        else if (step === c || step === ONE && c !== "/" || typeof step === "function" && step(c)) enter(next, i + 1);
      }
      if (restart && c === "/") enter(next, 0);
      [at2, next] = [next, at2];
    }
    return at2[n] === 1;
  };
}
var couldBeOrdinary = (glob) => ORDINARY_NAMES.some(globMatcher(glob, { classes: "exact" }));
function broadWildcard(name, folders) {
  if (!couldBeOrdinary(name)) return false;
  return !folders.split("/").some((folder) => {
    if (SENSITIVE_NAMES.some((r) => r.test(folder))) return true;
    if (!/[*?[]/.test(folder)) return false;
    const could = globMatcher(folder, { classes: true });
    return (SECRET_FOLDERS.some(could) || GLOB_SAMPLES.some(could)) && !couldBeOrdinary(folder);
  });
}
var SHELL_PATCH = /\*\*\* {0,8}(?:Begin Patch|(?:Add|Update|Delete) File:)/i;
var BRACES_MAX = 256;
function shellWords(command) {
  if (/\$'[^']{0,4096}\\[xuU0-7]/.test(command)) return null;
  const out = [];
  let made = 0;
  for (const word of command.replace(/\\\r?\n/g, "").replace(/["'\\]/g, "").split(/[\s<>|;&()=:\x60]+/)) {
    const left = [word];
    for (let w = left.pop(); w !== void 0; w = left.pop()) {
      for (let n = 0; n < 4 && w.includes("{"); n++) w = w.replace(/\{([^{},]{0,1024})\}/g, (_, x) => x.includes("..") ? "?" : x);
      const m = /\{([^{}]{0,1024})\}/.exec(w);
      if (m === null) {
        out.push(w);
        continue;
      }
      const list2 = m[1].split(",");
      made += list2.length;
      if (made > BRACES_MAX) return null;
      for (const part of list2) left.push(w.slice(0, m.index) + part + w.slice(m.index + m[0].length));
    }
  }
  return out;
}
var UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function storable(s) {
  return s.replace(UNSTORABLE, "\uFFFD");
}
var MAX_DEPTH2 = 64;
var TOO_DEEP = "[REDACTED: too deep]";
var JSON_TOKEN = /"[^"\\]*(?:\\[^][^"\\]*)*"|\s+|[{}[\],:]|[^\s"{}[\],:]+/g;
function under(key, outer) {
  if (key === null || outer === "password") return outer;
  const names = readings(key);
  if (names.some((n) => PASSWORD_KEY.test(n))) return "password";
  return names.some((n) => SECRET_KEY.test(n)) ? "secret" : outer;
}
function hidden(value, keys) {
  if (keys === null) return false;
  return typeof value === "string" ? value.length > 0 : typeof value === "number" && keys === "password";
}
var perhaps = (value, key) => typeof value === "string" && value.length > 0 && key !== null && (MAYBE_KEY.test(key) || MAYBE_LAST.test(key)) && !ORDINARY.test(value.trim()) && value !== REDACTED3;
var NAMES_VALUE = /^(?:name|key|variable|field|header|element|selector|label)$/i;
var NAMED_VALUE = /^(?:value|val|string_?value|text)$/i;
var ONLY_A_NAME = /^(?=\D*(?:\d\D*){0,2}$)[A-Za-z_][\w. -]{0,64}$/;
function pairIn(entries) {
  if (!entries.some(([k]) => NAMED_VALUE.test(k))) return null;
  for (const [k, v] of entries) {
    if (typeof v !== "string" || !NAMES_VALUE.test(k) || !isSecretLabel(v.replace(/^[#.[]+/, ""))) continue;
    return { name: k, under: PASSWORD_KEY.test(v) ? "password" : "secret" };
  }
  return null;
}
function underPair(pair, key, value, outer) {
  if (pair === null || outer !== null) return under(key, outer);
  if (key === pair.name && typeof value === "string" && ONLY_A_NAME.test(value)) return null;
  return NAMED_VALUE.test(key) ? pair.under : under(key, outer);
}
var Names = class {
  given = /* @__PURE__ */ new Map();
  taken = /* @__PURE__ */ new Set();
  last = /* @__PURE__ */ new Map();
  tell(own2, masked) {
    if (!masked.includes("[REDACTED") && !masked.includes("\uFFFD")) return masked;
    let name = this.given.get(own2) ?? masked;
    if (this.given.has(own2)) return name;
    let n = this.last.get(masked) ?? 1;
    while (this.taken.has(name)) name = `${masked} (${++n})`;
    this.last.set(masked, n);
    this.taken.add(name);
    this.given.set(own2, name);
    return name;
  }
};
function pairsInJson(text) {
  const pairs = [];
  if (!/"(?:value|val|string_?value|text)"/i.test(text)) return pairs;
  const inside = [];
  for (const [token] of text.matchAll(JSON_TOKEN)) {
    const parent = inside[inside.length - 1];
    if (token === "{") inside.push({ at: pairs.push(null) - 1, key: null, own: [] });
    else if (token === "[") inside.push({ at: -1, key: null, own: [] });
    else if (token === "}" || token === "]") {
      const done = inside.pop();
      if (done && done.at >= 0) pairs[done.at] = pairIn(done.own);
    } else if (token === "," && parent) parent.key = null;
    else if (token[0] === '"' && parent && parent.at >= 0) {
      const string = JSON.parse(token);
      if (parent.key !== null) {
        if (NAMES_VALUE.test(parent.key)) parent.own.push([parent.key, string]);
      } else {
        parent.key = string;
        if (NAMED_VALUE.test(string)) parent.own.push([string, null]);
      }
    }
  }
  return pairs;
}
function unquote(s) {
  const t = s.trim();
  const q = t[0];
  return t.length > 2 && (q === '"' || q === "'" || q === "`") && t.endsWith(q) ? t.slice(1, -1).trim() : t;
}
function jsonIn(text) {
  if (text.length > MAX_NESTED_JSON || !text.includes('"')) return [];
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  const isNew = (value) => {
    try {
      const same = JSON.stringify(value);
      if (seen.has(same)) return false;
      seen.add(same);
      return true;
    } catch {
      return true;
    }
  };
  const tryParse = (t) => {
    for (const [open, close] of [["{", "}"], ["[", "]"]]) {
      const from = t.indexOf(open);
      const to = t.lastIndexOf(close);
      if (from < 0 || to <= from) continue;
      try {
        const value = JSON.parse(t.slice(from, to + 1));
        if (isNew(value)) found.push(value);
        return true;
      } catch {
      }
    }
    return false;
  };
  for (const s of readings(text)) {
    const lines = s.split("\n");
    if (!tryParse(s) && lines.length > 1) for (const line of lines) tryParse(line);
  }
  return found;
}
function decoded(s) {
  if (!/%[0-9a-f]{2}/i.test(s)) return null;
  try {
    const d = decodeURIComponent(s);
    return d === s ? null : d;
  } catch {
    return null;
  }
}
var PROGRAMS2 = new Set(". source cat cd pushd mapfile readarray alias less more head tail grep egrep fgrep zgrep rg ag sed awk gawk cut sort uniq tee cp mv rm ln chmod chown touch ls stat find xargs tr wc dd nl tac bat eval exec sudo doas env printenv nohup time nice command builtin bash sh zsh dash fish ksh pwsh powershell curl wget http scp rsync ssh sftp tar zip unzip gzip gunzip base64 xxd od hexdump strings openssl gpg age sops jq yq vim vi nano diff cmp git gh docker docker-compose podman kubectl helm terraform aws gcloud az node npm npx pnpm yarn bun deno tsx python python3 ruby perl php echo printf done export pbcopy xclip Get-Content gc".split(" "));
var ALSO_WORDS = new Set("source less more head tail cut sort find touch strings done".split(" "));
var CODE_WORDS = new Set("import from use using require require_relative include package module namespace return yield await async throw raise new delete del const let var val def fn func function class struct enum interface trait impl public private protected static final if else elif for while with switch case match try except catch finally assert print puts pass global select insert update create alter drop grant int string bool boolean float double char void".split(" "));
var NOT_ARGUMENTS = /^(?:[-+*/%|&^<>!=]?=|[(,:?)\]]|[-+*/%][ \t]|(?:in|is|not|and|or|as|of|instanceof)\b)/;
var JS_EXPORT = /^(?:[{*]|(?:default|const|let|var|async|function|class|abstract|type|interface|enum|declare|namespace)\b)/;
var BEFORE_PROGRAM = /^(?:\$[ \t]+|[({][ \t]*|(?:then|do|else|elif|if|while|until|!)[ \t]+|[A-Za-z_]\w{0,127}=(?:"[^"]{0,1024}"|'[^']{0,1024}'|[^\s"']{0,1024})[ \t]+|(?:function[ \t]+)?[\w-]{1,64}[ \t]{0,8}\([ \t]{0,8}\)[ \t]{0,8}\{[ \t]*|function[ \t]+[\w-]{1,64}[ \t]{0,8}\{[ \t]*|case[ \t]+\S{1,256}[ \t]+in[ \t]+|[\w.*"'-]{1,64}\)[ \t]+|[\\!%]{1,3}(?=[\w./~"']))/;
function runsOnSecretFile(line) {
  const m = /^([\w./~+-]{1,256})[ \t]+([^\n(){}[\];,]+)$/.exec(line);
  if (!m || CODE_WORDS.has(m[1].toLowerCase()) || NOT_ARGUMENTS.test(m[2]) || /[ \t]=[ \t]/.test(line)) return false;
  return m[2].split(/[\s"'=<>|&:]+/).some(plainlySecretFile);
}
function plainlySecretFile(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return strongName(name) && !/^(?:credentials?|secrets?)$/i.test(name);
}
function shellIn(text) {
  if (text.length > 65536) return text;
  if (/^\s{0,64}#!\S{0,64}(?:\/|\/env[ \t]{1,8})(?:ba|z|da|k|fi)?sh\b/.test(text)) return text;
  const commands = [];
  const inScript = [];
  let script2 = false;
  const loops = /(?:^|[;\n])[ \t]{0,64}do(?=\s|$)/.test(text);
  const plain2 = text.replace(/\\\r?\n/g, "").replace(/\$\((?:which|command -v)[ \t]{1,8}([\w./-]{1,64})\)|`(?:which|command -v)[ \t]{1,8}([\w./-]{1,64})`/g, "$1$2");
  const parts = [.../* @__PURE__ */ new Set([text, plain2])].flatMap((t) => t.split(/[;|&\n]|\$\(|[<>]\(|(?<==)`/).map((p) => p.trim()));
  for (let part of new Set(parts)) {
    if (part === "") continue;
    for (let n = 0; n < 24 && BEFORE_PROGRAM.test(part); n++) part = part.replace(BEFORE_PROGRAM, "");
    part = part.replace(/^(["'])([\w./~+-]{1,256})\1(?=[ \t])/, "$2");
    for (const from of part.matchAll(/(?:^|[\w"')\]\s])<[ \t]{0,8}["']?([\w./~-]{1,1024})/g)) if (plainlySecretFile(from[1])) commands.push(`< ${from[1]}`);
    if (loops && /^for[ \t]+\w{1,64}[ \t]+in[ \t]/.test(part)) {
      commands.push(part);
      script2 = true;
      continue;
    }
    if (/^[A-Za-z_]\w{0,127}=[^\s=]/.test(part) || runsOnSecretFile(part)) inScript.push(part);
    const m = /^([\w./~+-]{1,256})(?:[ \t]+(.*))?$/s.exec(part);
    if (!m) continue;
    const program = m[1].slice(m[1].lastIndexOf("/") + 1);
    const rest = m[2] ?? "";
    if (!PROGRAMS2.has(program) || NOT_ARGUMENTS.test(rest) || program === "export" && JS_EXPORT.test(rest)) continue;
    if (program === "echo" || program === "printf") {
      commands.push(["echo", ...[...rest.matchAll(/\$\{?!?[A-Za-z_]\w{0,127}|`[^`]{1,4096}`|>{1,2}[ \t]{0,8}[^\s>]{1,4096}/g)].map((x) => x[0])].join(" "));
      if (runsOnSecretFile(part)) inScript.pop();
    } else if (ALSO_WORDS.has(program)) {
      commands.push([program, ...rest.split(/\s+/).filter((t) => /[./~\\*?$<>\d]/.test(t.replace(/[.?]$/, "")))].join(" "));
    } else {
      commands.push(part);
      script2 = true;
    }
  }
  if (script2) commands.push(...inScript);
  const line = text.trim();
  const first = /^[\w./~+-]{1,256}/.exec(line)?.[0] ?? "";
  if ((commands.length === 0 || !PROGRAMS2.has(first.slice(first.lastIndexOf("/") + 1))) && runsOnSecretFile(line)) commands.push(line);
  return commands.join("\n");
}
function withoutInJson(r, gone) {
  return r.text.replace(/"[^"\\]*(?:\\.[^"\\]*)*"|[^\s"{}[\],:]+/g, (token, from) => {
    const at2 = r.at.subarray(from, from + token.length);
    if (!at2.some((i) => gone[i] !== void 0)) return token;
    const whole = JSON.stringify(REDACTED3);
    if (gone[at2[0]] !== void 0 || gone[at2[token.length - 1]] !== void 0) return whole;
    const part = without({ text: token, at: at2 }, gone);
    try {
      return typeof JSON.parse(part) === "string" ? part : whole;
    } catch {
      return whole;
    }
  });
}
var Redactor = class {
  paths = [];
  files;
  masks;
  inCommand;
  literals;
  plainNames;
  constructor(opts = {}, warn = () => {
  }) {
    for (const glob of opts.extraPaths ?? []) {
      if (typeof glob === "string" && glob.length > 0) this.paths.push(globMatcher(glob, { anywhere: true }));
    }
    this.files = new Set((opts.sensitiveFiles ?? []).filter((f) => typeof f === "string" && f).map(expand));
    this.literals = (opts.literals ?? []).filter((l) => typeof l === "string" && l.length >= 8);
    this.plainNames = (opts.extraPatterns ?? []).length === 0 && !this.literals.some((l) => l.length < 16);
    this.masks = [...MASKS];
    this.inCommand = [...MASKS_IN_COMMAND];
    for (const source of opts.extraPatterns ?? []) {
      try {
        const mask = [new RegExp(source, "g"), REDACTED3];
        this.masks.push(mask);
        this.inCommand.push(mask);
      } catch {
        warn("bad_extra_pattern");
      }
    }
  }
  isSensitivePath(path) {
    return this.pathHides(path) !== null;
  }
  pathHides(path) {
    const whole = unquote(path);
    const p = expand(whole.slice(-PATH_MAX)).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    if (this.files.has(p)) return "all";
    if (p.length > 0) {
      for (const f of this.files) if (f.endsWith(`/${p}`)) return "all";
    }
    const last = p.split("/").pop() ?? "";
    if (SENSITIVE_DIRS.test(p)) return "all";
    let broad = false;
    for (const name of /* @__PURE__ */ new Set([last, last.split(/[?#:]/)[0], withoutCopy(last)])) {
      if (SENSITIVE_NAMES.some((r) => r.test(name))) return "all";
      if (/[*?[]/.test(name)) {
        const matches = globMatcher(name, { classes: true });
        if (GLOB_SAMPLES.some(matches)) {
          if (!broadWildcard(name, p.slice(0, p.length - last.length))) return "all";
          broad = true;
        }
      }
    }
    if (this.paths.some((m) => m(p) || m(last))) return "all";
    const plain2 = decoded(whole.slice(-PATH_MAX));
    return (plain2 !== null ? this.pathHides(plain2) : null) ?? (broad ? "output" : null);
  }
  spacedPathSensitive(text, sure) {
    const p = expand(unquote(text));
    const cut = p.lastIndexOf("/");
    if (p.length > PATH_MAX) return false;
    if (cut < 0) return sure && withoutCopy(p) !== p && strongName(withoutCopy(p));
    const rooted = ROOTED.test(text);
    if (!rooted && !sure) return false;
    const last = withoutCopy(p.slice(cut + 1));
    if (!/\s/.test(last)) {
      if (strongName(last)) return true;
      if (/(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|\.config\/(?:gh|gcloud|stackduke))(?:\/\S{0,1024})?$/i.test(p)) return true;
    }
    if (rooted && sure) {
      if (SENSITIVE_DIRS.test(p)) return true;
      if ((!/\s/.test(last) || /\.[A-Za-z0-9]{1,10}$/.test(last)) && this.isSensitivePath(p)) return true;
    }
    return this.files.has(p) || this.paths.some((m) => m(p));
  }
  outputPathSensitive(path) {
    const p = expand(unquote(path).slice(-PATH_MAX).replace(/\\(?=["\\])/g, "")).replace(/^(\.\/)+/, "");
    const last = p.slice(p.lastIndexOf("/") + 1);
    if (strongName(withoutCopy(last).replace(/\s/g, "_")) || SENSITIVE_DIRS.test(p)) return true;
    const bare = p.replace(/^[a-z]\//, "");
    if (bare.length > 0) {
      for (const f of this.files) if (f === bare || f.endsWith(`/${bare}`)) return true;
    }
    return this.paths.some((m) => m(p) || m(bare) || m(last));
  }
  dropSecretDiffs(text) {
    const lines = text.split("\n");
    const secret = this.secretDiffs(text, lines, [AS_IS]);
    let out = "";
    let from = 0;
    for (const span of secret) {
      out += text.slice(from, span.from) + DROPPED;
      from = span.to;
    }
    return out + text.slice(from);
  }
  secretDiffs(text, lines, forms) {
    if (!text.includes("diff ") && !text.includes("--- ") && !(hasCodes(text) && readings(text).some((t) => t.includes("diff ") || t.includes("--- ")))) return [];
    const secret = new Uint8Array(lines.length);
    for (const form of forms) this.markSecretDiffs(lines.map((l) => textIn(form, l)), secret);
    const spans = [];
    let at2 = 0;
    for (let i = 0; i < lines.length; ) {
      const from = at2;
      const marked = secret[i];
      while (i < lines.length && secret[i] === marked) at2 += lines[i++].length + 1;
      if (marked === 1) spans.push({ from, to: i === lines.length && text.endsWith("\n") ? text.length - 1 : at2 - 1, by: DROPPED });
    }
    return spans;
  }
  markSecretDiffs(lines, marked) {
    const plain2 = lines.map((l) => l.replace(/\r$/, ""));
    for (let i = 0; i < lines.length; ) {
      const graph = GRAPH.exec(plain2[i])?.[0] ?? "";
      const line = (k) => {
        const l = plain2[k];
        if (l === void 0) return null;
        if (l.startsWith(graph)) return l.slice(graph.length);
        return l.trimEnd() === graph.trimEnd() ? "" : null;
      };
      const startsPlain = (k) => (line(k)?.startsWith("--- ") ?? false) && (line(k + 1)?.startsWith("+++ ") ?? false);
      const first = line(i);
      if (!first.startsWith("diff -") && !startsPlain(i)) {
        i++;
        continue;
      }
      const git = /^diff --(?:git|cc|combined) /.test(first);
      let secret = false;
      const start = i;
      while (i < lines.length && (i === start || DIFF_HEADER.test(line(i) ?? ""))) {
        secret ||= this.diffHeaderSensitive(line(i));
        i++;
      }
      const from = i;
      let before = 0;
      let after2 = 0;
      while (i < lines.length) {
        const l = line(i);
        if (secret && l !== null && (before > 0 || after2 > 0)) {
          if (!l.startsWith("\\")) {
            if (!l.startsWith("+")) before--;
            if (!l.startsWith("-")) after2--;
          }
          i++;
          continue;
        }
        const hunk = /^@@ -\d{1,9}(?:,(\d{1,9}))? \+\d{1,9}(?:,(\d{1,9}))? @@/.exec(l ?? "");
        if (hunk) {
          before = Number(hunk[1] ?? 1);
          after2 = Number(hunk[2] ?? 1);
        } else if (!secret) {
          const next = GRAPH.exec(plain2[i])?.[0] ?? null;
          if (COMMIT.test(plain2[i]) || next !== null && (plain2[i].startsWith("diff -", next.length) || plain2[i + 1]?.startsWith(`${next}+++ `))) break;
        } else if (l === null) {
          if (COMMIT.test(plain2[i]) || GRAPH.test(plain2[i])) break;
        } else if (l.startsWith(git ? "diff --" : "diff -") || !l.startsWith(" ") && COMMIT.test(l)) break;
        else if (!git && (startsPlain(i) || /^(?:Index: |Only in )/.test(l))) break;
        i++;
      }
      if (secret && lines.slice(from, i).some((l) => l.trim() !== "")) marked.fill(1, from, i);
    }
  }
  diffHeaderSensitive(line) {
    const m = /^(?:diff --?\S{1,64} |--- |\+\+\+ |rename from |rename to |copy from |copy to )(.{1,8300})/.exec(line);
    if (!m) return false;
    const rest = m[1].split("	")[0].trim();
    const names = [...rest.matchAll(/"((?:[^"\\]|\\.){1,4096})"/g)].map((q) => q[1]);
    names.push(rest);
    if (line.startsWith("diff ")) names.push(rest.slice(rest.lastIndexOf(" ") + 1));
    return names.some((n) => this.outputPathSensitive(n));
  }
  namesSensitive(value, key) {
    const word = lastWord(key);
    if (PATH_WORDS.has(word)) return value.trim().length > 0 && this.isSensitivePath(value);
    const t = unquote(value);
    if (t.length === 0) return false;
    const text = TEXT_WORDS.has(word);
    if (!/\s/.test(t)) return t.length <= (text ? TEXT_PATH_MAX : PATH_MAX) && this.isSensitivePath(t);
    return t.length <= PATH_MAX && !/[\r\n]/.test(t) && this.spacedPathSensitive(t, !text);
  }
  commandTouchesSensitive(command) {
    return this.commandHides(command) !== null;
  }
  commandHides(command, whole = command) {
    if (command.length > 65536) return "all";
    const c = command;
    let broad = false;
    for (const token of c.split(/[\s"'`<>|;&()=:,{}]+/)) {
      const hides = token ? this.pathHides(token) : null;
      if (hides === "all") return "all";
      broad ||= hides === "output";
    }
    if (this.files.size > 0 || this.paths.length > 0) {
      for (const m of c.matchAll(/"([^"\n]{1,4096})"|'([^'\n]{1,4096})'|((?:[^\s\\"']|\\.){1,4096})/g)) {
        const span = m[1] ?? m[2] ?? m[3].replace(/\\([ \t"'()&])/g, "$1");
        if (/\s/.test(span) && this.spacedPathSensitive(span, true)) return "all";
      }
    }
    if (!broad) return null;
    if (writesIntoWildcard(whole) || SHELL_PATCH.test(whole)) return "all";
    const words = shellWords(whole);
    return words === null || words.some((w) => this.pathHides(w) === "all") ? "all" : "output";
  }
  powerShellHides(command) {
    const c = withHome(command);
    for (const m of c.matchAll(/(?<![^\s"'(=,])[A-Za-z]:[\\/][^\s"'\x60<>|;&()=,{}]{0,4096}/g)) if (this.files.has(expand(m[0])) || this.paths.some((matches) => matches(expand(m[0])))) return "all";
    return c === command ? null : this.commandHides(c);
  }
  commandExpandsSecret(command) {
    const re = new RegExp(VAR_REF.source, VAR_REF.flags);
    const c = command.slice(0, 65536);
    let m;
    while ((m = re.exec(c)) !== null) {
      if (isSecretVariable(m[1])) return true;
    }
    return false;
  }
  commandDumpsSecrets(command) {
    const c = command.slice(0, 65536);
    const joined = c.replace(/\\\r?\n/g, "");
    return ENV_DUMP.some((re) => re.test(c) || joined !== c && re.test(joined));
  }
  outputQuotesSensitive(text) {
    return readings(text, [...FORMS, LINES]).some((t) => this.quotesSensitive(t));
  }
  quotesSensitive(text) {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const head = /^==> (.{1,4096}) <==/.exec(line);
      if (head) {
        if (this.isSensitivePath(head[1])) return true;
        continue;
      }
      if (line.length <= PATH_MAX && /^\d{1,9}[:-]/.test(lines[i + 1] ?? "") && line.length > 0) {
        if (/\s/.test(line) ? this.spacedPathSensitive(line, true) : this.outputPathSensitive(line)) return true;
      }
      const start = line.slice(0, PATH_MAX + 64);
      const rooted = ROOTED.test(start);
      const seps = rooted ? 4 : 1;
      let from = rooted ? ROOT_COLON.exec(start)?.[0].length ?? 0 : 0;
      for (let k = 0; k < seps; k++) {
        const at2 = start.indexOf(":", from);
        if (at2 < 0) break;
        from = at2 + 1;
        const path = start.slice(0, at2);
        if (!/\s/.test(path)) {
          if (path && !/[<>]/.test(path) && this.isSensitivePath(path)) return true;
        } else if (rooted || !/^ \S/.test(start.slice(from, from + 2))) {
          if (this.spacedPathSensitive(path, true)) return true;
        }
      }
      const inCommit = rooted ? null : /^[\w./@^~-]{1,256}:([^\s:][^:]{0,4096}):\S/.exec(start);
      if (inCommit) {
        const path = inCommit[1];
        if (/\s/.test(path) ? this.spacedPathSensitive(path, true) : this.outputPathSensitive(path)) return true;
      }
      const around = /^(.{1,4096}?)-\d{1,9}-/.exec(start);
      if (around) {
        const path = around[1];
        const name = expand(path).split("/").pop() ?? "";
        if (STRONG_NAMES.some((r) => r.test(name)) || this.spacedPathSensitive(path, true)) return true;
      }
    }
    return false;
  }
  resultCarriesSensitive(value, depth = 0, seen = /* @__PURE__ */ new Map()) {
    if (depth > 64) return false;
    if (typeof value === "string") {
      if ((seen.get(value) ?? Infinity) <= depth) return false;
      seen.set(value, depth);
      return jsonIn(value).some((v) => this.resultCarriesSensitive(v, depth + 1, seen));
    }
    if (value === null || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some((v) => this.resultCarriesSensitive(v, depth + 1, seen));
    const entries = Object.entries(value);
    const isPath = ([k, v]) => {
      if (!PATH_WORDS.has(lastWord(k)) || FOLDER_WORDS.has(lastWord(k))) return false;
      const path = v !== null && typeof v === "object" ? v.text : v;
      return typeof path === "string" && this.isSensitivePath(path);
    };
    const isContent = ([k, v]) => (typeof v === "string" ? v.length > 0 : v !== null && typeof v === "object") && CONTENT_KEY.test(k) && !PATH_WORDS.has(lastWord(k));
    if (entries.some(isPath) && entries.some(isContent)) return true;
    return entries.some(([, v]) => this.resultCarriesSensitive(v, depth + 1, seen));
  }
  mask(text, command = false) {
    return this.maskText(text, command, [], null);
  }
  toolName(name, key) {
    const words = [];
    const without2 = /[\ue000-\uf8ff]/.test(name) ? name : name.replace(TOKEN, (m) => /\d/.test(m) || words.length > 6e3 ? m : String.fromCharCode(57344 + words.push(m) - 1));
    const masked = this.mask(without2);
    if (masked === without2) return name;
    const mark2 = key ? `[REDACTED-${createHmac("sha256", key).update(`tool name\0${name}`).digest("hex").slice(0, 8)}]` : REDACTED3;
    return masked.replace(REDACTED3, mark2).replace(/[\ue000-\uf8ff]/g, (c) => words[c.charCodeAt(0) - 57344] ?? c);
  }
  maskText(text, command, known, asJson, ahead = "") {
    if (command || hasCodes(text)) return this.maskCoded(text, command, known, asJson, ahead) ?? text;
    const kept = this.dropSecretDiffs(text);
    return this.maskPlain(kept, kept === text ? known : []);
  }
  maskCoded(text, command, known, asJson, ahead) {
    const whole = { text, at: Int32Array.from({ length: text.length }, (_, i) => i) };
    const gone = new Array(text.length);
    let any = hide(whole, known.map((s) => ({ ...s, by: REDACTED3 })), gone);
    let written = false;
    const lines = text.split("\n");
    const texts = [whole, ...[[IN_COLOUR], FORMS].map((ways) => {
      const spans = this.secretDiffs(text, lines, ways);
      any = hide(whole, spans, gone) || any;
      return replaced(whole, spans.map((s) => ({ ...s, place: NOWHERE })));
    })];
    const seen = /* @__PURE__ */ new Map();
    const forms = /* @__PURE__ */ new Map();
    for (const t of texts) {
      if (seen.has(t.text)) continue;
      const done = t === whole ? forms : /* @__PURE__ */ new Map();
      for (const form of [AS_IS, ...FORMS]) {
        const r = placedIn(form, t, done);
        if (seen.has(r.text)) continue;
        seen.set(r.text, r);
        if (!this.markSecrets(r, gone, command, text)) continue;
        any = true;
        written ||= form.codes.includes(WRITTEN_CODES);
      }
    }
    if (command) return any ? shownCommand(text, gone, known, ahead) : null;
    if (asJson !== null) {
      for (const r of seen.values()) {
        if (r === whole) continue;
        const json = asJson(any ? withoutInJson(r, gone) : r.text);
        if (json !== null) return any || json.changed ? json.text : null;
      }
    }
    return any ? without(placedIn(written ? SHOWN_WRITTEN : HAS_CODES.test(text) ? SHOWN : AS_IS, whole, forms), gone) : null;
  }
  markSecrets(r, gone, command, whole) {
    if (!command) {
      let any2 = false;
      for (const masks of [this.masks, MORE_MASKS, IN_CODE]) any2 = this.markWith(masks, r, gone).any || any2;
      return any2;
    }
    if (hasPrivateKey(r.text)) return hide(r, [{ from: 0, to: r.text.length, by: HIDDEN }], gone);
    const closed = { ...r, text: hideClosed(r.text) };
    const quotes = quotesIn(whole).at;
    const marked = this.markWith(this.inCommand, closed, gone, quotes);
    const any = IN_CODE_IN_COMMAND.map((m) => this.markWith([m], closed, gone, quotes).any).some(Boolean) || marked.any;
    if (marked.commands) this.markWith(this.inCommand.filter((m) => m !== COMMANDS && !LESS_EXACT.includes(m)), closed, gone, quotes);
    return any;
  }
  markWith(masks, r, gone, quotes = null) {
    let any = false;
    let commands = false;
    const take = (spans, named2 = false) => {
      if (quotes && named2) {
        const found = spans.map((s) => {
          if (r.at[s.from] === NOWHERE) return null;
          const quote = quotes[r.at[s.from]];
          let { to } = s;
          if (quote && !/["'\\]/.test(r.text[s.from])) for (to = s.from; to < s.to && (r.at[to] === NOWHERE || quotes[r.at[to]] === quote); ) to++;
          return valueInCommand(r.text, { ...s, to }, quote !== "");
        });
        any = hide(r, found.filter((s) => s !== null), gone) || any;
        spans = spans.flatMap((s, i) => found[i] ? [{ ...s, to: Math.min(found[i].to, spans[i + 1]?.from ?? Infinity) }] : []);
      } else any = hide(r, spans, gone) || any;
      r = replaced(r, spans.map((s) => ({ ...s, place: NOWHERE })));
    };
    for (const lit of this.literals) {
      const spans = [];
      for (let i = r.text.indexOf(lit); i >= 0; i = r.text.indexOf(lit, i + lit.length)) spans.push({ from: i, to: i + lit.length, by: REDACTED3 });
      take(spans);
    }
    for (const mask of masks) {
      if (mask === COMMANDS) {
        const spans2 = commandSecrets(r.text).filter((s) => !quotes || !PRINTED.test(r.text.slice(s.from - 1, s.to))).map((s) => ({ ...s, by: REDACTED3 }));
        commands = spans2.length > 0;
        take(spans2);
        continue;
      }
      if (typeof mask === "function") {
        take(mask(r.text), mask !== jwts);
        continue;
      }
      const [re, to] = mask;
      const [, groups, by, after2] = /^((?:\$\d)*)(\[[^\]]*\])(.*)$/.exec(to);
      const spans = [];
      re.lastIndex = 0;
      for (const m of r.text.matchAll(re)) {
        const from = m.index + m.slice(1, 1 + groups.length / 2).join("").length;
        const end = m.index + m[0].length - after2.length;
        if (from < end && r.text.slice(from, end) !== by) spans.push({ from, to: end, by });
      }
      take(spans, !TOKEN_MASKS.includes(mask) && [...MASKS_IN_COMMAND, ...IN_ORDER].includes(mask));
    }
    return { any, commands };
  }
  maskPlain(text, known) {
    if (known.length > 0 || [...MORE_MASKS, ...IN_CODE].some((m) => m === COMMANDS ? commandSecrets(text).length > 0 : typeof m === "function" ? m(text).length > 0 : text.search(m[0]) >= 0)) {
      const whole = { text, at: Int32Array.from({ length: text.length }, (_, i) => i) };
      const gone = new Array(text.length);
      hide(whole, known.map((s) => ({ ...s, by: REDACTED3 })), gone);
      return this.markSecrets(whole, gone, false, text) || known.length > 0 ? without(whole, gone) : text;
    }
    let out = text;
    for (const lit of this.literals) if (out.includes(lit)) out = out.split(lit).join(REDACTED3);
    for (const mask of this.masks) {
      if (typeof mask === "function") {
        let done = 0;
        const parts = [];
        for (const { from, to: to2, by } of mask(out)) {
          parts.push(out.slice(done, from), by);
          done = to2;
        }
        if (done > 0) out = parts.join("") + out.slice(done);
        continue;
      }
      const [re, to] = mask;
      re.lastIndex = 0;
      out = out.replace(re, to);
    }
    return out;
  }
  walk(value, limitStrings, depth = 0, seen = { changed: false }, keys = null, commands = false, command = null) {
    if (hidden(value, keys)) {
      seen.changed = true;
      return REDACTED3;
    }
    if (depth > MAX_DEPTH2) {
      seen.changed = true;
      return TOO_DEEP;
    }
    if (typeof value === "string") {
      const out2 = this.walkString(value, limitStrings, depth, command && "");
      if (out2 !== value) seen.changed = true;
      return out2;
    }
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return this.walkList(value, value.length > 1 ? secretsInList(value) : [], limitStrings, depth, seen, keys, commands, command);
    const out = {};
    const pair = pairIn(Object.entries(value));
    const names = new Names();
    const program = Object.entries(value).find(([k, v]) => (COMMAND_KEYS.has(kindOf(k)) || PROGRAM_KEYS.has(kindOf(k))) && typeof v === "string")?.[1];
    for (const [k, v] of Object.entries(value)) {
      const at2 = underPair(pair, k, v, keys);
      let masked;
      if (at2 === null && perhaps(v, k)) masked = REDACTED3;
      else if (program !== void 0 && ARGS_KEYS.has(kindOf(k)) && !hidden(v, at2) && depth < MAX_DEPTH2 && (typeof v === "string" || Array.isArray(v))) {
        if (Array.isArray(v)) masked = this.walkList(v, secretsInList([program, ...v]).slice(1), limitStrings, depth + 1, seen, at2, commands, commands ? "argv" : null, program);
        else {
          masked = this.walkString(v, limitStrings, depth + 1, commands ? `${program} ` : null, secretsInArgs(program, v));
          if (masked !== v) seen.changed = true;
        }
      } else masked = this.walk(v, limitStrings, depth + 1, seen, at2, commands, commands ? COMMAND_KEYS.get(kindOf(k)) ?? command ?? (seen.shell && ARGS_KEYS.has(kindOf(k)) && (typeof v === "string" || Array.isArray(v)) ? "argv" : null) : null);
      if (masked === REDACTED3 && v !== REDACTED3) seen.changed = true;
      const key = names.tell(k, this.maskName(k));
      if (key !== k) seen.changed = true;
      Object.defineProperty(out, key, { value: masked, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  maskName(name) {
    if (this.plainNames && name.length < 16 && /^[\w$-]*$/.test(name)) return name;
    return storable(this.mask(name));
  }
  walkList(list2, known, limitStrings, depth, seen, keys, commands, command, program = "") {
    let ahead = program && `${program} `;
    return list2.map((v, i) => {
      if (typeof v !== "string" || hidden(v, keys) || depth >= MAX_DEPTH2) return this.walk(v, limitStrings, depth + 1, seen, keys, commands, command);
      const first = command !== "argv" || /(?:^|\s)-[a-z]{0,8}c $/.test(ahead);
      const out = this.walkString(v, limitStrings, depth + 1, command && (first ? "" : ahead), known[i]);
      ahead = `${ahead}${v.slice(-200)} `.slice(-200);
      if (out !== v) seen.changed = true;
      return out;
    });
  }
  walkString(value, limitStrings, depth, ahead = null, known = []) {
    const max = limitStrings === true ? MAX_ARG_STRING : limitStrings === false ? Number.POSITIVE_INFINITY : limitStrings;
    const omitted = (text) => `[omitted: ${Buffer.byteLength(text)} bytes]`;
    if (Number.isFinite(max) && value.length > MAX_NESTED_JSON) return omitted(value);
    const nested = this.nestedJson(value, limitStrings, depth);
    if (ahead !== null) {
      const shown2 = nested !== null && nested !== value ? HIDDEN : storable(this.maskText(value, true, known, null, ahead));
      return shown2.length > max ? omitted(shown2) : shown2;
    }
    if (nested !== null && (max >= MAX_ARG_STRING || nested.length <= max)) return nested;
    const asJson = (json) => {
      const text = this.nestedJson(json, limitStrings, depth);
      return text === null ? null : { text, changed: text !== json };
    };
    const masked = nested ?? storable(this.maskText(value, false, known, asJson));
    return masked.length > max ? omitted(masked) : masked;
  }
  nestedJson(s, limitStrings, depth) {
    const t = s.trim();
    if (t.length < 2 || t.length > MAX_NESTED_JSON) return null;
    const open = t[0];
    const close = t[t.length - 1];
    if (!(open === "{" && close === "}" || open === "[" && close === "]")) return null;
    try {
      JSON.parse(t);
    } catch {
      return null;
    }
    const start = s.length - s.trimStart().length;
    return s.slice(0, start) + this.maskJsonText(t, limitStrings, depth + 1) + s.slice(start + t.length);
  }
  maskJsonText(text, limitStrings, depth) {
    const inside = [];
    const pairs = pairsInJson(text);
    let objects = 0;
    let out = "";
    let skipping = 0;
    for (const [token] of text.matchAll(JSON_TOKEN)) {
      const opens = token === "{" || token === "[";
      const closes = token === "}" || token === "]";
      if (skipping > 0) {
        if (token === "{") objects++;
        skipping += opens ? 1 : closes ? -1 : 0;
        continue;
      }
      const parent = inside[inside.length - 1];
      if (closes) inside.pop();
      if (token === "," && parent) parent.key = null;
      if (closes || token === "," || token === ":" || token.trim() === "") {
        out += token;
        continue;
      }
      const value = opens ? null : JSON.parse(token);
      const string = typeof value === "string" ? value : null;
      const keys = parent ? parent.key === null ? parent.under : underPair(parent.pair, parent.key, value, parent.under) : null;
      if (parent?.object && parent.key === null && string !== null) {
        parent.key = string;
        const key = parent.names.tell(string, this.maskName(string));
        out += key === string ? token : JSON.stringify(key);
      } else if (hidden(value, keys) || keys === null && parent?.object && perhaps(value, parent.key)) {
        out += JSON.stringify(REDACTED3);
      } else if (depth + inside.length > MAX_DEPTH2) {
        out += JSON.stringify(TOO_DEEP);
        if (opens) skipping = 1;
        if (token === "{") objects++;
      } else if (string !== null) {
        const masked = this.walkString(string, limitStrings, depth + inside.length);
        out += masked === string ? token : JSON.stringify(masked);
      } else {
        out += token;
        if (opens) inside.push({ object: token === "{", key: null, under: keys, pair: token === "{" ? pairs[objects++] ?? null : null, names: new Names() });
      }
    }
    return out;
  }
  anyString(value, test, key = null, depth = 0, kind = null) {
    if (depth > 64) return false;
    if (typeof value === "string") return test(value, key, kind);
    if (value === null || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some((v) => this.anyString(v, test, key, depth + 1, kind));
    return Object.entries(value).some(([k, v]) => this.anyString(v, test, k, depth + 1, COMMAND_KEYS.get(kindOf(k)) ?? kind));
  }
  classify(args) {
    const a = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    const commands = [];
    const hides = [];
    const parts = [];
    this.anyString(a, (s, key, kind) => {
      if (kind !== null && kind !== "code" || ARGS_KEYS.has(kindOf(key))) parts.push(s);
      const command = kind === null ? "" : kind === "code" ? shellIn(s) : s;
      if (command === "") return false;
      commands.push(command);
      hides.push(this.commandHides(command, s));
      return false;
    });
    if (parts.length > 1 && commands.length > 0) {
      const joined = parts.join(" ");
      commands.push(joined);
      hides.push(this.commandHides(joined));
    }
    const hidesText = hides.includes("all") || this.anyString(a, (s, key, kind) => (kind === null || kind === "code" || !COMMAND_KEYS.has(kindOf(key))) && this.namesSensitive(s, key));
    const sensitive = hidesText || hides.includes("output");
    const expandsSecret = commands.some((c) => this.commandExpandsSecret(c));
    const dumpsSecrets = expandsSecret || commands.some((c) => this.commandDumpsSecrets(c));
    return { shell: commands.length > 0, sensitive, hidesText, dumpsSecrets, expandsSecret };
  }
  classifyPowerShell(args) {
    const commands = [];
    this.anyString(args, (s, _key, kind) => {
      const command = kind === null ? "" : kind === "code" ? shellIn(s) : s;
      if (command !== "") commands.push(command.slice(0, 65536));
      return false;
    });
    const hides = commands.map((c) => this.powerShellHides(c));
    const expandsSecret = commands.some((c) => variablesIn(c).some(isSecretVariable));
    const dumpsSecrets = expandsSecret || commands.some((c) => printsSecrets(c, isSecretVariable) || this.commandDumpsSecrets(c.replace(/\.(?:exe|cmd)\b/gi, "")));
    return { commands, hides: hides.includes("all") ? "all" : hides.includes("output") ? "output" : null, expandsSecret, dumpsSecrets };
  }
};
var PATCH_FILE = /^([\s\u0085]*)\*\*\* (?:Add|Update|Delete) File:[ \t]*(.+)$/i;
var PATCH_MOVE = /^[\s\u0085]*\*\*\* Move to:[ \t]*(.+)$/i;
function readPatch(r, text, cwd) {
  const isSecret2 = (path) => {
    const p = path.trim();
    if (r.isSensitivePath(p)) return true;
    return cwd !== null && !/^(?:[/\\~]|[A-Za-z]:)/.test(p) && r.isSensitivePath(join2(cwd, p));
  };
  const files = [];
  const before = [];
  let file;
  for (const line of text.split("\n")) {
    const start = PATCH_FILE.exec(line.trimEnd());
    if (start && (!file?.secret || start[1] === "")) {
      file = { head: [line], lines: [], secret: isSecret2(start[2]) };
      files.push(file);
      continue;
    }
    if (!file) {
      before.push(line);
      continue;
    }
    const move = PATCH_MOVE.exec(line.trimEnd());
    if (move && isSecret2(move[1])) file.secret = true;
    if (move && file.lines.length === 0 && file.head.length === 1) file.head.push(line);
    else file.lines.push(line);
  }
  if (files.length === 0 || before.some((l) => l.trim() !== "" && !/^\*\*\* (?:Begin Patch$|Environment ID:)/.test(l.trim()))) return null;
  const write2 = (withLines) => {
    const out = [before];
    files.forEach((f, i) => {
      out.push(f.head);
      let end = f.lines.length;
      if (i === files.length - 1) {
        while (end > 0 && f.lines[end - 1].trim() === "") end--;
        if (end > 0 && f.lines[end - 1].trimEnd() === "*** End Patch") end--;
        else end = f.lines.length;
      }
      const own2 = f.lines.slice(0, end);
      if (f.secret ? own2.some((l) => l.trim() !== "") : !withLines && own2.length > 0) {
        out.push([f.secret ? DROPPED : `[omitted: ${Buffer.byteLength(own2.join("\n"))} bytes]`]);
      } else out.push(own2);
      out.push(f.lines.slice(end));
    });
    return out.flat().join("\n");
  };
  return { text: write2(true), names: write2(false), secret: files.some((f) => f.secret) };
}
function patchIn(r, args, patch) {
  const command = patch && args !== null && typeof args === "object" ? args.command : void 0;
  return typeof command === "string" ? readPatch(r, command, patch.cwd) : null;
}
function byteLength(value) {
  try {
    const text = JSON.stringify(value);
    return text === void 0 ? 0 : Buffer.byteLength(text);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
var FAILED_ARGS = { value: { redaction_failed: true }, failed: true, sensitive: true, redacted: true };
var FAILED_RESULT = { value: { redaction_failed: true }, hashOnly: true };
var isMarker = (value) => value !== null && typeof value === "object" && Object.keys(value).length === 1 && Object.keys(value).every((k) => k === "redacted" || k === "redaction_failed");
var isWord = (text, from, to) => !/[\w\\/.-]$/.test(text.slice(Math.max(0, from - 1), from)) && !/^(?:[\w\\/-]|\.\w)/.test(text.slice(to, to + 2));
function maskedIn(text, left) {
  const values = [];
  const pieces = left.split(REDACTED3);
  let from = 0;
  for (const [i, piece] of pieces.entries()) {
    const next = i === pieces.length - 1 && piece === "" ? text.length : text.indexOf(piece, from);
    if (next < 0) break;
    if (i > 0) values.push(text.slice(from, next));
    from = next + piece.length;
  }
  return values;
}
function onTop(r, args, sent) {
  if (isMarker(sent.value)) return sent;
  const c = r.classifyPowerShell(args);
  if (c.hides === "all") return { value: { redacted: "sensitive_file" }, failed: false, sensitive: true, redacted: true };
  if (c.expandsSecret) return { value: { redacted: "secret_variable" }, failed: false, sensitive: true, redacted: true };
  const values = /* @__PURE__ */ new Set();
  let [hides, unclear] = [false, false];
  for (const command of c.commands) {
    const found = powerShellSecrets(command, isSecretVariable);
    unclear ||= found.unclear;
    const at2 = new Set(found.spans.map((s) => s.from));
    for (const value2 of new Set(found.spans.map((s) => command.slice(s.from, s.to)))) {
      values.add(value2);
      let times = 0;
      for (let i = command.indexOf(value2); i >= 0 && !hides; i = command.indexOf(value2, i + value2.length)) {
        const before2 = command.slice(Math.max(0, i - 200), i);
        hides = !isWord(command, i, i + value2.length) || ++times > 1 && value2.length < 8 || !at2.has(i) && (CAN_START.test(before2) || RUNS_TEXT.test(before2) || ASSIGNS.test(before2));
      }
      hides ||= SHELL_SIGNS.test(value2) || POWERSHELL_SIGNS.test(value2);
    }
    hides ||= found.spans.length > 0 && quotesIn(inBashQuotes(command)).open;
  }
  hides ||= unclear;
  const before = r.classifyPowerShell(sent.value).commands;
  const elsewhere = /* @__PURE__ */ new Set([...values, ...c.commands.flatMap((command, i) => maskedIn(command, before[i] ?? "")).filter((v) => v.length >= 8)]);
  const sorted = (from) => [...from].sort((a, b) => b.length - a.length);
  const [inCommand, inText] = [sorted(values), sorted(elsewhere)];
  let changed = false;
  const signs = (text) => (text.match(new RegExp(POWERSHELL_SIGNS, "g")) ?? []).join("");
  const without2 = (text, isCommand, before2) => {
    const secrets = isCommand ? inCommand : inText;
    if (text === HIDDEN || isCommand && hides) return HIDDEN;
    if (isCommand && text.includes(REDACTED3) && signs(text.replaceAll(REDACTED3, "")) !== signs(String(before2).replaceAll(REDACTED3, ""))) return HIDDEN;
    if (isCommand && [...text.matchAll(/\[REDACTED\]/g)].some((m) => RUNS_TEXT.test(text.slice(Math.max(0, m.index - 200), m.index)) || ASSIGNS.test(text.slice(Math.max(0, m.index - 200), m.index)) || /^[,#$[\x60][^\s"']/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 2)))) return HIDDEN;
    const rests = text.split(REDACTED3).length < 2 ? [] : [...text.matchAll(/([^\s"':=]*)\[REDACTED\]([^\s"':=]*)/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
    let out = text;
    let whole = !rests.some((rest) => secrets.some((v) => v.length > rest.length && v.includes(rest)));
    for (const v of secrets) {
      for (let i = out.indexOf(v); i >= 0 && whole; i = out.indexOf(v, i + v.length)) whole = isWord(out, i, i + v.length) && (isCommand || v.length >= 8);
      if (whole) out = out.replaceAll(v, () => REDACTED3);
    }
    if (isCommand) return whole ? out : HIDDEN;
    return unclear && /\S/.test(text) || !whole ? REDACTED3 : out;
  };
  const walk = (value2, before2, isCommand) => {
    if (typeof value2 === "string") {
      const out = without2(value2, isCommand, before2);
      changed ||= out !== value2;
      return out;
    }
    if (value2 === null || typeof value2 !== "object") return value2;
    const own2 = before2 !== null && typeof before2 === "object" ? Object.values(before2) : [];
    if (Array.isArray(value2)) return value2.map((v, i) => walk(v, own2[i], isCommand));
    return Object.fromEntries(Object.entries(value2).map(([k, v], i) => [k, walk(v, own2[i], isCommand || COMMAND_KEYS.has(kindOf(k)))]));
  };
  const value = walk(sent.value, args, false);
  if (byteLength(value) > MAX_ARGS_BYTES) return { value: { redacted: "too_large" }, failed: false, sensitive: sent.sensitive, redacted: true };
  return { ...sent, value, redacted: sent.redacted || changed };
}
function redactArgs(r, args, patch, shell = "sh") {
  try {
    if (shell === "powershell") return onTop(r, args, redactArgs(r, args, patch));
    const isObject2 = !!args && typeof args === "object" && !Array.isArray(args);
    const input = isObject2 ? args : {};
    const p = patchIn(r, input, patch);
    if (p) {
      for (const command of p.text.length <= MAX_ARG_STRING ? [p.text, p.names] : [p.names]) {
        const seen = { changed: p.secret || command !== p.text };
        const value = r.walk({ ...input, command }, true, 0, seen);
        if (byteLength(value) <= MAX_ARGS_BYTES) return { value, failed: false, sensitive: p.secret, redacted: seen.changed };
      }
      return { value: { redacted: "too_large" }, failed: false, sensitive: p.secret, redacted: true };
    }
    const c = r.classify(input);
    const hidesText = c.hidesText || patch !== void 0 && c.sensitive;
    if (hidesText && c.shell) return { value: { redacted: "sensitive_file" }, failed: false, sensitive: true, redacted: true };
    if (c.expandsSecret) return { value: { redacted: "secret_variable" }, failed: false, sensitive: true, redacted: true };
    for (const limit of SHRINK_STRING_LIMITS) {
      const seen = { changed: !isObject2 && args !== void 0 && args !== null, shell: c.shell };
      const masked = r.walk(input, limit, 0, seen, null, !patch);
      if (hidesText) {
        for (const [k, v] of Object.entries(masked)) {
          const keep = PATH_KEYS.has(k) || v === null || typeof v === "boolean" || typeof v === "number" || typeof v === "string" && v.length <= TEXT_PATH_MAX && !/[\r\n]/.test(v) && r.namesSensitive(v, k);
          if (!keep) {
            masked[k] = DROPPED;
            seen.changed = true;
          }
        }
      }
      if (c.sensitive && !hidesText && seen.changed) {
        if (JSON.stringify(r.walk(masked, limit, 0, { changed: false, shell: c.shell }, null, !patch)) !== JSON.stringify(masked)) return { value: { redacted: "sensitive_file" }, failed: false, sensitive: true, redacted: true };
      }
      if (byteLength(masked) <= MAX_ARGS_BYTES) return { value: masked, failed: false, sensitive: c.sensitive, redacted: seen.changed };
    }
    return { value: { redacted: "too_large" }, failed: false, sensitive: c.sensitive, redacted: true };
  } catch {
    return FAILED_ARGS;
  }
}
function redactResult(r, args, result, patch, shell = "sh") {
  try {
    if (shell === "powershell") {
      const c2 = r.classifyPowerShell(args);
      const sent = redactResult(r, args, result, patch);
      if (isMarker(sent.value) || c2.hides === null && !c2.dumpsSecrets) return sent;
      return { value: { redacted: c2.hides !== null ? "sensitive_file" : "environment_or_credentials" }, hashOnly: false };
    }
    const p = patchIn(r, args, patch);
    const c = p ? { sensitive: p.secret, dumpsSecrets: false } : r.classify(args);
    if (c.sensitive) return { value: { redacted: "sensitive_file" }, hashOnly: false };
    if (c.dumpsSecrets) return { value: { redacted: "environment_or_credentials" }, hashOnly: false };
    if (byteLength(result) > MAX_RESULT_BYTES) return { value: result, hashOnly: true };
    if (r.resultCarriesSensitive(result) || r.anyString(result, (s) => r.outputQuotesSensitive(s))) return { value: { redacted: "sensitive_file_in_output" }, hashOnly: false };
    const value = r.walk(result, false);
    return { value, hashOnly: byteLength(value) > MAX_RESULT_BYTES };
  } catch {
    return FAILED_RESULT;
  }
}
var REF2 = /^[^\u0000-\u001f\u007f]{1,256}$/;
var GIT_TIMEOUT_MS = 1e3;
function clean2(v) {
  const t = (v ?? "").trim();
  return REF2.test(t) ? t : null;
}
function gitEnv(env = process.env, home3 = realHome()) {
  const out = { PATH: env.PATH ?? env.Path ?? "", HOME: home3 };
  if (process.platform === "win32") {
    out.USERPROFILE = home3;
    if (env.SystemRoot) out.SystemRoot = env.SystemRoot;
  }
  return out;
}
function gitEmail(env = process.env, home3 = realHome()) {
  try {
    const out = execFileSync("git", ["config", "--global", "--get", "user.email"], { encoding: "utf8", timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], env: gitEnv(env, home3), cwd: home3, windowsHide: true });
    return clean2(out);
  } catch {
    return null;
  }
}
function osUser(computer) {
  try {
    const { username } = userInfo2();
    return clean2(computer === null ? username : storable(`${username}@${computer.replace(/[\u0000-\u001f\u007f]/g, " ")}`.slice(0, 256)));
  } catch {
    return null;
  }
}
function resolveUserRef(identity2, env = process.env, home3 = realHome(), computer = null) {
  if (identity2 === "git-email") return gitEmail(env, home3);
  if (identity2 === "os-user") return osUser(computer);
  return null;
}
import { Script } from "node:vm";
var JOB = "__stackdukeHookJob";
var script = new Script(`globalThis.${JOB}()`);
var TimeLimitError = class extends Error {
  constructor() {
    super("time_limit");
    this.name = "TimeLimitError";
  }
};
function withTimeLimit(job, ms) {
  const g = globalThis;
  g[JOB] = job;
  try {
    return script.runInThisContext({ timeout: ms });
  } catch (err) {
    if (err?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new TimeLimitError();
    throw err;
  } finally {
    delete g[JOB];
  }
}
var shown = (code) => code.replace(/[^\x21-\x7e]+/g, " ").trim().slice(0, 60) || "no code";
var KILL_SWITCH = "Stackduke blocked this call: the kill switch is engaged, or this agent is paused. Someone can release the kill switch in Stackduke under Settings, or resume the agent under Agents.";
var STOPPED_AFTER_APPROVAL = "Stackduke blocked this call: the kill switch is engaged or this agent is paused, or was since this call was approved. Try the call again. If it is blocked again, someone can release the kill switch in Stackduke under Settings, or resume the agent under Agents.";
function blockedReason(reason, ruleId, hidden2 = false) {
  switch (reason) {
    case "rule": {
      const which = ruleId !== null && /^[\w-]{1,64}$/.test(ruleId) ? ` The rule's ID is ${ruleId}.` : "";
      const part = hidden2 ? " Part of this call was hidden, as a secret or because it was too long. If the rule has a condition, Stackduke could not check it, and blocks to be safe." : "";
      return `Stackduke blocked this call: a rule blocks it.${part} If it should run, change the rule in Stackduke under Policies.${which}`;
    }
    case "default_deny":
      return `Stackduke blocked this call: no rule ${hidden2 ? "allowed it. Part of this call was hidden, so any rule that allows it only under a condition was not used." : "allows it yet."} If it should run, add a rule for it in Stackduke under Policies.`;
    case "kill_switch":
      return KILL_SWITCH;
    case "monthly_limit_reached":
      return "Stackduke blocked this call: the actions in your Stackduke plan for this month are used up. Calls are blocked until next month (UTC), a bigger plan or extra actions. See Plan and usage in Stackduke under Settings.";
    default:
      return `Stackduke blocked this call for a reason this plugin does not know (${shown(reason)}). Open the call in Stackduke to see more, or update the plugin.`;
  }
}
var isOutage = (code) => /_unavailable$|^http_5\d\d$|^internal_error$/.test(code);
var isKeyRefused = (code) => code === "invalid_token" || code === "missing_authorization";
function because(code, down = false) {
  if (isKeyRefused(code)) return "it does not accept this agent key.";
  if (isOutage(code)) return "it is not available right now.";
  switch (code) {
    case "token_scope":
      return "this key is not an agent key.";
    case "rate_limited":
      return "it got too many calls in the last minute.";
    case "tool_limit":
      return "this tool is new, and the workspace has no room for more tools.";
    case "payload_too_large":
      return "the call is too large.";
    case "invalid_json":
    case "invalid_request":
    case "invalid_input":
      return "it could not read the call.";
    case "invalid_arguments":
      return "the call's arguments are not plain data.";
    case "network_error":
      return "it could not be reached.";
    case "timeout":
      return "it did not answer in time.";
    case "bad_response":
      return "its answer could not be read.";
    case "redirect":
      return "the request was sent somewhere else on its way.";
    default:
      return down ? `it is not available right now (${shown(code)}).` : `it refused the call (${shown(code)}).`;
  }
}
function advice(code, newKey, down) {
  if (isKeyRefused(code) || code === "token_scope") return newKey;
  if (isOutage(code)) return "Try again in a minute.";
  switch (code) {
    case "rate_limited":
      return "Wait a minute, then try again.";
    case "payload_too_large":
      return "Try a smaller one.";
    case "invalid_json":
    case "invalid_request":
    case "invalid_input":
      return "If this happens with every call, check this computer's clock and update the plugin.";
    case "network_error":
      return "Check this computer's connection, then try again.";
    case "timeout":
    case "bad_response":
      return "Try again in a minute.";
    case "redirect":
      return "A proxy or a network sign-in page can do that.";
    case "tool_limit":
    case "invalid_arguments":
      return "";
    default:
      return down ? "Try again in a minute." : "Update the plugin if this goes on.";
  }
}
function notChecked(code, newKey, down = false) {
  return `Stackduke could not check this call, because ${because(code, down)} ${advice(code, newKey, down)}`.trim();
}
function approvalFailed(code, newKey, down = false) {
  if (isKeyRefused(code)) return `Stackduke held this call, and then no longer accepted this agent key. ${newKey}`;
  if (down || isOutage(code)) {
    return "Stackduke held this call, and then could not be reached to use the approval. Try the call again in a minute.";
  }
  switch (code) {
    case "kill_switch":
      return STOPPED_AFTER_APPROVAL;
    case "grant_expired":
      return "The approval for this call ran out before the call could run. Try it again to ask for a new approval.";
    case "grant_consumed":
      return "The approval for this call was used already, and it counts once. Try the call again to ask for a new approval.";
    case "action_mismatch":
      return "This call is not the one that was approved, so it did not run. Try it again to ask for a new approval.";
    case "invalid_state":
      return "This call is no longer waiting for approval in Stackduke, so it did not run. Try it again to ask for a new approval.";
    default:
      return `Stackduke held this call, and the approval could not be completed (${shown(code)}). Try the call again.`;
  }
}
function hookFailed(code, whole) {
  const why = () => {
    switch (code) {
      case "deadline":
        return whole ? "the hook did not finish checking it in time" : "the hook did not get all of it in time";
      case "too_large":
        return "the call is over 32 MiB, more than the hook reads";
      case "stdin":
        return "the hook could not read it";
      case "stopped":
        return "the hook was stopped from outside";
      case "crash":
        return "something went wrong in the hook";
      default:
        return "the hook is not set up correctly";
    }
  };
  return `Stackduke could not check this call, because ${why()}.`;
}
function noWait(seconds, ownTimeout) {
  const wait = seconds > 0 ? `wait longer than ${seconds} seconds for one` : "wait for one";
  const how = ownTimeout ? `first set the timeout of the PreToolUse hook to 600 in Claude Code's settings, then set the mode to enforce. See "Enforce mode" in the hook's README.` : "set the mode to enforce.";
  return `This call needs approval in Stackduke, and watch mode does not ${wait}. To wait for a person, ${how}`;
}
import { createHash, createHmac as createHmac2, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync as closeSync2, constants as constants2, futimesSync, lstatSync as lstatSync2, renameSync, rmdirSync, rmSync, unlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { join as join3 } from "node:path";
var ACTIVE_STALE_MS = 30 * 6e4;
var ORPHAN_AGE_MS = 24 * 60 * 6e4;
var ADOPT_MAX = 8;
var OUTBOX_MAX_FILES = 500;
var OUTBOX_MAX_BYTES = 64 * 1024 * 1024;
var MERGE_MAX_BYTES = 32 * 1024 * 1024;
var RECORDS_MAX_BYTES = 256 * 1024 * 1024;
var DOWN_FOR_MS = 3e4;
var SAVED_WATCH_MS = 7 * 24 * 60 * 6e4;
var SAVED_AGAIN_MS = 60 * 6e4;
var CLOCK_SLACK_MS = 5 * 6e4;
var NO_NAME_FOR_MS = 60 * 6e4;
var SWEEP_EVERY_MS = 10 * 6e4;
var WARNED_AGE_MS = 7 * 24 * 60 * 6e4;
var LOG_MAX_BYTES = 1024 * 1024;
var NOTE_MAX_BYTES = 1024;
var TICKET_MAX_BYTES = 1024 * 1024;
var CLAIM_MAX_BYTES = 1024 * 1024;
function ensureDir(path) {
  makeDir(path);
  try {
    chmodSync(path, 448);
  } catch {
  }
}
function writePrivate(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(tmp, text, { mode: 384, flag: "wx" });
  try {
    renameSync(tmp, path);
  } catch (err) {
    ignoreMissing(() => unlinkSync(tmp));
    throw err;
  }
}
function hashName(text) {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}
function ignoreMissing(task) {
  try {
    task();
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}
function mtime(path) {
  try {
    return lstatSync2(path).mtimeMs;
  } catch {
    return null;
  }
}
function size(path) {
  try {
    return lstatSync2(path).size;
  } catch {
    return 0;
  }
}
function readState(path, max = RECORDS_MAX_BYTES) {
  try {
    const s = JSON.parse(readRegular(path, max));
    return { items: Array.isArray(s.items) ? s.items : [], dropped: Number.isFinite(s.dropped) && s.dropped > 0 ? Math.floor(s.dropped) : 0 };
  } catch {
    return null;
  }
}
function readTicket(path) {
  return JSON.parse(readRegular(path, TICKET_MAX_BYTES));
}
var HookLog = class {
  constructor(dir) {
    this.dir = dir;
  }
  dir;
  write(event, code) {
    try {
      ensureDir(this.dir);
      const path = join3(this.dir, "hook.log");
      if (size(path) > LOG_MAX_BYTES) renameSync(path, `${path}.1`);
      const { fd } = openRegular(path, constants2.O_WRONLY | constants2.O_APPEND | constants2.O_CREAT);
      try {
        writeSync(fd, `${(/* @__PURE__ */ new Date()).toISOString()} ${event} ${code.replace(/[\r\n]+/g, " ").slice(0, 300)}
`);
      } finally {
        closeSync2(fd);
      }
    } catch {
    }
  }
};
var TaggedNote = class {
  constructor(dir, name, gateway, key, maxBytes = NOTE_MAX_BYTES) {
    this.name = name;
    this.gateway = gateway;
    this.key = key;
    this.maxBytes = maxBytes;
    this.dir = dir;
    this.path = join3(dir, key ? `${name}-${this.hmac(key, "file").toString("hex").slice(0, 16)}` : name);
  }
  name;
  gateway;
  key;
  maxBytes;
  path;
  dir;
  hmac(key, ...what) {
    return createHmac2("sha256", key).update(JSON.stringify(["stackduke-hook", this.name, this.gateway, ...what])).digest();
  }
  read() {
    try {
      const { says: says2, at: at2, tag } = JSON.parse(readRegular(this.path, this.maxBytes));
      if (!this.key || typeof says2 !== "string" || typeof at2 !== "number" || typeof tag !== "string") return null;
      return timingSafeEqual(Buffer.from(tag, "hex"), this.hmac(this.key, says2, at2)) ? { says: says2, at: at2 } : null;
    } catch {
      return null;
    }
  }
  write(says2, at2) {
    if (!this.key) return;
    try {
      ensureDir(this.dir);
      writePrivate(this.path, JSON.stringify({ says: says2, at: at2, tag: this.hmac(this.key, says2, at2).toString("hex") }));
    } catch {
    }
  }
  clear() {
    try {
      ignoreMissing(() => unlinkSync(this.path));
    } catch {
    }
  }
};
var Health = class {
  constructor(dir, gateway, key, now = Date.now) {
    this.now = now;
    this.note = new TaggedNote(dir, "down-until", gateway, key);
  }
  now;
  note;
  isDown() {
    const until = this.note.read()?.at ?? 0;
    const now = this.now();
    return until > now && until <= now + DOWN_FOR_MS;
  }
  markDown(forMs = DOWN_FOR_MS) {
    if (!this.isDown()) this.note.write("down", this.now() + forMs);
  }
  clear() {
    this.note.clear();
  }
};
var ServerModeFile = class {
  constructor(dir, gateway, key, now = Date.now) {
    this.now = now;
    this.note = new TaggedNote(dir, "server-mode", gateway, key);
  }
  now;
  note;
  read() {
    return this.saved()?.mode;
  }
  saved() {
    const note = this.note.read();
    if (!note || note.says !== "watch" && note.says !== "enforce") return void 0;
    const age = this.now() - note.at;
    return age <= SAVED_WATCH_MS && age >= -CLOCK_SLACK_MS ? { mode: note.says, age } : void 0;
  }
  write(mode2) {
    const saved = this.saved();
    if (saved?.mode !== mode2 || saved.age > SAVED_AGAIN_MS) this.note.write(mode2, this.now());
  }
};
var NoComputerName = class {
  constructor(dir, gateway, key, now = Date.now) {
    this.now = now;
    this.note = new TaggedNote(dir, "no-computer-name", gateway, key);
  }
  now;
  note;
  holds() {
    const until = this.note.read()?.at ?? 0;
    const now = this.now();
    return until > now && until <= now + NO_NAME_FOR_MS;
  }
  write() {
    this.note.write("refused", this.now() + NO_NAME_FOR_MS);
  }
};
var Warnings = class {
  constructor(dir, now = Date.now) {
    this.now = now;
    this.dir = join3(dir, "warned");
  }
  now;
  dir;
  once(about) {
    try {
      ensureDir(this.dir);
      writeFileSync(join3(this.dir, `once-${about}`), "", { mode: 384, flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }
  first(session, about = "", unsaved = false) {
    try {
      const now = this.now();
      ensureDir(this.dir);
      const path = join3(this.dir, hashName(session === null ? `day ${about}${new Date(now).toISOString().slice(0, 10)}` : `session ${about}${session}`));
      writeFileSync(path, "", { mode: 384, flag: "wx" });
      utimesSync(path, now / 1e3, now / 1e3);
      for (const name of list(this.dir)) {
        const m = name.startsWith("once-") ? null : mtime(join3(this.dir, name));
        if (m !== null && now - m > WARNED_AGE_MS) ignoreMissing(() => unlinkSync(join3(this.dir, name)));
      }
      return true;
    } catch (err) {
      return unsaved && err.code !== "EEXIST";
    }
  }
};
function unknownRecord(actionId, errorCode3) {
  return { actionId, propose: null, result: { status: "unknown", resultHash: null, errorCode: errorCode3, durationMs: null }, content: null, storeContent: false };
}
var TicketStore = class {
  constructor(root) {
    this.root = root;
  }
  root;
  get sessionsDir() {
    return join3(this.root, "sessions");
  }
  sessionDir(session) {
    return join3(this.sessionsDir, hashName(session));
  }
  file(session, callId) {
    return join3(this.sessionDir(session), `${hashName(callId)}.json`);
  }
  ensureSession(session) {
    ensureDir(this.sessionDir(session));
  }
  put(session, callId, entry2) {
    ensureDir(this.sessionDir(session));
    let text = JSON.stringify(entry2);
    if (Buffer.byteLength(text) > TICKET_MAX_BYTES) text = JSON.stringify({ ...entry2, argHashes: void 0, replaceable: void 0 });
    writePrivate(this.file(session, callId), text);
  }
  get(session, callId) {
    try {
      return readTicket(this.file(session, callId));
    } catch {
      return null;
    }
  }
  remove(session, callId) {
    try {
      ignoreMissing(() => unlinkSync(this.file(session, callId)));
    } catch {
    }
  }
  drain(session) {
    const dir = this.sessionDir(session);
    const out = [];
    for (const name of list(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        out.push(readTicket(join3(dir, name)));
      } catch {
      }
    }
    rmSync(dir, { recursive: true, force: true });
    return out;
  }
  sweep(now, maxAgeMs = ORPHAN_AGE_MS) {
    const out = [];
    for (const session of list(this.sessionsDir)) {
      const dir = join3(this.sessionsDir, session);
      const names = list(dir);
      for (const name of names) {
        const path = join3(dir, name);
        const m = mtime(path);
        if (m === null || now - m <= (name.includes(".tmp-") ? 60 * 6e4 : maxAgeMs)) continue;
        if (name.endsWith(".json")) {
          try {
            out.push(readTicket(path));
          } catch {
          }
        }
        ignoreMissing(() => unlinkSync(path));
      }
      const dm = mtime(dir);
      if (list(dir).length === 0 && dm !== null && now - dm > 60 * 6e4) {
        try {
          rmdirSync(dir);
        } catch {
        }
      }
    }
    return out;
  }
};
var FileBuffer = class _FileBuffer {
  constructor(dir, adopt = [], seed = null, refresh = () => {
  }) {
    this.adopt = adopt;
    this.seed = seed;
    this.refresh = refresh;
    this.dir = dir;
    this.own = join3(dir, `active-${randomUUID()}.json`);
  }
  adopt;
  seed;
  refresh;
  dir;
  own;
  failed = false;
  static outboxDir(stateDir) {
    return join3(stateDir, "outbox");
  }
  static adoptable(dir, sessionsDir, now = Date.now(), max = ADOPT_MAX) {
    const found = [];
    for (const name of list(dir)) {
      if (name.includes(".tmp-")) continue;
      const path = join3(dir, name);
      const m = mtime(path);
      if (m === null) continue;
      let take = false;
      if (/^outbox-[0-9a-f-]+\.json$/.test(name)) take = true;
      else if (/^(active-[0-9a-f-]+\.json|.*\.claim-.*)$/.test(name)) take = now - m > ACTIVE_STALE_MS;
      else {
        const p = /^pending-([0-9a-f]{32})-[0-9a-f-]+\.json$/.exec(name);
        if (p) take = now - m > ORPHAN_AGE_MS || mtime(join3(sessionsDir, p[1])) === null;
      }
      if (take) found.push({ path, mtime: m });
    }
    return found.sort((a, b) => a.mtime - b.mtime).slice(0, max).map((f) => f.path);
  }
  static claimDropped(dir, max = 32) {
    let total = 0;
    let left = CLAIM_MAX_BYTES;
    for (const name of list(dir).filter((n) => /^outbox-[0-9a-f-]+\.json$/.test(n)).slice(0, max)) {
      const path = join3(dir, name);
      const bytes = size(path);
      if (bytes > left) continue;
      left -= bytes;
      const peek = readState(path, bytes);
      if (!peek || peek.dropped === 0) continue;
      const claim = `${path}.claim-${process.pid}-${randomUUID()}`;
      try {
        renameSync(path, claim);
      } catch {
        continue;
      }
      const state = readState(claim, bytes);
      if (state) {
        if (state.items.length > 0) _FileBuffer.writeRecords(dir, { items: state.items, dropped: 0 });
        total += state.dropped;
      }
      ignoreMissing(() => unlinkSync(claim));
    }
    return total;
  }
  async load() {
    const items = [...this.seed?.items ?? []];
    let dropped = this.seed?.dropped ?? 0;
    const claimed = [];
    let bytes = 0;
    for (const path of this.adopt) {
      const more = size(path);
      if (bytes > 0 && bytes + more > MERGE_MAX_BYTES) continue;
      const claim = `${path}.claim-${process.pid}-${randomUUID()}`;
      try {
        renameSync(path, claim);
      } catch {
        continue;
      }
      claimed.push(claim);
      bytes += more;
      const state2 = readState(claim);
      if (state2) {
        for (const item of state2.items) {
          const propose = item?.propose;
          if (propose && typeof propose.context === "object" && propose.context !== null) this.refresh(propose);
        }
        items.push(...state2.items);
        dropped += state2.dropped;
      } else {
        dropped++;
      }
    }
    if (claimed.length === 0 && items.length === 0 && dropped === 0) return null;
    const state = { items, dropped };
    await this.save(state);
    for (const claim of claimed) ignoreMissing(() => unlinkSync(claim));
    return state;
  }
  async save(state) {
    if (state.items.length === 0 && !(state.dropped > 0)) {
      ignoreMissing(() => unlinkSync(this.own));
      return;
    }
    try {
      ensureDir(this.dir);
      writePrivate(this.own, JSON.stringify(state));
    } catch (err) {
      this.failed = true;
      throw err;
    }
  }
  handOn(pendingFor) {
    const to = join3(this.dir, pendingFor ? `pending-${hashName(pendingFor)}-${randomUUID()}.json` : `outbox-${randomUUID()}.json`);
    try {
      renameSync(this.own, to);
    } catch {
      return null;
    }
    this.own = to;
    return to;
  }
  static writeRecords(dir, state) {
    if (state.items.length === 0 && !(state.dropped > 0)) return;
    ensureDir(dir);
    writePrivate(join3(dir, `outbox-${randomUUID()}.json`), JSON.stringify(state));
  }
  static cap(dir, maxFiles = OUTBOX_MAX_FILES, maxBytes = OUTBOX_MAX_BYTES) {
    const files = list(dir).filter((n) => /^outbox-[0-9a-f-]+\.json$/.test(n)).map((n) => ({ path: join3(dir, n), mtime: mtime(join3(dir, n)) ?? 0, size: size(join3(dir, n)) })).sort((a, b) => a.mtime - b.mtime);
    let bytes = files.reduce((sum, f) => sum + f.size, 0);
    if (files.length <= maxFiles && bytes <= maxBytes) return 0;
    let drop = 0;
    while (drop < files.length && (files.length - drop >= maxFiles || bytes > maxBytes)) bytes -= files[drop++].size;
    let dropped = 0;
    for (const f of files.slice(0, drop)) {
      const s = readState(f.path);
      ignoreMissing(() => unlinkSync(f.path));
      dropped += s ? s.items.length + s.dropped : 1;
    }
    _FileBuffer.writeRecords(dir, { items: [], dropped });
    return dropped;
  }
  static cleanTemp(dir, now) {
    for (const name of list(dir)) {
      if (!name.includes(".tmp-")) continue;
      const m = mtime(join3(dir, name));
      if (m !== null && now - m > 60 * 6e4) ignoreMissing(() => unlinkSync(join3(dir, name)));
    }
  }
};
function sweepDue(stateDir, now) {
  const path = join3(stateDir, "last-sweep");
  const m = mtime(path);
  if (m !== null && now - m < SWEEP_EVERY_MS) return false;
  try {
    ensureDir(stateDir);
    const { fd } = openRegular(path, constants2.O_WRONLY | constants2.O_CREAT);
    try {
      futimesSync(fd, now / 1e3, now / 1e3);
    } finally {
      closeSync2(fd);
    }
  } catch {
    return false;
  }
  return true;
}
var REQUEST_TIMEOUT_MS = 5e3;
var CLAIM_BACKOFF_MS = 250;
var CLAIM_ATTEMPTS = 3;
var REDACTION_LIMIT_MS = 3e3;
var START_MARGIN_MS = 5e3;
function beforeOverheadMs(cfg) {
  const backoff = CLAIM_BACKOFF_MS * (2 ** (CLAIM_ATTEMPTS - 1) - 1);
  return cfg.proposeTimeoutMs * 2 + REQUEST_TIMEOUT_MS * (CLAIM_ATTEMPTS + 2) + backoff + START_MARGIN_MS;
}
function holdWaitMs(cfg) {
  return Math.min(cfg.holdWaitSeconds * 1e3, cfg.hookTimeoutSeconds * 1e3 - beforeOverheadMs(cfg));
}
function enforceDeadlineMs(cfg) {
  const limit = cfg.hookTimeoutSeconds * 1e3;
  const worst = Math.max(0, holdWaitMs(cfg)) + beforeOverheadMs(cfg) - START_MARGIN_MS;
  return Math.min(limit - Math.min(2e3, limit / 5), Math.max(worst + 1e3, limit - 1e4));
}
var WATCH_DEADLINE_MS = 14e3;
var SDK_PROPOSE_MS = 5e3;
var SDK_REPORT_MS = 2e3;
function closedWorstMs() {
  return 1e3 + GIT_TIMEOUT_MS + REDACTION_LIMIT_MS + SDK_PROPOSE_MS + SDK_REPORT_MS;
}
function slowLimitFits(cfg) {
  return cfg.shortByDefault === true && cfg.hookTimeoutSeconds * 1e3 - 2e3 >= closedWorstMs();
}
function closedDeadlineMs(cfg) {
  const limit = cfg.hookTimeoutSeconds * 1e3;
  return Math.max(enforceDeadlineMs(cfg), Math.min(WATCH_DEADLINE_MS, limit - Math.min(1e3, limit / 5)));
}
var CHANGED_ARGS = "ran_with_changed_arguments";
function fingerprint(args, actionId) {
  try {
    const sorted = (_, v) => v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v;
    const text = JSON.stringify(args, sorted);
    return createHash2("sha256").update(`${actionId}
${text}`).digest("hex");
  } catch {
    return null;
  }
}
var fixed = (call2) => call2.fixedArgs === void 0 ? call2.args : call2.fixedArgs;
function fingerprints(call2, actionId) {
  const args = fixed(call2);
  if (!call2.replaceable || args === null || typeof args !== "object") return null;
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, fingerprint(v, `${actionId} ${k}`)]));
}
function isChanged(entry2, call2) {
  const id = entry2.ticket.actionId;
  if (!entry2.argsHash || fingerprint(fixed(call2), id) === entry2.argsHash) return false;
  const after2 = fingerprints(call2, id);
  const before = entry2.argHashes;
  if (!before || !after2) return true;
  const own2 = (o, k) => o && Object.hasOwn(o, k) ? o[k] : void 0;
  const byHarness = (k) => own2(call2.replaced, k) !== void 0 && own2(call2.replaced, k) === own2(entry2.replaceable, k);
  const names = Object.keys(after2);
  return names.length !== Object.keys(before).length || names.some((k) => !Object.hasOwn(before, k) || after2[k] !== before[k] && !byHarness(k));
}
var SHORT = /[\u0000-\u001f\u007f]/g;
var short = (s, max) => storable(s.replace(SHORT, " ").slice(0, max)) || "?";
var shellOf = (tool) => tool === "PowerShell" ? "powershell" : "sh";
var toolName = (tool) => short(tool, 200);
function requestPath(input) {
  try {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new URL(url).pathname;
  } catch {
    return "";
  }
}
function errorCode2(err) {
  if (err instanceof StackdukeError) return err.code;
  return err instanceof Error ? err.name : "unknown_error";
}
var UNREACHED = { cause: "unreached", says: "Stackduke did not record a call: it could not be reached, and the call could not be kept on this computer to send later." };
var HookCore = class {
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.log = new HookLog(cfg.stateDir);
    this.tickets = new TicketStore(cfg.stateDir);
    this.outboxDir = FileBuffer.outboxDir(cfg.stateDir);
    try {
      this.token = readToken(cfg);
    } catch (err) {
      this.log.write("token", err instanceof ConfigError ? err.code : errorCode2(err));
      this.tokenProblem = err instanceof ConfigError ? err.message : "The key could not be read.";
    }
    this.health = new Health(cfg.stateDir, cfg.apiUrl, this.token, this.now);
    this.serverModes = new ServerModeFile(cfg.stateDir, cfg.apiUrl, this.token, this.now);
    this.noName = new NoComputerName(cfg.stateDir, cfg.apiUrl, this.token, this.now);
    this.warnings = new Warnings(cfg.stateDir, this.now);
    this.redactor = new Redactor({ ...cfg.redaction, literals: this.token ? [this.token] : [], sensitiveFiles: [cfg.tokenFile, cfg.configFile].filter((f) => !!f) }, (code) => this.log.write("config", code));
  }
  cfg;
  deps;
  log;
  tickets;
  redactor;
  outboxDir;
  health;
  serverModes;
  noName;
  warnings;
  token;
  tokenProblem;
  now;
  userRefMemo;
  bareUserRefMemo;
  computerMemo;
  lost = null;
  stopped = null;
  answer = null;
  get mode() {
    return this.cfg.mode;
  }
  fetcher(live, skips) {
    const base3 = this.deps.fetch ?? fetch;
    let reached = false;
    const marks2 = (input) => live && requestPath(input).endsWith("/v1/actions/propose");
    return async (input, init) => {
      if (skips && !reached && this.health.isDown()) throw new TypeError("stackduke_marked_down");
      let res;
      try {
        res = await base3(input, init);
      } catch (err) {
        if (marks2(input)) this.health.markDown();
        throw err;
      }
      if (marks2(input) && this.mode === "watch") this.answer = { status: res.status, body: res.clone().text().catch(() => "") };
      if (res.status === 503) {
        if (marks2(input)) this.health.markDown();
      } else if (res.status < 500 && res.status !== 408 && res.status !== 429) {
        reached = true;
        this.health.clear();
      }
      return res;
    };
  }
  get userRef() {
    if (this.userRefMemo === void 0) this.userRefMemo = this.refFor(this.computer);
    return this.userRefMemo;
  }
  get personMissing() {
    return this.cfg.identity === "git-email" && this.userRefMemo === null;
  }
  get bareUserRef() {
    if (this.bareUserRefMemo === void 0) this.bareUserRefMemo = this.refFor(null);
    return this.bareUserRefMemo;
  }
  refFor(computer) {
    return resolveUserRef(this.cfg.identity, this.deps.env ?? process.env, this.deps.home, computer);
  }
  get computer() {
    if (this.computerMemo === void 0) {
      const name = computerName2(this.cfg.computerName);
      const key = name !== null && holdsKey(name, this.token);
      if (key) this.log.write("config", "key_in_computer_name");
      this.computerMemo = key ? null : name;
    }
    return this.computerMemo;
  }
  client(buffer, call2, holdMs, live) {
    const failsClosed = this.failsClosed;
    const slow = live && this.takesLonger;
    return new Stackduke({ apiKey: this.token, baseUrl: this.cfg.apiUrl, mode: this.cfg.mode, holdTimeoutMs: Math.max(1, holdMs), ...slow ? {} : { proposeTimeoutMs: this.cfg.proposeTimeoutMs }, requestTimeoutMs: REQUEST_TIMEOUT_MS, pollIntervalMs: this.deps.pollIntervalMs ?? 2e3, retryBaseMs: CLAIM_BACKOFF_MS, autoRetry: false, computerName: this.computer !== null && !this.noName.holds() ? this.computer : false, buffer, context: () => ({ sessionId: storable(call2.session.slice(0, 256)) || null, runId: call2.runId ? storable(call2.runId.slice(0, 256)) : null, userRef: this.userRef }), integration: { name: this.cfg.client ?? HOOK_NAME, version: HOOK_VERSION }, knownServerMode: failsClosed ? "enforce" : "watch", logger: { warn: (m) => this.log.write("sdk", m) }, fetch: this.fetcher(live, !failsClosed) });
  }
  redact(event, job, failed) {
    try {
      return withTimeLimit(job, REDACTION_LIMIT_MS);
    } catch (err) {
      this.log.write(event, err instanceof TimeLimitError ? "redaction_timeout" : "redaction_failed");
      return failed;
    }
  }
  async before(call2, tell = () => {
  }) {
    const deny = (reason) => {
      const v = { decision: "deny", reason };
      tell(v);
      return v;
    };
    this.lost = null;
    this.answer = null;
    this.stopped = null;
    const { holdMs } = this;
    let sd;
    let buffer;
    let name = toolName(call2.tool);
    let args;
    let argsRedacted;
    try {
      const dropped = FileBuffer.claimDropped(this.outboxDir);
      buffer = new FileBuffer(this.outboxDir, [], dropped > 0 ? { items: [], dropped } : null);
      sd = this.client(buffer, call2, holdMs, true);
      const red = this.redact("before", () => redactArgs(this.redactor, call2.args, call2.patch, shellOf(call2.tool)), FAILED_ARGS);
      if (red.failed) this.log.write("before", "redaction_failed");
      args = red.value;
      argsRedacted = red.redacted;
      const shown2 = this.redact("before", () => this.redactor.toolName(name, this.token), "[REDACTED]");
      if (shown2 !== name) argsRedacted = true;
      name = shown2;
    } catch (err) {
      return this.fault("before", err, tell);
    }
    let decided = null;
    let ticket;
    try {
      ticket = await sd.begin({ server: this.cfg.server, name }, args, { onDecision: (d) => {
        decided = d;
        this.stopped = d === "allow" ? null : d;
        this.rememberMode(sd);
      }, waitForHold: holdMs > 0, argsRedacted });
      this.stopped = null;
    } catch (err) {
      const code = err instanceof StackdukeBlockedError ? `${err.code} ${short(err.reason, 60)}` : errorCode2(err);
      const verdict = this.refusal(err, decided, holdMs, argsRedacted);
      if (!verdict) {
        const v = this.fault("before", err, tell);
        await this.settle(sd, buffer, false);
        return v;
      }
      if (JSON.stringify(args).includes(HIDDEN)) verdict.reason += ` The command was hidden, because of a secret in it. ${HIDDEN_HINT}`;
      deny(verdict.reason);
      this.log.write("before", `${verdict.event} ${code}`);
      await this.settle(sd, buffer, false);
      return { decision: "deny", reason: verdict.reason };
    }
    try {
      if (ticket.recorded) {
        this.tickets.ensureSession(call2.session);
        await sd.persisted();
        let pendingFile = null;
        if (ticket.buffered) pendingFile = buffer.handOn(call2.session);
        else buffer.handOn(null);
        this.tickets.put(call2.session, call2.callId, { ticket, pendingFile, tool: toolName(call2.tool), startedAt: new Date(this.now()).toISOString(), argsHash: fingerprint(fixed(call2), ticket.actionId), argHashes: fingerprints(call2, ticket.actionId) ?? void 0, replaceable: call2.replaceable });
      } else {
        await sd.persisted();
        buffer.handOn(null);
      }
    } catch (err) {
      this.log.write("before", `state ${errorCode2(err)}`);
      if (this.mode === "enforce") {
        const v = deny(`The Stackduke hook could not save its state in ${this.cfg.stateDir}, so this call is not allowed.`);
        await sd.finish(ticket, { status: "not_run" });
        await this.settle(sd, buffer, false);
        return v;
      }
    }
    await sd.persisted();
    if (this.mode === "watch") this.lost = await this.whyLost(ticket, buffer.failed);
    return { decision: "allow" };
  }
  async whyLost(ticket, notKept) {
    if (ticket.buffered) return notKept ? UNREACHED : null;
    const { status = 0, body = "" } = this.answer ?? {};
    const text = await body;
    const answer = (() => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })();
    if (ticket.recorded) {
      return answer?.data?.reason !== "monthly_limit_reached" ? null : { cause: "limit", says: "Stackduke is not recording: the actions in your Stackduke plan for this month are used up. Calls run, and are not recorded, until next month (UTC), a bigger plan or extra actions." };
    }
    if (status === 0) return UNREACHED;
    const given = answer?.error?.code;
    const code = status === 401 ? "invalid_token" : status < 400 ? "redirect" : typeof given === "string" && given !== "" ? given : `http_${status}`;
    if (isKeyRefused(code) || code === "token_scope") return { cause: "key", says: `Stackduke is not recording: ${because(code)} ${this.newKey} Until then calls run, and are neither checked nor recorded.` };
    return { cause: "refused", says: `Stackduke did not record a call, because ${because(code)} The call runs.` };
  }
  get newKey() {
    const { tokenFile } = this.cfg;
    return `Make a new key for this agent in Stackduke and ${tokenFile ? `save it in ${tokenFile}` : "paste it with /plugin configure"}.`;
  }
  async after(call2) {
    let changed = false;
    try {
      const entry2 = this.tickets.get(call2.session, call2.callId);
      const own2 = entry2?.pendingFile ?? null;
      const others2 = FileBuffer.adoptable(this.outboxDir, this.tickets.sessionsDir, this.now()).filter((f) => f !== own2);
      const adopt = own2 ? [own2, ...others2] : others2;
      const buffer = new FileBuffer(this.outboxDir, adopt, null, ({ context }) => {
        if (context.userRef) context.userRef = context.computerName ? this.userRef : this.bareUserRef;
      });
      const sd = this.client(buffer, call2, 0, false);
      changed = !!entry2 && isChanged(entry2, call2);
      if (!entry2) {
        this.log.write("after", "no_ticket");
      } else if (changed) {
        this.log.write("after", CHANGED_ARGS);
        await sd.finish(entry2.ticket, { status: "unknown", errorCode: CHANGED_ARGS, durationMs: call2.durationMs ?? null });
      } else if (call2.ok !== false) {
        const red = this.redact("after", () => redactResult(this.redactor, call2.args, call2.result, call2.patch, shellOf(call2.tool)), FAILED_RESULT);
        const end = { value: red.value, hashOnly: red.hashOnly, durationMs: call2.durationMs ?? null };
        await sd.finish(entry2.ticket, call2.ok ? { status: "succeeded", ...end } : { status: "unknown", errorCode: call2.errorCode, ...end });
      } else {
        await sd.finish(entry2.ticket, { status: "failed", errorCode: call2.errorCode, durationMs: call2.durationMs ?? null });
      }
      await this.settle(sd, buffer, true);
      this.rememberName(sd);
      if (entry2) this.tickets.remove(call2.session, call2.callId);
      this.sweep();
    } catch (err) {
      this.log.write("after", `fault ${errorCode2(err)}`);
    }
    return changed;
  }
  async end(session) {
    try {
      const left = this.tickets.drain(session);
      this.closeOrphans(left);
      if (left.length > 0) this.log.write("end", `closed ${left.length}`);
    } catch (err) {
      this.log.write("end", `fault ${errorCode2(err)}`);
    }
  }
  closeOrphans(entries) {
    const items = entries.filter((e) => e.ticket?.recorded && !e.ticket.buffered).map((e) => unknownRecord(e.ticket.actionId, "no_post_event"));
    FileBuffer.writeRecords(this.outboxDir, { items, dropped: 0 });
  }
  sweep() {
    try {
      const now = this.now();
      if (!sweepDue(this.cfg.stateDir, now)) return;
      const orphans = this.tickets.sweep(now);
      this.closeOrphans(orphans);
      const capped = FileBuffer.cap(this.outboxDir);
      FileBuffer.cleanTemp(this.outboxDir, now);
      if (orphans.length > 0 || capped > 0) this.log.write("sweep", `orphans ${orphans.length} capped ${capped}`);
    } catch (err) {
      this.log.write("sweep", `fault ${errorCode2(err)}`);
    }
  }
  async settle(sd, buffer, flush) {
    try {
      if (flush) {
        let timer;
        await Promise.race([sd.flush(), new Promise((resolve2) => {
          timer = setTimeout(resolve2, this.deps.flushBudgetMs ?? 2e3);
        })]);
        clearTimeout(timer);
      }
      await sd.persisted();
      buffer.handOn(null);
    } catch (err) {
      this.log.write("settle", errorCode2(err));
    }
  }
  rememberMode(sd) {
    this.rememberName(sd);
    if (this.mode === "watch" && sd.serverMode) this.serverModes.write(sd.serverMode);
  }
  rememberName(sd) {
    if (sd.computerNameRefused && !this.noName.holds()) this.noName.write();
  }
  refusal(err, decided, holdMs, hidden2) {
    const reason = this.denyReason(err, holdMs, hidden2);
    if (reason) return { reason, event: "deny" };
    if (decided === "hold" || decided === "block") {
      return { reason: approvalFailed(errorCode2(err), this.newKey, err instanceof StackdukeUnavailableError), event: `deny_after_${decided}` };
    }
    if (this.mode === "watch" && (err instanceof StackdukeRequestError || err instanceof StackdukeInvalidArgumentsError || err instanceof StackdukeUnavailableError)) {
      return { reason: this.uncheckedReason(err), event: "deny_fail_closed" };
    }
    return null;
  }
  denyReason(err, holdMs, hidden2) {
    if (err instanceof StackdukeBlockedError) return blockedReason(err.reason, err.ruleId, hidden2);
    if (err instanceof StackdukeDeniedError) return `A person denied this call in Stackduke${err.reason ? `: ${short(err.reason, 300)}` : "."}`;
    if (err instanceof StackdukeApprovalTimeoutError) {
      if (holdMs > 0) return "Nobody approved this call in Stackduke in time, so it did not run. Try it again to ask for a new approval.";
      return this.mode === "watch" ? noWait(0, this.ownTimeout) : "This call needs approval in Stackduke, and the hook's timeout is too short to wait for one. Raise the hook's timeout and hookTimeoutSeconds.";
    }
    return null;
  }
  get ownTimeout() {
    return this.cfg.configFile !== void 0 && this.cfg.client !== CODEX_NAME;
  }
  get outOfTime() {
    if (this.stopped === "block") return "Stackduke blocked this call. The hook ran out of time before it could say why.";
    if (this.stopped === null) return null;
    return noWait(this.holdMs <= 0 ? 0 : this.ownTimeout ? Math.round(closedDeadlineMs(this.cfg) / 1e3) : WATCH_DEADLINE_MS / 1e3, this.ownTimeout);
  }
  get failsClosed() {
    return this.mode === "enforce" || this.serverModes.read() !== "watch";
  }
  get holdMs() {
    return holdWaitMs(this.takesLonger ? { ...this.cfg, proposeTimeoutMs: SDK_PROPOSE_MS } : this.cfg);
  }
  get takesLonger() {
    return this.mode === "watch" && this.failsClosed && slowLimitFits(this.cfg);
  }
  get whyClosed() {
    if (this.tokenProblem) return `the hook has no key to ask with. ${this.tokenProblem.replace(/\.$/, "")}`;
    return this.serverModes.read() === "enforce" ? "this workspace does not let unchecked calls run" : "this workspace has not said lately that unchecked calls may run";
  }
  uncheckedReason(err) {
    if (this.tokenProblem) return `Stackduke could not check this call, because the hook has no agent key it can use. ${this.tokenProblem}`;
    const known = err instanceof StackdukeError;
    const what = known ? notChecked(err.code, this.newKey, err instanceof StackdukeUnavailableError) : hookFailed("crash", true);
    if (known && isKeyRefused(err.code)) return what;
    const why = this.mode === "enforce" ? "Enforce mode does not let unchecked calls run" : this.whyClosed.replace(/^t/, "T");
    const first = this.mode === "watch" && this.serverModes.read() === void 0 ? " After an install, or with a new key, this computer has to reach Stackduke once first." : "";
    return `${what} ${why}.${first}`;
  }
  fault(event, err, tell) {
    const closed = this.failsClosed;
    const v = closed ? { decision: "deny", reason: this.uncheckedReason(err) } : { decision: "allow" };
    if (!closed) this.lost = { cause: "fault", says: "Stackduke did not record a call: something went wrong in the hook. The call runs." };
    if (closed) tell(v);
    this.log.write(event, `fault ${errorCode2(err)}`);
    if (closed && this.mode === "watch") this.log.write(event, `deny_fail_closed ${errorCode2(err)}`);
    return v;
  }
};
var PATH = "/v1/tools/definitions";
var MAX_ITEMS2 = 20;
var MAX_TOOLS = 200;
var REQUEST_TIMEOUT_MS2 = 5e3;
var ANNOUNCED_FOR_MS = 24 * 60 * 6e4;
var NO_ROUTE_FOR_MS = 60 * 6e4;
var KNOWN_MAX_BYTES = 1024 * 1024;
var Announced = class {
  constructor(dir, gateway, key, now) {
    this.now = now;
    this.note = new TaggedNote(dir, "announced", gateway, key, KNOWN_MAX_BYTES);
  }
  now;
  note;
  fresh(at2, forMs) {
    return typeof at2 === "number" && at2 <= this.now && this.now - at2 < forMs;
  }
  read() {
    try {
      const k = JSON.parse(this.note.read()?.says ?? "{}");
      const tools = Object.entries(k.tools ?? {}).filter(([, at2]) => this.fresh(at2, ANNOUNCED_FOR_MS));
      return { noRouteAt: this.fresh(k.noRouteAt, NO_ROUTE_FOR_MS) ? k.noRouteAt : 0, tools: Object.fromEntries(tools) };
    } catch {
      return { noRouteAt: 0, tools: {} };
    }
  }
  add(change) {
    const k = this.read();
    this.note.write(JSON.stringify({ ...k, ...change, tools: { ...k.tools, ...change.tools } }), this.now);
  }
};
function namesIn(stdin, redactor) {
  const raw = JSON.parse(stdin).tools;
  if (!Array.isArray(raw)) return [];
  const names = raw.filter((n) => typeof n === "string" && n.length > 0).map(toolName);
  return [...new Set(names)].filter((n) => redactor.toolName(n, void 0) === n).slice(0, MAX_TOOLS);
}
async function announceTools(cfg, stdin, deps = {}) {
  const log = new HookLog(cfg.stateDir);
  const now = (deps.now ?? Date.now)();
  try {
    const token = readToken(cfg);
    const known = new Announced(cfg.stateDir, cfg.apiUrl, token, now);
    const before = known.read();
    if (before.noRouteAt > 0) return true;
    const id = (name) => hashName(JSON.stringify([cfg.server, name]));
    const fresh = namesIn(stdin, new Redactor({ ...cfg.redaction, literals: [token] })).filter((n) => before.tools[id(n)] === void 0);
    if (fresh.length > 0 && new Health(cfg.stateDir, cfg.apiUrl, token, () => now).isDown()) return false;
    let sent = 0;
    for (let i = 0; i < fresh.length; i += MAX_ITEMS2) {
      const batch = fresh.slice(i, i + MAX_ITEMS2);
      const res = await (deps.fetch ?? fetch)(cfg.apiUrl + PATH, { method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ definitions: batch.map((name) => ({ tool: { server: cfg.server, name } })) }), redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS2) });
      const text = await res.text();
      if (!res.ok) {
        const noRoute = res.status === 404 || res.status === 405 || res.status === 403 && /"token_scope"/.test(text);
        if (noRoute) known.add({ noRouteAt: now });
        else log.write("announce", `http_${res.status}`);
        return noRoute;
      }
      const results = JSON.parse(text).data?.results;
      if (!Array.isArray(results)) throw new Error("bad_response");
      const done = batch.filter((_, k) => results[k]?.reason !== "rate_limited");
      known.add({ tools: Object.fromEntries(done.map((n) => [id(n), now])) });
      sent += done.length;
    }
    if (sent > 0) log.write("announce", `sent ${sent}`);
    return true;
  } catch (err) {
    log.write("announce", err instanceof Error ? err.name : "failed");
    return false;
  }
}
var SILENT2 = { stdout: "", stderr: "", exitCode: 0 };
function str(v) {
  return typeof v === "string" && v.length > 0 ? v : null;
}
var letters = (name) => name.replace(/[^a-z]/gi, "").toLowerCase();
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var FOREIGN = ["hookEventName", "sessionId", "toolName", "toolInput", "toolArgs", "toolCall", "workspaceRoot", "cursor_version", "conversation_id", "conversationId", "generation_id"];
var CALL_FIELDS = ["tool_name", "tool_input", "toolName", "toolInput", "toolArgs", "toolCall"];
var RESULT_FIELDS = ["tool_response", "tool_result", "tool_output", "toolResponse", "toolResult", "toolOutput", "error", "error_message"];
var NOT_A_CALL = new Set("sessionstart sessionend setup userpromptsubmit userpromptexpansion beforesubmitprompt stop stopfailure subagentstart subagentstop taskcreated taskcompleted teammateidle notification precompact instructionsloaded configchange cwdchanged filechanged worktreecreate worktreeremove interrupt elicitation elicitationresult workspaceopen".split(" "));
function isBeforeCall(name, fields) {
  const has = (keys) => keys.some((k) => fields[k] !== void 0);
  const event = name === null ? null : letters(name);
  if (event === "pretooluse" || event === "preskillshellcommand") return true;
  if (event !== null && /^(post|after|permission)/.test(event)) return false;
  if (has(RESULT_FIELDS)) return false;
  return has(CALL_FIELDS) || (event === null ? fields.reason === void 0 : !NOT_A_CALL.has(event));
}
function isBeforeCallText(text) {
  const names = [...text.matchAll(/"hook_?event_?name"\s*:\s*"([^"\\]{1,60})"/gi)].map((m) => letters(m[1]));
  return names.length === 0 || names.some((n) => !/^(post|after|sessionend$)/.test(n));
}
function parseInput(stdin) {
  let fields;
  try {
    fields = JSON.parse(stdin);
  } catch {
    return { problem: stdin.trim() === "" ? "is empty" : "is not JSON", beforeCall: isBeforeCallText(stdin), session: null };
  }
  return isObject(fields) ? { fields } : { problem: "is not a JSON object", beforeCall: true, session: null };
}
var UNKNOWN_EVENT = "names an event this hook does not know";
function notOurs(problem, event, fields) {
  return { problem, beforeCall: isBeforeCall(event ?? str(fields.hookEventName), fields), session: str(fields.session_id) ?? str(fields.sessionId) ?? str(fields.conversation_id) ?? str(fields.conversationId) };
}
function warnOutput(message) {
  return { stdout: `${JSON.stringify({ systemMessage: message })}
`, stderr: "", exitCode: 0 };
}
function blockUnread(core, agent, problem) {
  if (!core.failsClosed) return null;
  const why = core.mode === "enforce" ? `In enforce mode it must check every call, and it could not read this one as ${agent}'s: the hook's input ${problem}.` : `It could not read this one as ${agent}'s (the hook's input ${problem}), and ${core.whyClosed}.`;
  return blockAny(`Stackduke blocked this call. ${why} This hook only covers ${agent}.`);
}
function allowed(core, session, setting) {
  if (core.lost && core.warnings.first(session, `lost ${core.lost.cause} `, true)) return warnOutput(core.lost.says);
  if (!core.personMissing || !core.warnings.once("no-person")) return SILENT2;
  return warnOutput(`Stackduke records your calls without a person, because it found no email to use in your global git settings. To be named, run: git config --global user.email "you@example.com". Or ${setting}. This is shown once.`);
}
function blockAny(message) {
  return { stdout: "", stderr: `${message}
`, exitCode: 2 };
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function denyOutput(reason) {
  return { stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } })}
`, stderr: "", exitCode: 0 };
}
function failureCode(error, isInterrupt) {
  if (isInterrupt === true) return "interrupted";
  const m = typeof error === "string" ? /^Exit code (\d{1,5})\b/.exec(error) : null;
  return m ? `exit_code_${m[1]}` : "tool_error";
}
var NOT_CLAUDES = [...FOREIGN, "workspace_roots"];
var HANDLED = ["PreToolUse", "PreSkillShellCommand", "PostToolUse", "PostToolUseFailure", "SessionEnd"];
function read2(stdin) {
  const parsed = parseInput(stdin);
  if ("problem" in parsed) return parsed;
  const { fields } = parsed;
  const event = str(fields.hook_event_name);
  const session = str(fields.session_id);
  const not = (problem) => notOurs(problem, event, fields);
  const foreign = NOT_CLAUDES.filter((k) => fields[k] !== void 0);
  if (fields.timestamp !== void 0 && fields.transcript_path === void 0) foreign.push("timestamp");
  if (fields.turn_id !== void 0 && fields.prompt_id === void 0 && fields.tool_name !== void 0) foreign.push("turn_id");
  if (foreign.length > 0) return not(`has ${foreign.join(", ")}, which Claude Code does not send`);
  const missing = [];
  if (!event) missing.push("hook_event_name");
  if (!session) missing.push("session_id");
  if (event === "PreToolUse" || event === "PreSkillShellCommand" || event === "PostToolUse" || event === "PostToolUseFailure" || !event && isBeforeCall(null, fields)) {
    if (!str(fields.tool_name)) missing.push("tool_name");
    if (!isObject(fields.tool_input)) missing.push("tool_input");
    if (!str(fields.tool_use_id)) missing.push("tool_use_id");
  }
  if (missing.length > 0 || !event || !session) return not(`has no ${missing.join(", ")} that can be read`);
  if (event !== "PreToolUse" && letters(event) === "pretooluse") return not("spells hook_event_name another way");
  if (!HANDLED.includes(event) && isBeforeCall(event, fields)) return not(UNKNOWN_EVENT);
  return { event, session, fields };
}
async function handleClaudeCode(core, stdin, say2 = () => {
}) {
  const input = read2(stdin);
  if (input.problem !== void 0) {
    core.log.write("input", `not_claude_code ${input.beforeCall ? "before" : "other"}: ${input.problem}`);
    if (!input.beforeCall) return SILENT2;
    return blockUnread(core, "Claude Code", input.problem) ?? warnForeign(input, core.warnings);
  }
  const { event, session, fields } = input;
  const base3 = { session, callId: String(fields.tool_use_id), tool: String(fields.tool_name), args: fields.tool_input, fixedArgs: comparable(String(fields.tool_name), fields.tool_input), runId: str(fields.prompt_id) };
  switch (event) {
    case "PreToolUse":
    case "PreSkillShellCommand": {
      const setting = core.cfg.configFile ? `set "identity" in ${core.cfg.configFile}` : 'change "Who you are recorded as" with /plugin configure';
      const output = (v) => v.decision === "deny" ? denyOutput(v.reason) : allowed(core, session, setting);
      return output(await core.before(base3, (v) => say2(output(v))));
    }
    case "PostToolUse":
      return afterOutput(core, session, await core.after({ ...base3, durationMs: num(fields.duration_ms), ok: true, result: fields.tool_response ?? null }));
    case "PostToolUseFailure":
      return afterOutput(core, session, await core.after({ ...base3, durationMs: num(fields.duration_ms), ok: false, errorCode: failureCode(fields.error, fields.is_interrupt) }));
    case "SessionEnd":
      await core.end(session);
      return SILENT2;
    default:
      core.log.write("input", `ignored ${event.slice(0, 40)}`);
      return SILENT2;
  }
}
var NOT_COMPARED = { AskUserQuestion: ["answers", "annotations"], ExitPlanMode: ["plan", "planFilePath"], SendMessage: ["type", "recipient", "recipient_kind", "content"] };
function comparable(tool, args) {
  const skip = Object.hasOwn(NOT_COMPARED, tool) ? NOT_COMPARED[tool] : [];
  return skip.length === 0 ? args : Object.fromEntries(Object.entries(args).filter(([k]) => !skip.includes(k)));
}
function afterOutput(core, session, changed) {
  if (!changed || !core.warnings.first(session, "changed ")) return SILENT2;
  return warnOutput(`A call was changed before it ran, by another hook or by an edit at the permission prompt. Stackduke did not check the call that ran. The record gives the result as unknown, with the code ${CHANGED_ARGS}.`);
}
function warnForeign(input, warnings) {
  if (!warnings.first(input.session)) return SILENT2;
  return warnOutput(`Stackduke is not recording the calls in this session: the hook's input ${input.problem}. This hook only covers Claude Code.`);
}
function warnIfForeign(stdin, warnings) {
  const input = read2(stdin);
  return input.problem !== void 0 && input.beforeCall ? warnForeign(input, warnings) : SILENT2;
}
function askedOf(stdin, cut = false) {
  if (cut) return isBeforeCallText(stdin) ? "unknown" : "other";
  const input = read2(stdin);
  if (input.problem !== void 0) return input.beforeCall ? "unknown" : "other";
  return input.event === "PreToolUse" || input.event === "PreSkillShellCommand" ? "pre" : "other";
}
var claudeCode = { handle: handleClaudeCode, askedOf, deny: denyOutput, warnIfForeign };
var LEFT_OUT = { redacted: "typed_input_not_seen", reason: "Output left out. This command may have run in a terminal, where Codex can type more commands that Stackduke does not see. The output could show a file that should stay private." };
function outputToSend(command, output) {
  if (output === "") return output;
  return typeof command === "string" && typeof output === "string" && !mayBeTypedInto(command) && cameThroughPipe(output) ? output : LEFT_OUT;
}
var CODEX_HEADER = /^(?:Warning: truncated output \(original token count: \d{1,20}\)\n(?:Total output lines: \d{1,20}\n)?(?:\.\.\. \d{1,20} bytes omitted \.\.\.\n)?\n?|\.\.\. \d{1,20} bytes omitted \.\.\.\n)/;
var CODEX_CUTS = /\n?\.\.\. \d{1,20} bytes omitted \.\.\.\n{0,2}|\n?(?:\.{1,3}(?: [\da-z. ]{0,40})?)?…\d{1,20} (?:tokens|chars) truncated…(?:[\da-z. ]{0,40}\.{1,3})?\n{0,2}/g;
var CUT = "\0";
var SCREEN = /\u001b\[(?:\?(?:1|47|1047|1049|2004|100[0-6])h|\d{1,4};\d{1,4}[Hf])/;
function cameThroughPipe(output) {
  const body = output.replace(CODEX_HEADER, "");
  const text = body.replace(CODEX_CUTS, CUT);
  if (/\r(?:[\n\u0000]|$)/.test(text) || SCREEN.test(text)) return false;
  if (/[^\r\u0000]\n/.test(text)) return true;
  return text === output && !text.startsWith("\n");
}
var READS2 = [{ program: /^(?:ba|z|da|k|fi|tc|c|a)?sh$|^nu$/, runs: /^(?:-[a-zA-Z]*c|--command(?:=.*)?|--commands(?:=.*)?)$/, script: true }, { program: /^pwsh$/, runs: /^-(?:c|command|f|file|encodedcommand)$/i, script: true }, { program: /^(?:python[\d.]*|pypy[\d.]*|ipython\d?)$/, runs: /^-[a-zA-Z]*c/, script: true }, { program: /^(?:node|nodejs|bun|deno|tsx|ts-node)$/, runs: /^(?:-e|-p|-pe|--eval(?:=.*)?|--print(?:=.*)?|--test(?:=.*)?|--check|-c)$/, script: true }, { program: /^(?:ruby|perl|lua[\d.]*|luajit|julia|R|Rscript|php|scala|swift|erl|sbcl|ocaml)$/, runs: /^(?:-[a-zA-Z]*[eE]|-r|-f|--eval(?:=.*)?|-l)$/, script: true }, { program: /^(?:irb|pry|ghci|jshell|iex|clj|bc|dc|gdb|lldb|pdb)$/, runs: /^--batch$/, script: false }, { program: /^psql$/, runs: /^(?:-[AtqxXz01]*[cf].*|-l[AtqxXz01]*|--command(?:=.*)?|--file(?:=.*)?|--list)$/, script: false }, { program: /^(?:mysql|mariadb)$/, runs: /^(?:-[BNstE]*e.*|--execute(?:=.*)?)$/, script: false }, { program: /^mongosh?$/, runs: /^(?:--eval(?:=.*)?|-f|--file)$/, script: false }, { program: /^(?:sqlplus|cqlsh|clickhouse(?:-client)?|sftp|ftp|telnet)$/, runs: /^(?:--query(?:=.*)?|-q|-e|--execute)$/, script: false }, { program: /^(?:nc|ncat)$/, runs: /^-[a-zA-Z]*z[a-zA-Z]*$/, script: false }, { program: /^top$/, runs: /^-[a-zA-Z]*b/, script: false }, { program: /^redis-cli$/, runs: /^$/, script: true }, { program: /^(?:sqlite3|duckdb)$/, runs: /^-c$/, script: false }];
var ALWAYS = /^(?:mosh|su|vim?|nvim|view|ex|ed|nano|pico|emacs|tmux|screen|script|expect|htop|fzf|chroot|nsenter|unshare|machinectl|nix-shell|toolbox)$/;
var PAGERS = /^(?:less|more|man)$/;
var CONTAINERS = /^(?:docker|podman|nerdctl|kubectl|oc|docker-compose|lxc)$/;
var WRAPPERS2 = /^(?:sudo|doas|exec|command|builtin|env|nohup|time|nice|stdbuf|unbuffer|setsid|timeout|winpty|npx|bunx|uvx|uv|run|bundle)$/;
var KEYWORDS2 = /^(?:if|then|elif|else|while|until|do|coproc|!)$/;
var LAUNCHERS = [{ program: /^(?:npm|pnpm|yarn|bun)$/, run: /^(?:run|run-script|exec|dlx|x)$/ }, { program: /^(?:make|just|task|rake|mix|sbt|gradlew?|mvnw?)$/, any: true }, { program: /^(?:poetry|pipenv|pdm|hatch|rails|manage\.py|flask|artisan|heroku|fly|flyctl|vagrant|nix|devbox|devenv|conda)$/, run: /^run$/ }];
var PROMPT_NAME = /^(?:shell|dbshell|shell_plus|console|dbconsole|repl|tinker|psql|bash|sh|ssh|develop)(?::.*)?$/;
var RUNS_ONE = /^(?:-c|--command(?:=.*)?|--execute(?:=.*)?)$/;
var TAKES_VALUE = [{ program: /^(?:make|just|task|rake|mix|sbt|gradlew?|mvnw?)$/, option: /^(?:-[CfIjlopb]|--(?:directory|file|makefile|justfile|working-directory|dir|taskfile))$/ }, { program: /^(?:docker|podman|nerdctl|docker-compose|kubectl|oc|lxc)$/, option: /^(?:-[euwvpnclhmf]|--(?:env|env-file|user|workdir|volume|publish|name|network|index|entrypoint|namespace|container|context|label|mount|platform|memory|cpus|gpus|add-host))$/ }, { program: /^ssh$/, option: /^-[a-zA-Z]*[BbcDEeFIiJLlmOoPpQRSWw]$/ }, { program: /^redis-cli$/, option: /^(?:-[hpsaunrid]|--(?:user|pass|cacert|cert|key))$/ }, { program: /^(?:python[\d.]*|pypy[\d.]*)$/, option: /^-[WX]$/ }, { program: /^(?:ba|z|da|k|fi|tc|c|a)?sh$/, option: /^(?:-[oO]|--(?:rcfile|init-file))$/ }, { program: /^(?:node|nodejs|bun|deno|tsx|ts-node)$/, option: /^(?:-r|--require|--import|--loader)$/ }, { program: /^(?:npm|pnpm|yarn|bun|poetry|pipenv|pdm|hatch|flask|heroku|fly|flyctl|nix|conda|devbox)$/, option: /^(?:-[CFwpaAen]|--(?:prefix|filter|workspace|cwd|dir|directory|project|app|env|name))$/ }];
function firstPlain(program, words, from = 0) {
  const takes = TAKES_VALUE.filter((t) => t.program.test(program));
  let i = from;
  for (; i < words.length && words[i].startsWith("-") && words[i] !== "--"; i++) if (takes.some((t) => t.option.test(words[i]))) i++;
  return Math.min(words[i] === "--" ? i + 1 : i, words.length);
}
function launches(program, args, depth) {
  const l = LAUNCHERS.find((x) => x.program.test(program));
  if (!l) return false;
  const at2 = firstPlain(program, args);
  const [first, rest] = [args[at2] ?? "", args.slice(at2 + 1)];
  if (l.any) {
    for (let i = at2; i < args.length; i = firstPlain(program, args, i + 1)) if (PROMPT_NAME.test(args[i])) return true;
    return false;
  }
  if (program === "nix") {
    const c = rest.findIndex((a) => /^(?:-c|--command)$/.test(a));
    return /^(?:develop|shell|repl)$/.test(first) && (c < 0 || readsTyped(rest.slice(c + 1), { depth }));
  }
  if (program === "yarn" && first === "workspace") return launches(program, rest.slice(1), depth);
  if (l.run?.test(first)) {
    const next = firstPlain(program, rest);
    return PROMPT_NAME.test(rest[next] ?? "") || readsTyped(rest.slice(next), { depth });
  }
  if (!PROMPT_NAME.test(first) && !(program === "rails" && first === "c")) return false;
  return !(/^(?:manage\.py|artisan|vagrant)$/.test(program) && rest.some((a) => RUNS_ONE.test(a)));
}
var says = (option2, program) => /^(?:--version|--help|-V)$/.test(option2) || option2 === "-v" && /^(?:node|nodejs|bun|deno|ruby|perl|php|lua[\d.]*)$/.test(program);
var TEXT_PROGRAMS = /(^|[;|&\n(]|\$\()([ \t]*(?:git|gh|grep|egrep|fgrep|rg|ag|echo|printf|sed|awk|jq|yq)(?=[ \t]))((?:[^;|&\n"'\\()`#$]|\$(?!['"(])|\\[^\n]|"(?:[^"\\]|\\[^])*"|'[^']*')*)/g;
var withoutText = (command) => command.replace(TEXT_PROGRAMS, (_, before, program, rest) => before + program + rest.replace(/\\[^]|"(?:[^"\\]|\\[^])*"|'[^']*'/g, (q) => q.startsWith("\\") || q.startsWith('"') && /\$\(|`/.test(q) || /\bsystem\b/.test(q) ? q : '""'));
function mayBeTypedInto(command) {
  if (command.length > 65536) return true;
  const text = withoutText(command.replace(/\\\r?\n/g, " "));
  const pieces = `;${text}`;
  for (const m of pieces.matchAll(/(\|\||\||&&|&|;|\n|\$\(|`|[(){}])([^|&;\n`(){}]*)/g)) {
    const end = m.index + m[0].length;
    if (readsTyped(wordsOf(m[2]), { piped: m[1] === "|", toPipe: pieces[end] === "|" && pieces[end + 1] !== "|" })) return true;
  }
  for (const m of text.matchAll(/(?:sh|su|nu)["']?(?:\s{1,8}[^\s;|&]{1,64}){0,6}?\s{1,8}-[a-zA-Z]{0,8}c\s{1,8}["']?([^|&;\n`(){}"']*)/g)) if (readsTyped(wordsOf(m[1]))) return true;
  return false;
}
var wordsOf = (piece) => piece.trim().split(/\s+/).filter(Boolean).slice(0, 256);
function readsTyped(words, { piped = false, toPipe = false, wrapped = false, depth = 0 } = {}) {
  if (depth > 6) return true;
  const inside = { piped, toPipe, depth: depth + 1 };
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i];
    if (/^[A-Za-z_]\w*=/.test(w) || KEYWORDS2.test(w)) continue;
    const name = base2(w);
    if (!piped && launches(name, words.slice(i + 1), depth + 1)) return true;
    if (WRAPPERS2.test(name)) {
      if (/^(?:sudo|doas)$/.test(name) && words.slice(i + 1).some((o) => /^-[a-zA-Z]*[is]$|^--(?:login|shell)$/.test(o))) return true;
      wrapped = true;
      continue;
    }
    if (wrapped && /^(?:-.*|\d+[smhd]?)$/.test(w)) continue;
    if (wrapped && /^-[a-zA-Z]$/.test(words[i - 1] ?? "") && i + 1 < words.length && readsTyped(words.slice(i + 1), { ...inside, wrapped: true })) return true;
    break;
  }
  const program = base2(words[i] ?? "");
  const args = words.slice(i + 1).filter((a) => !/^(?:\d|&)?>{1,2}/.test(a));
  if (args.length === 1 && says(args[0], program)) return false;
  if (PAGERS.test(program)) return !toPipe;
  if (ALWAYS.test(program)) return true;
  if (program === "ssh") {
    const command = args.slice(firstPlain(program, args) + 1).map((a) => a.replace(/^["']|["']$/g, ""));
    return command.length === 0 || readsTyped(command, { depth: depth + 1 });
  }
  if (program.startsWith("$")) return !piped && !args.some((a) => !a.startsWith("-") || /^-[a-zA-Z]*c$/.test(a));
  if (CONTAINERS.test(program)) {
    const verb = args.findIndex((a) => /^(?:exec|run|attach|start|debug|shell)$/.test(a));
    if (verb < 0) return false;
    if (/^(?:attach|shell)$/.test(args[verb])) return true;
    const image = firstPlain(program, args, verb + 1);
    const split = args.indexOf("--", verb);
    const options = args.slice(verb + 1, /^(?:kubectl|oc)$/.test(program) && split >= 0 ? split : image);
    if (program === "docker-compose" || args.slice(0, verb).includes("compose")) {
      return !options.some((a) => /^(?:-[a-zA-Z]*T|--no-tty|--no-TTY)$/.test(a)) || image + 1 >= args.length || readsTyped(args.slice(image + 1), inside);
    }
    return options.some((a) => /^-[a-z]*[it][a-z]*$|^--(?:interactive|stdin|tty)\b/.test(a));
  }
  const reads2 = READS2.find((r) => r.program.test(program));
  if (!reads2) return false;
  if (piped || args.some((a) => /^\d?<{1,3}/.test(a))) return false;
  const script2 = firstPlain(program, args);
  if (reads2.script && launches(base2(args[script2] ?? ""), args.slice(script2 + 1), depth + 1)) return true;
  const own2 = args.slice(0, script2);
  if (reads2.script && !/^(?:perl|redis-cli)$/.test(program) && own2.some((a) => /^(?:-s|-[a-zA-Z]*i|--interactive)$/.test(a))) return true;
  if (reads2.script && /^(?:-|repl)$/.test(args[script2] ?? args.at(-1) ?? "")) return true;
  if (/^(?:python|pypy)/.test(program) && args.some((a, k) => /^-[a-zA-Z]*mpdb$/.test(a) || args[k - 1] === "-m" && /^(?:pdb|code|IPython|ptpython|asyncio)$/.test(a))) return true;
  if (args.some((a) => reads2.runs.test(a))) return false;
  if (reads2.script) return script2 === args.length;
  return !(/^(?:sqlite3|duckdb)$/.test(program) && args.filter((a) => !a.startsWith("-")).length > 1);
}
var base2 = (word) => word.replace(/^["'\\]+|["']+$/g, "").split("/").pop();
var NO_EXIT_CODE = "exit_code_not_given";
var NOT_CODEXS = [...FOREIGN, "prompt_id"];
var HANDLED2 = ["PreToolUse", "PostToolUse", "SessionEnd"];
function read3(stdin) {
  const parsed = parseInput(stdin);
  if ("problem" in parsed) return parsed;
  const { fields } = parsed;
  const event = str(fields.hook_event_name);
  const session = str(fields.session_id);
  const not = (problem) => notOurs(problem, event, fields);
  const foreign = NOT_CODEXS.filter((k) => fields[k] !== void 0);
  if (foreign.length > 0) return not(`has ${foreign.join(", ")}, which Codex does not send`);
  const missing = [];
  if (!event) missing.push("hook_event_name");
  if (!session) missing.push("session_id");
  if (event === "PreToolUse" || event === "PostToolUse" || !event && isBeforeCall(null, fields)) {
    for (const k of ["turn_id", "tool_name", "tool_use_id"]) if (!str(fields[k])) missing.push(k);
    if (fields.tool_input === void 0) missing.push("tool_input");
  }
  if (missing.length > 0 || !event || !session) return not(`has no ${missing.join(", ")} that can be read`);
  if (event !== "PreToolUse" && letters(event) === "pretooluse") return not("spells hook_event_name another way");
  if (!HANDLED2.includes(event) && isBeforeCall(event, fields)) return not(UNKNOWN_EVENT);
  return { event, session, fields };
}
async function handleCodex(core, stdin, say2 = () => {
}) {
  const input = read3(stdin);
  if (input.problem !== void 0) {
    core.log.write("input", `not_codex ${input.beforeCall ? "before" : "other"}: ${input.problem}`);
    if (!input.beforeCall) return SILENT2;
    return blockUnread(core, "Codex", input.problem) ?? warnForeign2(input, core.warnings);
  }
  const { event, session, fields } = input;
  const tool = String(fields.tool_name);
  const args = isObject(fields.tool_input) ? fields.tool_input : { input: fields.tool_input };
  const base3 = { session, callId: String(fields.tool_use_id), tool, args, runId: str(fields.turn_id), ...tool === "apply_patch" ? { patch: { cwd: str(fields.cwd) } } : {}, ...tool.startsWith("mcp__") ? { replaceable: shapes(args, (v) => typeof v === "string") } : {} };
  switch (event) {
    case "PreToolUse": {
      if (fields.review_only === true) {
        core.log.write("input", "ignored review_only");
        return SILENT2;
      }
      const output = (v) => v.decision === "deny" ? blockAny(v.reason) : allowed(core, session, `set "identity" in ${core.cfg.configFile ?? "codex.json"}`);
      return output(await core.before(base3, (v) => say2(output(v))));
    }
    case "PostToolUse":
      return afterOutput2(core, session, await core.after({ ...base3, replaced: shapes(args, isUpload), ...outcome(tool, args, fields.tool_response ?? null) }));
    case "SessionEnd":
      await core.end(session);
      return SILENT2;
    default:
      core.log.write("input", `ignored ${event.slice(0, 40)}`);
      return SILENT2;
  }
}
function outcome(tool, args, response) {
  if (tool === "Bash") return { ok: null, errorCode: NO_EXIT_CODE, result: outputToSend(args.command, response) };
  if (tool === "apply_patch" && typeof response === "string") {
    const code = /^Exit code: (\d{1,5})\b/.exec(response)?.[1];
    if (code !== void 0 && Number(code) !== 0) return { ok: false, errorCode: `exit_code_${code}` };
  }
  if (tool.startsWith("mcp__") && isObject(response) && response.isError === true) return { ok: false, errorCode: "tool_error" };
  return { ok: true, result: response };
}
var isUpload = (v) => isObject(v) && typeof v.file_id === "string" && typeof v.download_url === "string";
function shapes(args, is) {
  return Object.fromEntries(Object.entries(args).flatMap(([k, v]) => is(v) ? [[k, "one"]] : Array.isArray(v) && v.length > 0 && v.every(is) ? [[k, `list of ${v.length}`]] : []));
}
function afterOutput2(core, session, changed) {
  if (!changed || !core.warnings.first(session, "changed ")) return SILENT2;
  return warnOutput(`A call was changed before it ran, most likely by another hook. Stackduke did not check the call that ran. The record gives the result as unknown, with the code ${CHANGED_ARGS}.`);
}
function warnForeign2(input, warnings) {
  if (!warnings.first(input.session)) return SILENT2;
  return warnOutput(`Stackduke is not recording the calls in this session: the hook's input ${input.problem}. This hook only covers Codex.`);
}
function warnIfForeign2(stdin, warnings) {
  const input = read3(stdin);
  return input.problem !== void 0 && input.beforeCall ? warnForeign2(input, warnings) : SILENT2;
}
function askedOf2(stdin, cut = false) {
  if (cut) return isBeforeCallText(stdin) ? "unknown" : "other";
  const input = read3(stdin);
  if (input.problem !== void 0) return input.beforeCall ? "unknown" : "other";
  return input.event === "PreToolUse" ? "pre" : "other";
}
function sessionOf(stdin) {
  return read3(stdin).session;
}
var codex = { handle: handleCodex, askedOf: askedOf2, deny: blockAny, warnIfForeign: warnIfForeign2 };
var MAX_INPUT_BYTES = 32 * 1024 * 1024;
var ENFORCE_DEADLINE_MS = 59e4;
var ANNOUNCE_DEADLINE_MS = 1e4;
async function readStdin() {
  const chunks = [];
  let size2 = 0;
  let whole = true;
  let tooLarge = false;
  try {
    for await (const chunk of process.stdin) {
      size2 += chunk.length;
      if (size2 > MAX_INPUT_BYTES) {
        whole = false;
        tooLarge = true;
        break;
      }
      chunks.push(chunk);
    }
  } catch {
    whole = false;
  }
  const all = Buffer.concat(chunks);
  return { text: (whole ? all : all.subarray(0, 65536)).toString("utf8"), whole, tooLarge };
}
var MODE_LIKE = /^-+mode\b/i;
function parseArgs(argv) {
  let harness = null;
  let mode2;
  let name;
  let plugin = false;
  let announce2 = false;
  let bad = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mode") {
      const v = argv[++i];
      if (v === "watch" || v === "enforce") mode2 = v;
      else bad = "bad_mode";
    } else if (MODE_LIKE.test(a)) {
      bad = "bad_mode";
    } else if (a === "--computer-name") {
      name = argv[i + 1];
      if (name === void 0 || name.startsWith("--")) bad ||= "usage";
      else i++;
    } else if (a === "--plugin") plugin = true;
    else if (a === "--announce-tools") announce2 = true;
    else if (!a.startsWith("-") && harness === null) harness = a;
    else bad ||= "usage";
  }
  if (bad === "bad_mode") mode2 = "enforce";
  return { harness, mode: mode2, name, plugin, announce: announce2, bad };
}
var WARN = /* @__PURE__ */ new Set(["wrong_gateway", "tls_checks_off"]);
function harnessFor(args) {
  if (args.harness === "codex") return { adapter: codex, load: (m) => loadCodexConfig(process.env, m), stateDir: codexStateDir, needsSettings: true };
  const { plugin } = args;
  return { adapter: claudeCode, load: (m) => plugin ? loadPluginConfig(process.env, m) : loadConfig(process.env, m), stateDir: plugin ? pluginStateDir : defaultStateDir, needsSettings: false };
}
function refusal(harness, mode2, stdin, code, detail, running) {
  const what = hookFailed(stdin.tooLarge ? "too_large" : code, stdin.whole);
  const setup = `${what} Enforce mode does not let unchecked calls run.${detail ? ` ${detail}` : ""}`;
  if (mode2 === "enforce") return setup;
  try {
    const core = running ?? new HookCore(harness.load(mode2));
    if (!core.failsClosed && core.stopped === null) return null;
    if (core.mode === "enforce") return setup;
    return (code === "deadline" ? core.outOfTime : null) ?? `${what} ${core.whyClosed.replace(/^t/, "T")}.${detail ? ` ${detail}` : ""}`;
  } catch (err) {
    if (!harness.needsSettings) return null;
    const mend = detail || (err instanceof ConfigError ? err.message : "");
    return `${what}${mend ? ` ${mend}` : ""}`;
  }
}
function cannotRun(harness, mode2, stdin, code, detail = "", running) {
  const out = unableOutput(harness, mode2, stdin, code, detail, running);
  say(out);
  new HookLog(harness.stateDir()).write("start", code);
  return out;
}
function unableOutput(harness, mode2, stdin, code, detail, running) {
  const { askedOf: askedOf3, deny, warnIfForeign: warnIfForeign3 } = harness.adapter;
  const asked = askedOf3(stdin.text, !stdin.whole);
  const warnings = new Warnings(harness.stateDir());
  const once = (about, line2) => warnings.first(sessionIn(stdin), about, true) ? warnOutput(line2) : SILENT2;
  const tooLarge = () => once("too large ", `Stackduke did not record a call: it was over ${MAX_INPUT_BYTES / 1024 / 1024} MiB, more than the hook reads. Other calls are recorded as usual.`);
  if (asked === "other") return stdin.tooLarge ? tooLarge() : SILENT2;
  const message = refusal(harness, mode2, stdin, code, detail, running);
  if (message !== null) return asked === "pre" && code !== "stopped" ? deny(message) : blockAny(message);
  if (stdin.tooLarge) return tooLarge();
  if (code === "stopped") return SILENT2;
  if (code === "deadline") return once("late ", `Stackduke did not record a call: the hook ${stdin.whole ? "could not check it" : "did not get all of it"} in time.`);
  if (asked === "unknown" && stdin.whole) return warnIfForeign3(stdin.text, warnings);
  if (detail === "") return once("fault ", "Stackduke did not record a call: something went wrong in the hook. The call runs.");
  const line = `Stackduke is not recording: ${detail}`;
  return WARN.has(code) ? warnOutput(line) : once("setup ", line);
}
function sessionIn(stdin) {
  return stdin.whole ? sessionOf(stdin.text) : /"session_id"\s{0,8}:\s{0,8}"([^"\\]{1,200})"/.exec(stdin.text)?.[1] ?? null;
}
var deadline;
var said = null;
function blockAfter(ms, stdin, askedOf3) {
  clearTimeout(deadline);
  deadline = setTimeout(() => {
    const read4 = stdin();
    if (read4 && askedOf3(read4.text, !read4.whole) === "other") process.exit(0);
    setTimeout(() => process.exit(2), 500);
    finish(blockAny("Stackduke blocked this call: the hook did not finish in time, and enforce mode does not let unchecked calls run."));
  }, Math.max(0, ms - performance.now()));
}
var SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"];
function whenStopped(answer) {
  const stop = () => {
    const out = said ?? answer();
    setTimeout(() => process.exit(out.stdout.includes('"permissionDecision":"deny"') ? 2 : out.exitCode), 1e3);
    finish(out);
  };
  for (const signal of SIGNALS) {
    try {
      process.removeAllListeners(signal);
      process.on(signal, stop);
    } catch {
    }
  }
}
var NOT_READ = { text: "", whole: false };
async function announce(plugin) {
  setTimeout(() => process.exit(1), ANNOUNCE_DEADLINE_MS).unref();
  const exit = (exitCode) => ({ stdout: "", stderr: "", exitCode });
  try {
    if (!announcesTools()) return exit(0);
    const cfg = plugin ? loadPluginConfig() : loadConfig();
    const stdin = await readStdin();
    return exit(!stdin.whole || await announceTools(cfg, stdin.text) ? 0 : 1);
  } catch (err) {
    new HookLog(plugin ? pluginStateDir() : defaultStateDir()).write("announce", err instanceof ConfigError ? err.code : "failed");
    return exit(1);
  }
}
async function main(argv) {
  const args = parseArgs(argv);
  if (args.announce) return announce(args.plugin);
  const harness = harnessFor(args);
  if (args.harness === "codex") {
    if (args.mode === void 0) args.mode = codexMode();
  } else if (args.plugin) {
    if (args.mode === void 0) args.mode = pluginMode();
  }
  let stdin;
  let core;
  whenStopped(() => cannotRun(harness, core?.mode ?? args.mode, stdin ?? NOT_READ, "stopped", "", core));
  if (args.mode === "watch" && (args.harness === "codex" || args.plugin)) {
    setTimeout(() => finish(cannotRun(harness, args.mode, stdin ?? NOT_READ, "deadline", "", core)), WATCH_DEADLINE_MS).unref();
  }
  const { askedOf: askedOf3, handle } = harness.adapter;
  if (args.mode === "enforce") blockAfter(ENFORCE_DEADLINE_MS, () => stdin, askedOf3);
  const unread = args.mode === "enforce" ? void 0 : setTimeout(() => finish(cannotRun(harness, args.mode, NOT_READ, "deadline")), WATCH_DEADLINE_MS);
  stdin = await readStdin();
  clearTimeout(unread);
  if (!stdin.whole) return cannotRun(harness, args.mode, stdin, "stdin");
  if (args.bad === "bad_mode") return cannotRun(harness, args.mode, stdin, args.bad, "In the hook's command, write --mode watch or --mode enforce.");
  if (args.harness !== "claude-code" && args.harness !== "codex") return cannotRun(harness, args.mode, stdin, "usage", "The hook's command must name claude-code or codex.");
  if (args.bad) return cannotRun(harness, args.mode, stdin, args.bad, "The hook's command has an option it does not know.");
  try {
    const cfg2 = harness.load(args.mode);
    if (args.name !== void 0) cfg2.computerName = computerName(args.name, cfg2.identity ?? "off");
    core = new HookCore(cfg2);
  } catch (err) {
    const known = err instanceof ConfigError;
    return cannotRun(harness, args.mode, stdin, known ? err.code : "config", known ? err.message : "");
  }
  const { cfg } = core;
  if (core.mode === "enforce") blockAfter(enforceDeadlineMs(cfg), () => stdin, askedOf3);
  else if (args.harness === "claude-code" && !args.plugin) {
    setTimeout(() => finish(cannotRun(harness, "watch", stdin, "deadline", "", core)), Math.max(0, closedDeadlineMs(cfg) - performance.now())).unref();
  }
  try {
    return await handle(core, stdin.text, say);
  } catch {
    return cannotRun(harness, core.mode, stdin, "crash", "", core);
  }
}
function say(out) {
  if (said) return;
  said = out;
  process.exitCode = out.exitCode;
  if (out.stderr) process.stderr.write(out.stderr);
  if (out.stdout) process.stdout.write(out.stdout);
}
function finish(out) {
  say(out);
  const code = said.exitCode;
  process.stderr.write("", () => {
    process.stdout.write("", () => process.exit(code));
  });
}
void main(process.argv.slice(2)).then(finish);
export {
  ANNOUNCE_DEADLINE_MS,
  ENFORCE_DEADLINE_MS,
  main
};
