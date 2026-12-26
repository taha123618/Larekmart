import assert from "node:assert";
import {
  Logger,
  isPiiLogKey,
  isSensitiveLogKey,
  redactSensitiveData,
} from "../src/index.js";

function runLoggerRedactionTests() {
  console.log("=== @repo/monitoring Logger Redaction Tests ===");

  // 1. Sensitive key deny-list coverage
  for (const key of [
    "password",
    "passwordHash",
    "authorization",
    "cookie",
    "x-internal-secret",
    "accessToken",
    "refresh_token",
    "apiKey",
    "api-key",
    "clientSecret",
    "stripeSecretKey",
    "privateKey",
    "creditCard",
    "cardNumber",
    "cvv",
    "ssn",
    "signature",
    // PII keys (GDPR Art. 5/32)
    "email",
    "emailAddress",
    "customerEmail",
    "e-mail",
    "phone",
    "phoneNumber",
    "customerPhone",
    "mobileNumber",
    "address",
    "addressLine1",
    "shippingAddress",
    "postalCode",
    "zipCode",
    "firstName",
    "lastName",
    "fullName",
    "dateOfBirth",
    "dob",
    "ipAddress",
  ]) {
    assert.strictEqual(
      isSensitiveLogKey(key),
      true,
      `Expected "${key}" to be treated as sensitive`,
    );
  }
  for (const key of [
    "userId",
    "orderId",
    "amount",
    "route",
    "statusCode",
    "requestId",
    "stack",
    "name",
    "serviceName",
    "eventType",
  ]) {
    assert.strictEqual(
      isSensitiveLogKey(key),
      false,
      `Expected "${key}" to remain loggable`,
    );
  }
  console.log(
    "  ✓ Sensitive key deny-list classifies credentials, card data, and PII",
  );

  // 1b. PII helper only flags personal-data keys
  for (const key of ["email", "phoneNumber", "shippingAddress", "lastName"]) {
    assert.strictEqual(
      isPiiLogKey(key),
      true,
      `Expected "${key}" to be classified as PII`,
    );
  }
  for (const key of ["password", "accessToken", "userId", "name"]) {
    assert.strictEqual(
      isPiiLogKey(key),
      false,
      `Expected "${key}" not to be classified as PII`,
    );
  }
  console.log(
    "  ✓ isPiiLogKey isolates personal-data keys from credential keys",
  );

  // 2. Deep redaction preserves safe fields
  const nestedInput = {
    userId: "user_123",
    amount: 4200,
    nested: {
      password: "p@ssw0rd!",
      headers: {
        Authorization: "Bearer abc.def.ghi",
        "x-internal-secret": "shared-secret",
        cookie: "sid=xyz",
        "x-request-id": "req-1",
      },
      payment: { cardNumber: "4242424242424242", cvv: "123" },
      apiKey: "sk_live_123",
      customer: {
        email: "alice@example.com",
        phoneNumber: "+1-555-0100",
        firstName: "Alice",
        lastName: "Liddell",
        shippingAddress: "42 Rabbit Hole Lane",
      },
    },
    list: [{ accessToken: "tok_1", safe: "ok" }],
  };
  const serialized = JSON.stringify(redactSensitiveData(nestedInput));
  for (const secret of [
    "p@ssw0rd!",
    "abc.def.ghi",
    "shared-secret",
    "sid=xyz",
    "4242424242424242",
    "sk_live_123",
    "tok_1",
    "alice@example.com",
    "+1-555-0100",
    "Alice",
    "Liddell",
    "42 Rabbit Hole Lane",
  ]) {
    assert.ok(
      !serialized.includes(secret),
      `Redacted output leaked sensitive value: ${secret}`,
    );
  }
  assert.ok(
    serialized.includes('"password":"[REDACTED]"'),
    "password must be replaced with [REDACTED]",
  );
  assert.ok(
    serialized.includes('"x-request-id":"req-1"'),
    "non-sensitive headers must be preserved",
  );
  assert.ok(
    serialized.includes('"safe":"ok"') &&
      serialized.includes('"userId":"user_123"'),
    "safe metadata fields must be preserved",
  );
  console.log(
    "  ✓ Nested credentials, headers, card fields, and PII redacted; safe fields kept",
  );

  // 3. Circular references and BigInt remain safe to serialize
  const circular: Record<string, unknown> = { orderId: "order-1", total: 10n };
  circular.self = circular;
  const sanitized = redactSensitiveData(circular) as Record<string, unknown>;
  assert.strictEqual(sanitized.total, "10");
  assert.strictEqual(sanitized.self, "[Circular]");
  assert.strictEqual(sanitized.orderId, "order-1");
  console.log("  ✓ Circular references and BigInt serialized safely");

  // 4. Logger end-to-end output (JSON) never leaks secrets
  const captured: string[] = [];
  const originalStdoutWrite = process.stdout.write;
  const originalStderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array, ..._rest: unknown[]) => {
    captured.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ..._rest: unknown[]) => {
    captured.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;

  let output = "";
  try {
    const logger = new Logger({
      serviceName: "redaction-test",
      environment: "test",
      minLevel: "debug",
      prettyPrint: false,
    });
    logger.info("Payment received", {
      requestId: "req-42",
      userId: "user-7",
      amount: 1999,
      password: "p@ssw0rd!",
      headers: {
        Authorization: "Bearer abc.def.ghi",
        "x-internal-secret": "shared-secret",
      },
      payment: { cardNumber: "4242424242424242", cvv: "123" },
      email: "bob@example.com",
      phone: "+1-555-0199",
      address: "221B Baker Street",
    });
    const failure = Object.assign(new Error("upstream failed"), {
      config: { clientSecret: "cs_test_123" },
      password: "err-pass",
    });
    logger.error("Database error", failure);
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }

  output = captured.join("");
  const lines = output.trim().split("\n");
  assert.strictEqual(
    lines.length,
    2,
    "expected one stdout line and one stderr line",
  );
  const infoEntry = JSON.parse(lines[0]!) as {
    requestId?: string;
    userId?: string;
    metadata?: Record<string, unknown>;
  };
  assert.strictEqual(infoEntry.requestId, "req-42");
  assert.strictEqual(infoEntry.userId, "user-7");
  assert.strictEqual(infoEntry.metadata?.amount, 1999);

  for (const secret of [
    "p@ssw0rd!",
    "abc.def.ghi",
    "shared-secret",
    "4242424242424242",
    "cs_test_123",
    "err-pass",
    "bob@example.com",
    "+1-555-0199",
    "221B Baker Street",
  ]) {
    assert.ok(
      !output.includes(secret),
      `Logger output leaked sensitive value: ${secret}`,
    );
  }
  assert.ok(
    output.includes("[REDACTED]"),
    "Logger output must contain redaction markers",
  );
  console.log(
    "  ✓ Logger metadata and error extras emit [REDACTED], never raw secrets",
  );

  console.log("=== ALL LOGGER REDACTION TESTS PASSED ===");
}

runLoggerRedactionTests();
