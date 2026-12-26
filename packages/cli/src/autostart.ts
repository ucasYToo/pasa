import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface LaunchProfile {
  web: boolean;
  profile: string;
  port?: number;
  host?: "127.0.0.1" | "0.0.0.0";
  origin?: string;
  password?: true;
  passwordFile?: string;
}

function proxyOrigin(value: string) {
  const url = URL.parse(value);
  if (!url || !/^https:\/\/[^\s/?#@\\*]+\/?$/i.test(value) || /:\/?$/.test(value) || url.port === "0") {
    throw new TypeError("Use --origin https://console.example.com without a path. --origin 仅支持不含路径的 HTTPS 地址。");
  }
  return url.origin;
}

export function launchProfile(args = process.argv.slice(2)): LaunchProfile {
  const usage = "Use pasa --web [file.json | --demo] [--port N] [--host IP] [--origin URL] [--password | --password-file PATH]. Do not repeat flags or pass a password on the command line. 参数不能重复，--password 后不要填写密码。";
  const web = args.includes("--web");
  const options: Omit<LaunchProfile, "web" | "profile"> = {};
  const seen = new Set<string>();
  let profile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!flag.startsWith("-")) {
      if (!flag.trim() || profile) throw new TypeError(usage);
      profile = flag;
      continue;
    }
    if (seen.has(flag)) throw new TypeError(usage);
    seen.add(flag);
    if (flag === "--web" || flag === "--demo") continue;
    if (!web) throw new TypeError(usage);
    if (flag === "--password") {
      options.password = true;
      continue;
    }
    const value = args[++i];
    if (!value?.trim() || value.startsWith("-")) throw new TypeError(usage);
    if (flag === "--port") {
      if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) {
        throw new TypeError("Use --port N (0–65535). 端口必须是 0 至 65535 的整数。");
      }
      options.port = Number(value);
    } else if (flag === "--host") {
      if (value !== "127.0.0.1" && value !== "0.0.0.0") {
        throw new TypeError("Use --host 127.0.0.1 or 0.0.0.0. 监听地址仅支持 127.0.0.1 或 0.0.0.0。");
      }
      options.host = value;
    } else if (flag === "--origin") options.origin = proxyOrigin(value);
    else if (flag === "--password-file") options.passwordFile = resolve(value);
    else throw new TypeError(usage);
  }
  const demo = seen.has("--demo");
  // A positional profile beside --password may otherwise be mistaken for a password argument.
  if ((demo && profile) || (options.password && (options.passwordFile || (profile && !/\.json$/i.test(profile))))) {
    throw new TypeError(usage);
  }
  const example = demo ? "demo" : "codex";
  return { web: web || demo, profile: profile ? resolve(profile) : fileURLToPath(new URL(`../../../examples/${example}.json`, import.meta.url)), ...options };
}

function host() {
  const { platform, execPath, env } = process;
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
  const home = homedir();
  const { profile, port, host, origin, passwordFile, password } = launchProfile();
  return {
    platform, home, profile, port, host, origin, passwordFile, password, node: execPath, cwd: process.cwd(), path: env.PATH ?? "",
    configHome: env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config"),
    systemd: platform === "linux" && existsSync(join(runtime, "systemd/private")),
  };
}

type Host = ReturnType<typeof host>;
type Reason = "platform" | "temporary" | "systemd" | "conflict" | "access" | "password";
export interface AutostartStatus {
  platform: "launchd" | "systemd" | "unsupported";
  supported: boolean;
  enabled: boolean;
  reason?: Reason;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);
const xml = (value: string) => "<string>" + value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</string>";
const specifiers = (value: string) => value.replaceAll("%", "%%");
const quoted = (value: string) => '"' + specifiers(value).replace(/["\\]/g, "\\$&") + '"';

function definition(name: string, host: Host) {
  // Resolve the stable dist entry, never the current wrapper, npm script or process.argv[1].
  const entry = fileURLToPath(new URL("./chat.js", import.meta.url));
  const args = [host.node, entry, "--web", host.profile];
  if (host.port !== undefined) args.push("--port", String(host.port));
  if (host.host) args.push("--host", host.host);
  if (host.origin) args.push("--origin", host.origin);
  if (host.passwordFile) args.push("--password-file", host.passwordFile);
  const path = [...new Set([dirname(host.node), ...host.path.split(":").filter(isAbsolute), "/usr/bin", "/bin"])].join(":");
  if (![host.cwd, host.profile, host.node, entry].every(isAbsolute)
      || [host.cwd, path, ...args].some(value => /[\x00-\x1f]/.test(value))) throw new TypeError();
  if (host.platform === "darwin") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key>${xml(name)}
  <key>ProgramArguments</key><array>${args.map(xml).join("")}</array>
  <key>WorkingDirectory</key>${xml(host.cwd)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${xml(path)}</dict>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
  }
  // WorkingDirectory is a single raw path. ExecStart parses a list of quoted
  // words, expands % specifiers and substitutes $variables even inside quotes.
  if (/[\\\s]$/.test(host.cwd)) throw new TypeError();
  return `[Unit]
Description=Pasa local service

[Service]
WorkingDirectory=${specifiers(host.cwd)}
Environment=${quoted("PATH=" + path)}
ExecStart=${args.map(arg => quoted(arg).replaceAll("$", () => "$$")).join(" ")}

[Install]
WantedBy=default.target
`;
}

/** Manage the next login only. Never load a second instance into the current session. */
export class Autostart {
  private readonly name: string;
  private readonly file: string;
  private readonly link?: string;
  private readonly platform: AutostartStatus["platform"];

  constructor(private readonly settingsFile: string, private readonly target: Host = host(),
    private readonly transientPassword = false) {
    // Templates can change while still sharing a single SQLite profile.
    const id = hash(resolve(target.cwd, settingsFile));
    this.platform = target.platform === "darwin" ? "launchd" : target.platform === "linux" ? "systemd" : "unsupported";
    if (this.platform === "systemd") {
      this.name = "pasa-web-" + id;
      const dir = join(target.configHome, "systemd/user");
      this.file = join(dir, this.name + ".service");
      this.link = join(dir, "default.target.wants", basename(this.file));
    } else {
      this.name = "io.pasa.web." + id;
      this.file = join(target.home, "Library/LaunchAgents", this.name + ".plist");
    }
  }

  // Preserve files edited outside Pasa, even if they still carry our label.
  private marked(body: string) {
    // A previous login command with different access settings must never count as
    // enabling this one. Leave the original marker unchanged for local profiles.
    const { host = "127.0.0.1", origin, passwordFile } = this.target;
    const access = passwordFile ? JSON.stringify([host, origin, passwordFile]) : "";
    const marker = `Pasa ${this.name} ${hash(body + access)}`;
    return body + (this.link ? "# " + marker : "<!-- " + marker + " -->") + "\n";
  }

  private fileState() {
    const file = lstatSync(this.file, { throwIfNoEntry: false });
    if (!file) return "absent";
    if (!file.isFile() || file.size > 256 * 1024) return "conflict";
    const text = readFileSync(this.file, "utf8");
    const body = text.slice(0, text.lastIndexOf("\n", text.length - 2) + 1);
    return text === this.marked(body) ? "managed" : "conflict";
  }

  snapshot(): AutostartStatus {
    const platform = this.platform;
    const unsupported = (reason: Reason) => ({ platform, supported: false, enabled: false, reason });
    if (platform === "unsupported") return unsupported("platform");
    if (!this.settingsFile || this.target.port === 0) return unsupported("temporary");
    if (this.transientPassword || this.target.password ||
      (!this.target.passwordFile && (this.target.host === "0.0.0.0" || this.target.origin))) return unsupported("password");
    try {
      const file = this.fileState();
      if (file === "conflict") return unsupported("conflict");
      const linked = this.link && lstatSync(this.link, { throwIfNoEntry: false });
      if (this.link && linked && (file === "absent" || !linked.isSymbolicLink() || readlinkSync(this.link) !== "../" + basename(this.file))) {
        return unsupported("conflict");
      }
      if (this.link && !this.target.systemd && !linked) return unsupported("systemd");
      return { platform, supported: true, enabled: file === "managed" && (!this.link || !!linked) };
    } catch {
      return unsupported("access");
    }
  }

  private enable() {
    const contents = this.marked(definition(this.name, this.target));
    if (Buffer.byteLength(contents) > 256 * 1024) throw new TypeError();
    // A disabled systemd unit can remain on disk if only the wants link was removed.
    // Only replace our own, verified definition, never an unrecognized file.
    if (this.link && this.fileState() === "managed") unlinkSync(this.file);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const fd = openSync(this.file, "wx", 0o600);
    try {
      try { writeFileSync(fd, contents); } finally { closeSync(fd); }
      if (this.link) {
        mkdirSync(dirname(this.link), { recursive: true, mode: 0o700 });
        symlinkSync("../" + basename(this.file), this.link);
      }
    } catch (error) {
      unlinkSync(this.file);
      throw error;
    }
  }

  set(enabled: boolean): AutostartStatus {
    const current = this.snapshot();
    if (typeof enabled !== "boolean" || !current.supported) throw new TypeError("当前无法更改登录时自启动。");
    if (enabled && current.enabled) return current;
    try {
      if (enabled) this.enable();
      else {
        const file = this.fileState();
        if (file === "absent" && !current.enabled) return current;
        if (file !== "managed") throw new Error();
        if (this.link && current.enabled) unlinkSync(this.link);
        unlinkSync(this.file);
      }
      const saved = this.snapshot();
      if (saved.enabled === enabled && (saved.supported || saved.reason === "systemd")) return saved;
    } catch { /* Do not expose local path names or native diagnostics to a model. */ }
    throw new TypeError("无法确认自启动设置，请检查登录项目及目录权限。");
  }
}
