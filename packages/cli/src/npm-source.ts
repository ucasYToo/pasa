import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import semver from "semver";

export const distributionName = "pasa-cli";

export interface Candidate {
  version: string;
  integrity: string;
  tarball: string;
  notes?: string;
}

class SourceError extends TypeError {}

function address(value: string) {
  const url = typeof value === "string" && /^https?:\/\//i.test(value) && URL.parse(value);
  if (!url || url.username || url.password || /[\s\\?#]/.test(value)
      || (url.protocol !== "https:" && !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) {
    throw new SourceError("请使用不含凭据的 HTTPS 更新地址。本机测试可用回环 HTTP。");
  }
  return url;
}

export function trustedRegistry(value: string): string {
  const url = address(value);
  url.pathname = url.pathname.replace(/\/*$/, "/");
  return url.href;
}

function archive(registry: string, tarball: string, integrity: string) {
  const url = address(tarball);
  if (url.origin !== address(registry).origin) throw new SourceError("安装包与更新源不同源。");
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
    throw new SourceError("缺少有效的 SHA-512 安装包校验值。");
  }
  return url.href;
}

// Bound the decoded bytes too. A response can be compressed or have no Content-Length.
async function read(url: string, limit: number, timeout: number, signal?: AbortSignal) {
  const timer = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([timer, signal]) : timer;
  try {
    const response = await fetch(url, { redirect: "error", signal: stop });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new SourceError(`更新源请求失败（HTTP ${response.status}）。`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    if (Number(response.headers.get("content-length")) <= limit) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks, size);
        size += value.byteLength;
        if (size > limit) break;
        chunks.push(value);
      }
    }
    await reader.cancel();
    throw new SourceError("更新源响应过大。");
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if (signal?.aborted) throw new SourceError("已取消更新。");
    throw new SourceError(timer.aborted ? "更新源请求超时。" : "无法访问更新源，请检查网络和地址。");
  }
}

export async function latest(registry: string, currentVersion: string, signal?: AbortSignal): Promise<Candidate | undefined> {
  const bytes = await read(trustedRegistry(registry) + distributionName + "/latest", 1024 ** 2, 10_000, signal);
  let data;
  try { data = JSON.parse(bytes.toString("utf8")); }
  catch { throw new SourceError("更新源返回的版本信息无效。"); }
  if (data?.name !== distributionName || data.pasaDistribution !== 1) {
    throw new SourceError("更新源没有返回 Pasa 发行包。");
  }
  const { version, dist, engines, pasaReleaseNotes } = data;
  if (typeof version !== "string" || !semver.valid(version) || !semver.valid(currentVersion)) {
    throw new SourceError("Pasa 版本号无效。");
  }
  if (!/^\d+\.\d+\.\d+$/.test(version) || !semver.gt(version, currentVersion)) return;
  if (typeof engines?.node !== "string" || !engines.node.trim() || !semver.satisfies(process.versions.node, engines.node)) {
    throw new SourceError("新版 Pasa 与本机 Node.js 版本不兼容。");
  }
  const tarball = archive(registry, dist?.tarball, dist?.integrity);
  const notes = typeof pasaReleaseNotes === "string"
    ? pasaReleaseNotes.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 300) : "";
  return { version, tarball, integrity: dist.integrity, ...(notes && { notes }) };
}

export async function download(registry: string, candidate: Candidate, file: string, signal?: AbortSignal): Promise<void> {
  const url = archive(registry, candidate.tarball, candidate.integrity);
  const bytes = await read(url, 32 * 1024 ** 2, 90_000, signal);
  if ("sha512-" + createHash("sha512").update(bytes).digest("base64") !== candidate.integrity) {
    throw new SourceError("安装包校验失败，已停止更新。");
  }
  try { await writeFile(file, bytes, { flag: "wx", mode: 0o600, signal }); }
  catch { throw new SourceError(signal?.aborted ? "已取消更新。" : "无法写入临时安装包。"); }
}
