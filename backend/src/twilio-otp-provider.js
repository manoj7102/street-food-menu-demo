export class TwilioOtpProvider {
  constructor({ accountSid, authToken, verifyServiceSid, requestTimeoutMs = 10_000, fetchImpl = globalThis.fetch }) {
    if (typeof accountSid !== "string" || !accountSid.trim()) {
      throw new TypeError("Twilio OTP provider requires TWILIO_ACCOUNT_SID.");
    }
    if (typeof authToken !== "string" || !authToken.trim()) {
      throw new TypeError("Twilio OTP provider requires TWILIO_AUTH_TOKEN.");
    }
    if (typeof verifyServiceSid !== "string" || !verifyServiceSid.trim()) {
      throw new TypeError("Twilio OTP provider requires TWILIO_VERIFY_SERVICE_SID.");
    }
    this.accountSid = accountSid.trim();
    this.authToken = authToken.trim();
    this.verifyServiceSid = verifyServiceSid.trim();
    this.requestTimeoutMs = requestTimeoutMs;
    this.fetchImpl = fetchImpl;
    this.isConfigured = true;
  }

  async request(path, body) {
    try {
      return await this.fetchImpl(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.verifyServiceSid)}/${path}`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64")}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams(body),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        },
      );
    } catch {
      throw new Error("Twilio Verify request failed.");
    }
  }

  async sendCode(phone) {
    const response = await this.request("Verifications", { To: phone, Channel: "sms" });
    if (!response.ok) throw new Error(`Twilio Verify request failed with status ${response.status}.`);
  }

  async verifyCode(phone, code) {
    const response = await this.request("VerificationCheck", { To: phone, Code: code });
    if (response.status === 404) return "expired";
    if (!response.ok) throw new Error(`Twilio Verify request failed with status ${response.status}.`);
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Twilio Verify request failed.");
    }
    if (["expired", "not_found"].includes(result?.status)) return "expired";
    return result?.status === "approved";
  }
}
