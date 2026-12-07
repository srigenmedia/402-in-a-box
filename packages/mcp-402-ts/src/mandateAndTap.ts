/**
 * Google AP2 mandate hash & Visa TAP signature verification hooks.
 */

const HEX64_RX = /^[a-f0-9]{64}$/i;

function decodeBytes(val: string): Uint8Array | null {
  const clean = val.trim();
  if (/^[a-f0-9]+$/i.test(clean) && clean.length % 2 === 0) {
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  try {
    const isUrlSafe = /^[A-Za-z0-9_-]+$/.test(clean) && !clean.includes("+") && !clean.includes("/");
    const normalized = isUrlSafe
      ? clean.replace(/-/g, "+").replace(/_/g, "/") + (clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4)))
      : clean;
    const bin = atob(normalized);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function importEs384Key(keyInput: string | JsonWebKey): Promise<CryptoKey | null> {
  const algo: EcKeyImportParams = { name: "ECDSA", namedCurve: "P-384" };
  if (typeof keyInput === "object" && keyInput !== null) {
    return crypto.subtle.importKey("jwk", keyInput, algo, false, ["verify"]);
  }
  const trimmed = keyInput.trim();
  if (trimmed.startsWith("{")) {
    const jwk = JSON.parse(trimmed) as JsonWebKey;
    return crypto.subtle.importKey("jwk", jwk, algo, false, ["verify"]);
  }
  const bytes = decodeBytes(trimmed);
  if (!bytes) return null;
  try {
    return await crypto.subtle.importKey("spki", bytes as unknown as BufferSource, algo, false, ["verify"]);
  } catch {
    return crypto.subtle.importKey("raw", bytes as unknown as BufferSource, algo, false, ["verify"]);
  }
}

export async function verifyMandateAndTap(params: {
  ap2MandateHeader: string | null;
  tapSignatureHeader: string | null;
  tapPublicKeyEd25519?: string | null;
  tapPublicKeyEs384?: string | JsonWebKey | null;
  tapAlgorithm?: "ES384" | "Ed25519";
  signedPayload: string;
}): Promise<{ ok: true; ap2MandateHash: string | null; tapVerified: boolean } | { ok: false; status: 400 | 401; code: string }> {
  const raw = params.ap2MandateHeader?.trim() || null;
  if (raw && !HEX64_RX.test(raw) && !raw.startsWith("sha256:")) {
    return { ok: false, status: 400, code: "INVALID_AP2_MANDATE_HASH" };
  }
  const ap2MandateHash = raw ? raw.replace(/^sha256:/i, "").toLowerCase() : null;

  const sig = params.tapSignatureHeader?.trim() || null;
  if (!sig) return { ok: true, ap2MandateHash, tapVerified: false };

  const sigBytes = decodeBytes(sig);
  if (!sigBytes) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };

  const useEs384 =
    params.tapAlgorithm === "ES384" ||
    (params.tapAlgorithm !== "Ed25519" && Boolean(params.tapPublicKeyEs384));

  if (useEs384) {
    const keyInput = params.tapPublicKeyEs384 ?? params.tapPublicKeyEd25519 ?? null;
    if (!keyInput) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
    try {
      const key = await importEs384Key(keyInput);
      if (!key) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
      const valid = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-384" },
        key,
        sigBytes as unknown as BufferSource,
        new TextEncoder().encode(params.signedPayload) as unknown as BufferSource,
      );
      if (!valid) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
      return { ok: true, ap2MandateHash, tapVerified: true };
    } catch {
      return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
    }
  }

  if (!params.tapPublicKeyEd25519) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
  const pubBytes = decodeBytes(params.tapPublicKeyEd25519);
  if (!pubBytes) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };

  try {
    // pqc-waiver(2026-12-07..2027-06-30): Visa TAP upstream Ed25519 legacy verification
    const key = await crypto.subtle.importKey("raw", pubBytes as unknown as BufferSource, { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      "Ed25519",
      key,
      sigBytes as unknown as BufferSource,
      new TextEncoder().encode(params.signedPayload) as unknown as BufferSource,
    );
    if (!valid) return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
    return { ok: true, ap2MandateHash, tapVerified: true };
  } catch {
    return { ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" };
  }
}
