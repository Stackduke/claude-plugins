#!/usr/bin/env node
const MAIN = "./stackduke-hook-main.mjs";
const MODE_LIKE = /^-+mode\b/i;
function failClosed(argv, env) {
  try {
    let flag;
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] !== "--mode") {
        if (MODE_LIKE.test(argv[i])) return true;
        continue;
      }
      const v = argv[++i];
      if (v !== "enforce" && v !== "watch") return true;
      flag = v;
    }
    if (flag !== void 0) return flag === "enforce";
    const m = env.CLAUDE_PLUGIN_OPTION_MODE;
    return !(m === void 0 || m === "" || m === "watch");
  } catch {
    return true;
  }
}
function reasonText(err) {
  let text = "unknown error";
  try {
    text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  } catch {
  }
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`).slice(0, 200);
}
const CODEX_NAMES = /^(?:mode|identity|computerName|redaction|holdWaitSeconds|proposeTimeoutMs|hookTimeoutSeconds|tokenFile|stateDir|apiUrl|server)$/;
const REDACTION_NAMES = /^(?:extraPaths|extraPatterns)$/;
async function codexFailsClosed(env) {
  try {
    const fs = await import("fs");
    const os = await import("os");
    const config = env.XDG_CONFIG_HOME || `${env.HOME || os.homedir()}/.config`;
    let fd;
    try {
      fd = fs.openSync(`${config}/stackduke/codex.json`, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    } catch (err) {
      return err.code !== "ENOENT";
    }
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 256 * 1024) return true;
    const text = fs.readFileSync(fd, "utf8");
    const settings = JSON.parse(text);
    const holds = (v, names) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => names.test(k));
    if (settings === null || !holds(settings, CODEX_NAMES)) return true;
    if (settings.redaction !== void 0 && !holds(settings.redaction, REDACTION_NAMES)) return true;
    return !(settings.mode === void 0 || settings.mode === "watch");
  } catch {
    return true;
  }
}
function modeInCodexFile(argv) {
  return argv[0] === "codex" && !argv.some((a) => MODE_LIKE.test(a));
}
let exiting = false;
function bail(what, err) {
  if (exiting) return;
  exiting = true;
  if (process.exitCode === 2) {
    const exit = () => process.exit(2);
    setTimeout(exit, 1e3);
    process.stderr.write("", exit);
    return;
  }
  const argv = process.argv.slice(2);
  if (modeInCodexFile(argv)) {
    process.exitCode = 2;
    codexFailsClosed(process.env).then((closed) => leave(closed ? 2 : 0, what, err), () => leave(2, what, err));
    return;
  }
  let code = 2;
  try {
    code = failClosed(argv, process.env) ? 2 : 0;
  } catch {
  }
  leave(code, what, err);
}
function leave(code, what, err) {
  const message = code === 2 ? `The Stackduke hook could not run (${what}: ${reasonText(err)}), and enforce mode does not let unchecked calls run.
` : `The Stackduke hook could not run (${what}: ${reasonText(err)}); watch mode lets the call go ahead.
`;
  const exit = () => process.exit(code);
  process.exitCode = code;
  try {
    process.stderr.write(message, exit);
  } catch {
    exit();
  }
  setTimeout(exit, 1e3);
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"]) {
  try {
    process.on(signal, () => bail("stopped from outside", signal));
  } catch {
  }
}
process.on("uncaughtException", (err) => bail("crash", err));
process.on("unhandledRejection", (err) => bail("unhandled rejection", err));
if (typeof fetch !== "function") {
  bail(`Node ${process.versions.node}`, "too old, the hook needs Node 20 or later");
} else {
  import(MAIN).then((loaded) => loaded.main === void 0 && bail("load", `${MAIN.slice(2)} is empty or not whole`), (err) => bail("load", err));
}
