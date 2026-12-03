import {
  context,
  ROOT_CONTEXT,
  SpanKind,
  trace,
  type Span,
  type SpanContext,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

export function parseTraceparent(value: unknown): SpanContext | undefined {
  if (typeof value !== "string") return undefined;
  const match =
    /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(?:-([0-9a-f-]+))?$/.exec(value);
  if (!match || match[1] === "ff" || (match[1] === "00" && value.length !== 55)) return undefined;
  if (/^0+$/.test(match[2]) || /^0+$/.test(match[3])) return undefined;
  return {
    traceId: match[2],
    spanId: match[3],
    traceFlags: Number.parseInt(match[4], 16),
    isRemote: true,
  };
}

export interface Telemetry {
  startRequest(route: string, httpParent?: unknown, metaParent?: unknown): Span;
  startTool(name: string, parent: Span): Span;
  shutdown(): Promise<void>;
}

/** Explicit exporter only; no auto instrumentation, resource detectors, argv or URL attributes. */
export function createTelemetry(options: { otlpEndpoint?: string } = {}): Telemetry {
  const exporter = options.otlpEndpoint
    ? new OTLPTraceExporter({ url: options.otlpEndpoint })
    : undefined;
  const provider = new TracerProvider({
    sampler: exporter ? new AlwaysOnSampler() : new AlwaysOffSampler(),
    spanProcessors: exporter ? [new BatchSpanProcessor({ exporter })] : [],
  });
  const manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  const tracer = provider.getTracer("mortise/server");
  return {
    startRequest(route, httpParent, metaParent) {
      const http = parseTraceparent(httpParent);
      const meta = parseTraceparent(metaParent);
      const parent = meta ?? http;
      const parentContext = parent ? trace.setSpanContext(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
      const links =
        http && meta && (http.traceId !== meta.traceId || http.spanId !== meta.spanId)
          ? [{ context: http }]
          : [];
      return tracer.startSpan(route, { kind: SpanKind.SERVER, links }, parentContext);
    },
    startTool(name, parent) {
      return tracer.startSpan(
        name,
        { kind: SpanKind.INTERNAL },
        trace.setSpan(context.active(), parent),
      );
    },
    async shutdown() {
      try {
        await provider.shutdown();
      } finally {
        manager.disable();
      }
    },
  };
}
