import crypto from "crypto";

function getCandidateKeys(): Buffer[] {
  const rawSecrets = [
    process.env.ENCRYPTION_MASTER_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.BYBIT_DEMO_API_SECRET,
    "dashpredy-dev-vault-key-change-in-production",
  ];
  const seen = new Set<string>();
  const keys: Buffer[] = [];
  for (const s of rawSecrets) {
    const clean = (s || "").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    keys.push(crypto.createHash("sha256").update(clean).digest());
  }
  return keys;
}

function getKey(): Buffer {
  return getCandidateKeys()[0];
}

export function encryptCredentials(payload: Record<string, string>): string {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptCredentials(blob: string): Record<string, string> | null {
  try {
    const raw = Buffer.from(blob, "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    for (const key of getCandidateKeys()) {
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
        return JSON.parse(plain);
      } catch {
        // Try next backward-compatible key candidate
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function maskApiKey(apiKey: string): string {
  const clean = apiKey.trim();
  if (clean.length <= 8) return "••••••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}
