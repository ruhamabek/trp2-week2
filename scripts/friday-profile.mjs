// Opt-in builder and independent examiner using the same configured gateway.
// Keep provider keys out of CLI arguments. Never use this in the sandbox.
process.env.BUILDER_MODEL = "gemini-3.1-flash-lite";
process.env.FAST_MODEL = "gemini-2.5-flash";
process.env.EXAMINER_MODEL = "gemini-3.5-flash-lite";
process.env.EXAMINER_OPENAI_BASE_URL =
  process.env.SIMHOURS_MODEL_OPENAI_BASE_URL;
process.env.EXAMINER_API_KEY = process.env.SIMHOURS_MODEL_API_KEY;
process.env.REGISTERED_MODELS =
  "gemini-3.1-flash-lite,gemini-2.5-flash,gemini-3.5-flash-lite";
delete process.env.FALLBACK_MODEL;
process.env.FACTORY_MODEL_TIMEOUT_MS = "75000";
