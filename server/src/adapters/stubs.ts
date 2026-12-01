import { randomInt } from "node:crypto";
import type { Adapters, GeocoderPort, MailPort, OneTimeCodePort, PosSignaturePort, SupplierPort } from "./ports";

/**
 * Deterministic stand-ins for external systems (Test Plan §3.4: "controlled
 * replacements"). Used in development, tests and the demo. Each one exposes its
 * recorded calls so tests can check side effects.
 */

export class StubSupplier implements SupplierPort {
  readonly sent: { orderId: string; idempotencyKey: string }[] = [];
  failNext = false;

  async sendOrder(input: Parameters<SupplierPort["sendOrder"]>[0]) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Simulated supplier outage");
    }
    const existing = this.sent.find((s) => s.idempotencyKey === input.idempotencyKey);
    if (!existing) this.sent.push({ orderId: input.orderId, idempotencyKey: input.idempotencyKey });
    return { confirmationId: `CONF-${input.orderId}` };
  }
}

/** A few synthetic ZIP centroids near the seeded stores. */
const ZIP_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  "07043": { lat: 40.8649, lng: -74.1987 },
  "07011": { lat: 40.8784, lng: -74.1426 },
  "07102": { lat: 40.7357, lng: -74.1724 },
  "07042": { lat: 40.8126, lng: -74.2124 },
};

export class StubGeocoder implements GeocoderPort {
  available = true;

  async resolveZip(zip: string) {
    return ZIP_CENTROIDS[zip] ?? null;
  }

  directionsUrl(to: { lat: number; lng: number }) {
    return this.available ? `https://maps.example/directions?to=${to.lat},${to.lng}` : null;
  }
}

/** Records every message. Set `failNext` to simulate a provider outage. */
export class StubMail implements MailPort {
  readonly outbox: { to: string; subject: string; text: string }[] = [];
  failNext = false;

  async send(message: { to: string; subject: string; text: string }) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Simulated mail outage");
    }
    this.outbox.push(message);
  }
}

/**
 * Development mail: prints each message to the server console so a developer can
 * read the emailed sign-in code. The prototype has no real email provider. A
 * production deployment must plug one into MailPort.
 */
export class ConsoleMail extends StubMail {
  override async send(message: { to: string; subject: string; text: string }) {
    await super.send(message);
    console.log(`[mail] to=${message.to} subject="${message.subject}"\n${message.text}\n`);
  }
}

/** Test Plan T01 control: "The email adapter will issue 123456". */
export const DEV_SIGN_IN_CODE = "123456";

export class FixedOneTimeCodes implements OneTimeCodePort {
  constructor(private readonly code = DEV_SIGN_IN_CODE) {}
  generate() {
    return this.code;
  }
}

/** Uniformly random 6-digit codes from the operating system's CSPRNG. */
export class RandomOneTimeCodes implements OneTimeCodePort {
  generate() {
    return String(randomInt(0, 1_000_000)).padStart(6, "0");
  }
}

/** Accepts the fixed development signature "dev-signature". Replace with HMAC when M14 is built. */
export class StubPosSignature implements PosSignaturePort {
  verify(_rawBody: string, signature: string | undefined) {
    return signature === "dev-signature";
  }
}

/** Adapters for tests and drivers: everything recorded, sign-in code always 123456. */
export function createStubAdapters(): Adapters {
  return {
    supplier: new StubSupplier(),
    geocoder: new StubGeocoder(),
    mail: new StubMail(),
    oneTimeCodes: new FixedOneTimeCodes(),
    posSignature: new StubPosSignature(),
  };
}

/**
 * Adapters for a running server. Email is printed to the console. MFA_MODE=dev
 * issues the fixed code 123456; MFA_MODE=email issues random codes.
 */
export function createAdapters(config: { mfaMode: "email" | "dev" }): Adapters {
  return {
    ...createStubAdapters(),
    mail: new ConsoleMail(),
    oneTimeCodes: config.mfaMode === "dev" ? new FixedOneTimeCodes() : new RandomOneTimeCodes(),
  };
}
