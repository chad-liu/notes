import "server-only";
import { createHash, randomBytes } from "node:crypto";

// 連接器金鑰：nt_ + 32 bytes 隨機值（base64url）。資料庫只存 SHA-256。
const TOKEN = /^nt_[A-Za-z0-9_-]{43}$/;

export const newMcpToken = () => `nt_${randomBytes(32).toString("base64url")}`;
export const isMcpToken = (token: string) => TOKEN.test(token);
export const hashMcpToken = (token: string) => createHash("sha256").update(token).digest("hex");
