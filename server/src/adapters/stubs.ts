import { findCoordinates } from "zipcodes-us";
import nodemailer from "nodemailer";
import type { AppConfig } from "../config";
import { randomInt } from "node:crypto";
import type { Adapters, GeocoderPort, MailPort, OneTimeCodePort, SupplierPort } from "./ports";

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
    return this.available ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${to.lat},${to.lng}`)}` : null;
  }
}

/** Resolve U.S. postal codes locally using GeoNames coordinates (CC BY 4.0). */
class PostalGeocoder extends StubGeocoder {
  override async resolveZip(zip: string) {
    const { latitude, longitude, isValid } = findCoordinates(zip);
    return isValid ? { lat: latitude, lng: longitude } : null;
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

/** Adapters for tests and drivers: everything recorded, sign-in code always 123456. */
export function createStubAdapters(): Adapters {
  return {
    supplier: new StubSupplier(),
    geocoder: new StubGeocoder(),
    mail: new StubMail(),
    oneTimeCodes: new FixedOneTimeCodes(),
    customerVerificationCode: () => "654321",
  };
}

/**
 * Adapters for a running server. Email is printed to the console. MFA_MODE=dev
 * issues the fixed code 123456; MFA_MODE=email issues random codes.
 */
export function createAdapters(config: Pick<AppConfig, "mfaMode" | "smtp">): Adapters {
  const smtp = config.smtp;
  const transport = smtp && nodemailer.createTransport({
    url: smtp.url,
    requireTLS: smtp.url.startsWith("smtp:"),
    connectionTimeout: 10_000,
    socketTimeout: 30_000,
  }, { from: smtp.from });
  const mail: MailPort = transport ? {
    async send(message) {
      const result = await transport.sendMail(message);
      if (result.accepted.length !== 1) throw new Error("Email was not accepted");
    },
  } : new ConsoleMail();
  return {
    supplier: new StubSupplier(),
    geocoder: new PostalGeocoder(),
    mail,
    oneTimeCodes: config.mfaMode === "dev" ? new FixedOneTimeCodes() : new RandomOneTimeCodes(),
    customerVerificationCode: config.mfaMode === "dev" ? () => DEV_SIGN_IN_CODE : undefined,
  };
}
