// Preloaded by the worker's start command so Sentry also instruments the modules the entry
// imports statically. The package belongs to the worker, so it cannot be preloaded by name from
// the repository root.
import '@sentry/bun/import';
