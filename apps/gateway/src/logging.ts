export const gatewayLoggerOptions = {
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers['x-api-key']",
      "req.headers['x-goog-api-key']",
      "req.headers['x-byok-api-key']",
      "req.headers.cookie",
      "res.headers['set-cookie']",
      "*.apiKey",
      "*.secret",
      "*.secretEncrypted",
      "*.token",
      "*.ticket",
    ],
    censor: "[REDACTED]",
  },
  serializers: {
    req: (req: { id?: string; method?: string; url?: string }) => ({
      id: req.id,
      method: req.method,
      url: String(req.url ?? "").split("?")[0] ?? "",
    }),
  },
};
