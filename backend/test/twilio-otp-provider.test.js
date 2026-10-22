import assert from "node:assert/strict";
import { test } from "node:test";

test("Twilio provider starts an SMS verification with a Verify service", async () => {
  let module;
  try {
    module = await import("../src/twilio-otp-provider.js");
  } catch {
    assert.fail("The Twilio OTP provider module should exist.");
  }
  assert.equal(typeof module.TwilioOtpProvider, "function");

  const requests = [];
  const provider = new module.TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: "VA123456789",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 201 };
    },
  });

  await provider.sendCode("+919601197952");

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://verify.twilio.com/v2/Services/VA123456789/Verifications");
  assert.equal(requests[0].options.method, "POST");
  assert.deepEqual(requests[0].options.headers, {
    authorization: `Basic ${Buffer.from("AC123456789:twilio-auth-token").toString("base64")}`,
    "content-type": "application/x-www-form-urlencoded",
  });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].options.body)), {
    To: "+919601197952",
    Channel: "sms",
  });
});

test("Twilio provider checks the submitted code with the Verify service", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const requests = [];
  const provider = new TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: " VA123456789 ",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ status: "approved" }) };
    },
  });

  assert.equal(await provider.verifyCode("+919601197952", "654321"), true);

  assert.equal(requests[0].url, "https://verify.twilio.com/v2/Services/VA123456789/VerificationCheck");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].options.body)), {
    To: "+919601197952",
    Code: "654321",
  });
});

test("Twilio provider rejects a code that Verify has not approved", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const provider = new TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: "VA123456789",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: "pending" }) }),
  });

  assert.equal(await provider.verifyCode("+919601197952", "000000"), false);
});

test("Twilio provider distinguishes expired or missing verifications from an incorrect code", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const responses = [
    { ok: false, status: 404 },
    { ok: true, status: 200, json: async () => ({ status: "expired" }) },
    { ok: true, status: 200, json: async () => ({ status: "not_found" }) },
  ];

  for (const response of responses) {
    const provider = new TwilioOtpProvider({
      accountSid: "AC123456789",
      authToken: "twilio-auth-token",
      verifyServiceSid: "VA123456789",
      fetchImpl: async () => response,
    });
    assert.equal(await provider.verifyCode("+919601197952", "000000"), "expired");
  }
});

test("Twilio provider rejects incomplete configuration", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const fetchImpl = async () => ({ ok: true, status: 201 });

  assert.throws(
    () => new TwilioOtpProvider({ authToken: "token", verifyServiceSid: "VA123", fetchImpl }),
    /TWILIO_ACCOUNT_SID/,
  );
  assert.throws(
    () => new TwilioOtpProvider({ accountSid: "AC123", verifyServiceSid: "VA123", fetchImpl }),
    /TWILIO_AUTH_TOKEN/,
  );
  assert.throws(
    () => new TwilioOtpProvider({ accountSid: "AC123", authToken: "token", fetchImpl }),
    /TWILIO_VERIFY_SERVICE_SID/,
  );
});

test("Twilio provider reports delivery failure without exposing sensitive request data", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const provider = new TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: "VA123456789",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });

  await assert.rejects(
    provider.sendCode("+919601197952", "654321"),
    (error) => {
      assert.equal(error.message, "Twilio Verify request failed with status 401.");
      assert.doesNotMatch(error.message, /twilio-auth-token|654321|\+919601197952/);
      return true;
    },
  );
});

test("Twilio provider sanitizes network errors", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  const provider = new TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: "VA123456789",
    fetchImpl: async () => {
      throw new Error("request with twilio-auth-token and 654321 failed");
    },
  });

  await assert.rejects(
    provider.sendCode("+919601197952", "654321"),
    (error) => {
      assert.equal(error.message, "Twilio Verify request failed.");
      assert.doesNotMatch(error.message, /twilio-auth-token|654321|\+919601197952/);
      return true;
    },
  );
});

test("Twilio provider aborts a stalled request", async () => {
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  let observedSignal;
  const provider = new TwilioOtpProvider({
    accountSid: "AC123456789",
    authToken: "twilio-auth-token",
    verifyServiceSid: "VA123456789",
    requestTimeoutMs: 5,
    fetchImpl: async (_url, options) => {
      observedSignal = options.signal;
      if (!observedSignal) return { ok: true, status: 201 };
      return new Promise((_resolve, reject) => {
        const fallback = setTimeout(() => reject(new Error("test timeout")), 250);
        observedSignal.addEventListener("abort", () => {
          clearTimeout(fallback);
          reject(observedSignal.reason);
        }, { once: true });
      });
    },
  });

  await assert.rejects(
    provider.sendCode("+919601197952", "654321"),
    { message: "Twilio Verify request failed." },
  );
  assert.equal(observedSignal.aborted, true);
});

test("server selects the OTP provider from the configured mode", async () => {
  const server = await import("../src/server.js");
  const { DevelopmentOtpProvider, DisabledOtpProvider } = await import("../src/api.js");
  const { TwilioOtpProvider } = await import("../src/twilio-otp-provider.js");
  assert.equal(typeof server.createOtpProvider, "function");

  const fetchImpl = async () => ({ ok: true, status: 201 });
  const twilio = server.createOtpProvider({
    NODE_ENV: "production",
    OTP_PROVIDER: "twilio",
    TWILIO_ACCOUNT_SID: "AC123456789",
    TWILIO_AUTH_TOKEN: "twilio-auth-token",
    TWILIO_VERIFY_SERVICE_SID: "VA123456789",
  }, fetchImpl);
  const development = server.createOtpProvider({
    NODE_ENV: "development",
    OTP_PROVIDER: "development",
    DEV_OTP_CODE: "987654",
  }, fetchImpl);
  const productionDevelopment = server.createOtpProvider({
    NODE_ENV: "production",
    OTP_PROVIDER: "development",
  }, fetchImpl);
  const disabled = server.createOtpProvider({ NODE_ENV: "production" }, fetchImpl);

  assert.ok(twilio instanceof TwilioOtpProvider);
  assert.equal(twilio.isConfigured, true);
  assert.ok(development instanceof DevelopmentOtpProvider);
  assert.equal(development.createCode(), "987654");
  assert.ok(productionDevelopment instanceof DisabledOtpProvider);
  assert.ok(disabled instanceof DisabledOtpProvider);
});
