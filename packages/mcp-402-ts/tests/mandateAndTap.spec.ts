import { describe, expect, it } from "vitest";
import { verifyMandateAndTap } from "../src/index.js";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin);
}

describe("verifyMandateAndTap ES384 P-384 stopgap & Ed25519 compatibility", () => {
  it("verifies ES384 (P-384 / SHA-384) via JWK, SPKI, and raw keys and rejects tampered payloads", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-384" },
      true,
      ["sign", "verify"],
    );
    const payload = "math.calc:idem_pqc_001";
    const sigBuf = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-384" },
      pair.privateKey,
      new TextEncoder().encode(payload),
    );
    const sigB64 = toBase64(new Uint8Array(sigBuf));
    const sigHex = toHex(new Uint8Array(sigBuf));
    const mandate = `sha256:${"a".repeat(64)}`;

    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));

    const okJwk = await verifyMandateAndTap({
      ap2MandateHeader: mandate,
      tapSignatureHeader: sigB64,
      tapPublicKeyEs384: jwk,
      signedPayload: payload,
    });
    expect(okJwk).toEqual({ ok: true, ap2MandateHash: "a".repeat(64), tapVerified: true });

    const okJsonJwk = await verifyMandateAndTap({
      ap2MandateHeader: null,
      tapSignatureHeader: sigHex,
      tapPublicKeyEs384: JSON.stringify(jwk),
      signedPayload: payload,
    });
    expect(okJsonJwk).toEqual({ ok: true, ap2MandateHash: null, tapVerified: true });

    const okSpki = await verifyMandateAndTap({
      ap2MandateHeader: null,
      tapSignatureHeader: sigB64,
      tapPublicKeyEd25519: toBase64(spki),
      tapAlgorithm: "ES384",
      signedPayload: payload,
    });
    expect(okSpki).toEqual({ ok: true, ap2MandateHash: null, tapVerified: true });

    const okRaw = await verifyMandateAndTap({
      ap2MandateHeader: null,
      tapSignatureHeader: sigHex,
      tapPublicKeyEs384: toHex(raw),
      signedPayload: payload,
    });
    expect(okRaw).toEqual({ ok: true, ap2MandateHash: null, tapVerified: true });

    const tampered = await verifyMandateAndTap({
      ap2MandateHeader: mandate,
      tapSignatureHeader: sigB64,
      tapPublicKeyEs384: jwk,
      signedPayload: "math.calc:tampered",
    });
    expect(tampered).toEqual({ ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" });
  });

  it("preserves backward compatibility for Visa TAP Ed25519 signatures and rejects bad signatures", async () => {
    const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const payload = "tool.call:idem_ed25519_001";
    const sigBuf = await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(payload));
    const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));

    const okEd = await verifyMandateAndTap({
      ap2MandateHeader: "b".repeat(64),
      tapSignatureHeader: toBase64(new Uint8Array(sigBuf)),
      tapPublicKeyEd25519: toHex(rawPub),
      signedPayload: payload,
    });
    expect(okEd).toEqual({ ok: true, ap2MandateHash: "b".repeat(64), tapVerified: true });

    const badEd = await verifyMandateAndTap({
      ap2MandateHeader: "b".repeat(64),
      tapSignatureHeader: toBase64(new Uint8Array(sigBuf)),
      tapPublicKeyEd25519: toHex(rawPub),
      signedPayload: "tool.call:wrong_payload",
    });
    expect(badEd).toEqual({ ok: false, status: 401, code: "INVALID_TAP_SIGNATURE" });
  });
});
