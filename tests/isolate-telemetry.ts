// Tests must not export to a developer's Sentry or Langfuse project. Their background
// exporters also call fetch while a test has it stubbed, which breaks call-count assertions.
// Bun has already loaded `.env` when this preload runs. Telemetry tests set their own values.
for (const key of Object.keys(process.env)) {
  if (/^(NEXT_PUBLIC_)?SENTRY_|^LANGFUSE_/.test(key)) delete process.env[key];
}
