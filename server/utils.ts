import path from "path";
import crypto from "crypto";
import iconv from "iconv-lite";
import type { AuthenticationType, AuthHandlerMiddleware } from "ssh2";

/** Decode child_process output, falling back from UTF-8 to Windows GBK (cp936) when replacement chars appear. */
export function decodeCommandOutput(buffer: Buffer): string {
  const utf8 = buffer.toString("utf-8");
  if (utf8.includes("\uFFFD")) {
    return iconv.decode(buffer, "cp936");
  }
  return utf8;
}

/** Validate a hostname or IP target to prevent CLI option injection and malformed requests. */
export function isSafeTarget(target: unknown): target is string {
  if (typeof target !== "string") return false;
  const trimmed = target.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (trimmed.startsWith("-")) return false;
  if (/[\s\0;&|`$<>\\'"()]/.test(trimmed)) return false;
  return true;
}

/** Resolve a requested file path safely inside rootDir, returning null on path traversal attempts. */
export function isSafePathWithinRoot(rootDir: string, requestedFile: string): string | null {
  if (!requestedFile || requestedFile.includes("\0")) return null;
  const safeRoot = path.resolve(rootDir);
  const relativePart = requestedFile.replace(/^[/\\]+/, "");
  if (!relativePart) return null;
  const resolved = path.resolve(safeRoot, relativePart);
  if (resolved === safeRoot || !resolved.startsWith(safeRoot + path.sep)) {
    return null;
  }
  return resolved;
}

/** Sanitize a client-provided transfer ID for safe local temp filename construction. */
export function sanitizeTransferId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned || "transfer";
}

export interface PortScanValidationResult {
  valid: boolean;
  error?: string;
  targets?: string[];
  ports?: number[];
}

/** Validate and bound port scan targets and ports to prevent backend resource exhaustion. */
export function validatePortScanInput(rawTargets: unknown, rawPorts: unknown): PortScanValidationResult {
  if (!Array.isArray(rawTargets) || !Array.isArray(rawPorts)) {
    return { valid: false, error: "Targets and ports arrays are required" };
  }
  const targets = rawTargets
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.trim())
    .filter(Boolean);

  if (targets.length === 0 || targets.length > 256) {
    return { valid: false, error: "Target count must be between 1 and 256" };
  }
  if (!targets.every((t) => isSafeTarget(t))) {
    return { valid: false, error: "Invalid target host in targets list" };
  }

  const ports = rawPorts
    .map((p) => (typeof p === "number" ? p : parseInt(String(p), 10)))
    .filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535);

  if (ports.length === 0 || ports.length > 65535) {
    return { valid: false, error: "Port count must be between 1 and 65535" };
  }
  if (targets.length * ports.length > 65536) {
    return { valid: false, error: "Total scan probes (targets x ports) cannot exceed 65536" };
  }

  return { valid: true, targets, ports };
}

export interface SftpConnectParams {
  host: string;
  port?: string | number;
  user?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  readyTimeout?: number;
  timeoutSec?: number | string;
}

/** Clamp user-configured connection timeout (seconds) into [5s, 300s] and convert to milliseconds. */
export function resolveConnectTimeoutMs(timeoutSec: unknown, fallbackMs = 25000): number {
  if (timeoutSec === undefined || timeoutSec === null || String(timeoutSec).trim() === "") {
    return fallbackMs;
  }
  const parsed = Number(timeoutSec);
  if (!Number.isFinite(parsed)) {
    return fallbackMs;
  }
  const clampedSec = Math.min(300, Math.max(5, Math.round(parsed)));
  return clampedSec * 1000;
}

/** Build ssh2/sftp connect config with extended timeout, keyboard-interactive support, and multi-factor auth ordering. */
export function buildSftpConnectConfig(params: SftpConnectParams) {
  const parsedPort = typeof params.port === "number" ? params.port : parseInt(String(params.port || ""), 10);
  const port = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22;
  const hasPrivateKey = typeof params.privateKey === "string" && params.privateKey.trim().length > 0;
  const hasPassword = typeof params.password === "string" && params.password.length > 0;

  let triedPublicKey = false;
  let triedPassword = false;
  let triedKeyboard = false;
  let triedNone = false;

  const authHandler = ((
    authsLeft: AuthenticationType[] | null,
    _partialSuccess: boolean,
    callback: (nextAuth: AuthenticationType | false) => void
  ) => {
    if (authsLeft === null) {
      if (hasPrivateKey) {
        triedPublicKey = true;
        return callback("publickey");
      }
      if (hasPassword) {
        triedPassword = true;
        return callback("password");
      }
      triedNone = true;
      return callback("none");
    }

    if (hasPrivateKey && authsLeft.includes("publickey") && !triedPublicKey) {
      triedPublicKey = true;
      return callback("publickey");
    }
    if (authsLeft.includes("password") && !triedPassword) {
      triedPassword = true;
      return callback("password");
    }
    if (authsLeft.includes("keyboard-interactive") && !triedKeyboard) {
      triedKeyboard = true;
      return callback("keyboard-interactive");
    }
    if (!hasPrivateKey && !hasPassword && authsLeft.includes("none") && !triedNone) {
      triedNone = true;
      return callback("none");
    }
    return callback(false);
  }) as unknown as AuthHandlerMiddleware;

  return {
    host: params.host.trim(),
    port,
    username: (params.user || "").trim() || "anonymous",
    password: params.password ?? "",
    ...(hasPrivateKey ? { privateKey: params.privateKey!.trim() } : {}),
    ...(hasPrivateKey && params.passphrase ? { passphrase: params.passphrase } : {}),
    readyTimeout: params.readyTimeout ?? resolveConnectTimeoutMs(params.timeoutSec, 25000),
    tryKeyboard: true,
    authHandler,
  };
}

/** Build an opaque pool key for reusing SFTP connections matching the exact host/port/auth credentials. */
export function buildSftpPoolKey(params: SftpConnectParams): string {
  const parsedPort = typeof params.port === "number" ? params.port : parseInt(String(params.port || ""), 10);
  const port = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22;
  const payload = JSON.stringify([
    params.host.trim().toLowerCase(),
    port,
    (params.user || "").trim() || "anonymous",
    params.password ?? "",
    (params.privateKey || "").trim(),
    params.passphrase ?? "",
  ]);
  return crypto.createHash("sha256").update(payload).digest("hex");
}

/** Check whether an HTTP request originates from the local loopback interface. */
export function isLoopbackAddress(remoteAddress: unknown): boolean {
  if (typeof remoteAddress !== "string") return false;
  return (
    remoteAddress === "127.0.0.1" ||
    remoteAddress === "::1" ||
    remoteAddress === "::ffff:127.0.0.1"
  );
}

/** Extract a safe single-segment filename from a remote or local path. */
export function sanitizeLocalFilename(rawPath: string, fallback = "download.bin"): string {
  const normalized = String(rawPath || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).replace(/[\0<>:"/\\|?*]/g, "_").trim();
  if (!base || base === "." || base === "..") return fallback;
  return base;
}

/** Extract concise, non-sensitive SSH/SFTP handshake diagnostic lines for connection logs. */
export function formatSshHandshakeDebugLine(rawLine: string): string | null {
  const line = String(rawLine || "").trim();
  if (!line) return null;
  if (line === "Socket connected") return "TCP 连接已建立";
  const remoteIdentMatch = line.match(/^Remote ident:\s*'?([^']+)'?$/);
  if (remoteIdentMatch) return `服务端版本标识 (Banner): ${remoteIdentMatch[1]}`;
  if (line.startsWith("Handshake: KEX algorithm:")) {
    return `密钥交换算法: ${line.slice("Handshake: KEX algorithm:".length).trim()}`;
  }
  if (line.startsWith("Handshake: Host key format:")) {
    return `主机密钥格式: ${line.slice("Handshake: Host key format:".length).trim()}`;
  }
  if (line.startsWith("Handshake: C->S Cipher:")) {
    return `协商加密算法: ${line.slice("Handshake: C->S Cipher:".length).trim()}`;
  }
  if (line.startsWith("Handshake: C->S MAC:")) {
    return `协商校验算法: ${line.slice("Handshake: C->S MAC:".length).trim()}`;
  }
  if (line === "Handshake completed") return "SSH 密钥交换与加密协商完成";
  if (line === "Inbound: Received SERVICE_ACCEPT (ssh-userauth)") {
    return "服务端已接受认证服务 (ssh-userauth)";
  }
  if (line.startsWith("Outbound: Sending USERAUTH_REQUEST")) {
    return `已发送认证请求: ${line.slice("Outbound: Sending USERAUTH_REQUEST".length).trim()}（等待服务端应答）`;
  }
  if (line.startsWith("Inbound: Received USERAUTH_FAILURE")) {
    return `服务端返回认证挑战/拒绝: ${line.slice("Inbound: Received USERAUTH_FAILURE".length).trim()}`;
  }
  if (line === "Inbound: Received USERAUTH_SUCCESS") return "身份认证已通过";
  if (line.startsWith("Inbound: Received DISCONNECT")) return `服务端主动断开连接: ${line}`;
  return null;
}

