/**
 * OpenTelemetry → Langfuse (OTLP over HTTP/protobuf). Only agent turns and warning deliveries are
 * traced; the 30 s poller is not (2,880 polls a day would burn the free quota), its metrics go to
 * Postgres. Without Langfuse keys, tracing stays a no-op and the app runs the same.
 */
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

export interface Tracing {
  enabled: boolean;
  /** Flush pending spans (on shutdown). */
  shutdown(): Promise<void>;
}

export function startTracing(env: NodeJS.ProcessEnv = process.env): Tracing {
  const pk = env.LANGFUSE_PUBLIC_KEY;
  const sk = env.LANGFUSE_SECRET_KEY;
  if (!pk || !sk) return { enabled: false, shutdown: async () => {} };
  const base = (env.LANGFUSE_BASE_URL ?? 'https://cloud.langfuse.com').replace(/\/$/, '');
  const exporter = new OTLPTraceExporter({
    url: `${base}/api/public/otel/v1/traces`,
    headers: {
      Authorization: `Basic ${Buffer.from(`${pk}:${sk}`).toString('base64')}`,
      'x-langfuse-ingestion-version': '4',
    },
  });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': 'rodalies-radar',
      'deployment.environment': env.APP_ENV ?? 'local',
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter, scheduledDelayMillis: 2000 })],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  return { enabled: true, shutdown: () => provider.shutdown() };
}
