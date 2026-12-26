import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fields } from "./common.js";
import { wechatApi, WechatApiError, wechatBaseUrl, wechatId, wechatOrigin } from "./wechat-api.js";

interface LoginResult {
  status: "qr" | "waiting" | "scanned" | "pin" | "expired" | "confirmed" | "cancelled";
  id: string;
  qr?: string;
  accountId?: string;
  ownerId?: string;
}

interface Binding {
  id: string;
  stop: AbortController;
  baseUrl: string;
  code: string;
  attempts: number;
  polling: boolean;
  // Only retained between pending polls. Empty means the phone is requesting fresh digits.
  pin?: string;
}

function text(value: unknown, pattern = /^\S+$/) {
  if (typeof value !== "string" || !pattern.test(value)) throw new TypeError("微信登录信息不完整，请重新扫码。");
  return value;
}

function credentials(token: unknown, baseUrl: unknown) {
  if (typeof token !== "string" || !/^[!-~]+$/.test(token)) throw new TypeError("微信未返回有效凭据，请重新扫码。");
  return { token, baseUrl: wechatBaseUrl(baseUrl) };
}

function identity(accountId: string, ownerId: string) {
  return createHash("sha256").update(JSON.stringify([accountId, ownerId])).digest("hex");
}

function checkResult(row: Record<string, unknown>) {
  if ((row.ret !== undefined && row.ret !== 0) || (row.errcode !== undefined && row.errcode !== 0)) {
    throw new TypeError("微信未接受这次绑定，请稍后重新扫码。");
  }
}

/** One outstanding self-bind per local profile. Only the QR display text reaches the browser. */
export class WechatLogin {
  private readonly directory: string;
  readonly #memory = new Map<string, ReturnType<typeof credentials>>();
  #active: Binding | undefined;

  constructor(file: string) {
    this.directory = file && file + ".wechat";
  }

  load(accountId: string, ownerId: string) {
    const key = identity(accountId, ownerId);
    try {
      if (!this.directory) {
        const saved = this.#memory.get(key);
        if (saved) return { ...saved };
      } else {
        const path = join(this.directory, key + ".json");
        const file = lstatSync(path);
        if (file.isFile() && lstatSync(this.directory).isDirectory() && (process.platform === "win32" || !(file.mode & 0o077))) {
          const row = fields(JSON.parse(readFileSync(path, "utf8")));
          if (row.accountId === accountId && row.ownerId === ownerId) return credentials(row.token, row.baseUrl);
        }
      }
    } catch { /* A missing or invalid credential should only prompt a new scan. */ }
    throw new TypeError("没有找到此微信账号的有效凭据，请重新扫码。");
  }

  private save(accountId: string, ownerId: string, data: ReturnType<typeof credentials>) {
    const key = identity(accountId, ownerId);
    if (!this.directory) {
      this.#memory.set(key, data);
      return;
    }
    const temp = join(this.directory, randomUUID() + ".tmp");
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      if (!lstatSync(this.directory).isDirectory()) throw new Error();
      writeFileSync(temp, JSON.stringify({ accountId, ownerId, ...data }), { mode: 0o600, flag: "wx" });
      renameSync(temp, join(this.directory, key + ".json"));
    } catch {
      try { unlinkSync(temp); } catch { /* File was not created. */ }
      throw new TypeError("微信凭据保存失败，请检查本机存储权限后重新扫码。");
    }
  }

  async request(input: unknown, signal: AbortSignal): Promise<LoginResult> {
    const { action, id, pin } = fields(input);
    let bind = this.#active;
    if (action === "start") {
      this.#active?.stop.abort();
      bind = this.#active = {
        id: randomUUID(), stop: new AbortController(), code: "", baseUrl: wechatOrigin,
        attempts: 0, polling: false,
      };
    } else {
      if ((action !== "poll" && action !== "cancel") || typeof id !== "string") throw new TypeError("微信登录请求无效。");
      if (!bind || bind.id !== id) return { id, status: "expired" };
      if (action === "cancel") {
        bind.stop.abort();
        this.#active = undefined;
        return { id, status: "cancelled" };
      }
      if (bind.polling) throw new TypeError("正在检查扫码结果，请稍候。");
      if (pin !== undefined) {
        if (bind.pin !== "" || typeof pin !== "string" || !/^\d{1,16}$/.test(pin)) {
          throw new TypeError("请根据微信提示输入数字验证码。");
        }
        bind.pin = pin;
      }
      if (bind.pin === "") return { id, status: "pin" };
    }
    const stop = AbortSignal.any([signal, bind.stop.signal]);
    bind.polling = true;
    try {
      const result = await this.advance(bind, stop);
      if (this.#active === bind && (result.status === "confirmed" || result.status === "expired")) this.#active = undefined;
      return result;
    } catch (error) {
      if (stop.aborted) {
        delete bind.pin;
        return { id: bind.id, status: "cancelled" };
      }
      if (error instanceof WechatApiError && bind.code && (error.status === 0 || error.status === 408)) {
        return { id: bind.id, status: "waiting" };
      }
      delete bind.pin;
      throw error;
    } finally {
      bind.polling = false;
    }
  }

  private async advance(bind: Binding, signal: AbortSignal): Promise<LoginResult> {
    const { id } = bind;
    if (bind.code) {
      const query = new URLSearchParams({ qrcode: bind.code });
      if (bind.pin) query.set("verify_code", bind.pin);
      const row = await wechatApi(bind.baseUrl, "/ilink/bot/get_qrcode_status?" + query, { signal, timeoutMs: 35_000 });
      signal.throwIfAborted();
      checkResult(row);
      const status = row.status;
      if (typeof status === "string" && status.includes("need_verifycode")) {
        bind.pin = "";
        return { id, status: "pin" };
      }
      if (status === "wait") return { id, status: "waiting" };
      delete bind.pin;
      switch (status) {
        case "scaned_but_redirect":
          bind.baseUrl = wechatBaseUrl("https://" + text(row.redirect_host));
          return { id, status: "scanned" };
        case "scaned": return { id, status: "scanned" };
        case "binded_redirect": throw new TypeError("此微信已绑定，未收到新凭据。请检查现有绑定。");
        case "confirmed": {
          const accountId = text(row.ilink_bot_id, wechatId);
          const ownerId = text(row.ilink_user_id, wechatId);
          this.save(accountId, ownerId, credentials(row.bot_token, row.baseurl ?? bind.baseUrl));
          return { id, status: "confirmed", accountId, ownerId };
        }
        case "expired":
        case "verify_code_blocked":
          if (bind.attempts >= 3) return { id, status: "expired" };
          break;
        default: throw new TypeError("微信未返回有效的扫码状态，请重新扫码。");
      }
    }
    // A new QR always starts from the fixed host, without old credentials or a PIN.
    bind.code = "";
    bind.baseUrl = wechatOrigin;
    const row = await wechatApi(wechatOrigin, "/ilink/bot/get_bot_qrcode?bot_type=3", { signal, body: { local_token_list: [] } });
    signal.throwIfAborted();
    checkResult(row);
    const qr = text(row.qrcode_img_content);
    bind.code = text(row.qrcode);
    bind.attempts++;
    return { id, status: "qr", qr };
  }
}
