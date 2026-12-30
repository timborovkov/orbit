export { reportFailure } from '@/lib/observability/errors';
export {
  ensureTelemetryContext,
  recordApprovalDecision,
  shutdownTelemetry,
  traceModelCall,
} from '@/lib/observability/telemetry';
