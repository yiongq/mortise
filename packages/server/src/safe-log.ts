import { randomBytes } from "node:crypto";

export type SafeEventCategory =
  | "startup_failed"
  | "worker_delivery_failed"
  | "worker_anchor_failed"
  | "worker_health_failed"
  | "shutdown_failed"
  | "export_failed"
  | "database_connection_lost";

export function freshTraceId(): string {
  return randomBytes(16).toString("hex");
}

/** Only an enumerated category and a generated trace identifier cross this output boundary. */
export function logEvent(category: SafeEventCategory, traceId = freshTraceId()): void {
  process.stdout.write(
    JSON.stringify({ time: new Date().toISOString(), category, traceId }) + "\n",
  );
}

export type RequestLog = {
  time: string;
  method: "GET" | "POST" | "DELETE" | "UNKNOWN";
  route: string;
  status: number;
  durationMs: number;
  traceId: string;
  integrationId?: string;
  resultKind?: "ok" | "refusal" | "pending" | "replayed" | "error" | "decided";
  /** Only on the Feishu callback: a reason word, never anything from the request. */
  reason?: string;
};

export function logRequest(entry: RequestLog): void {
  process.stdout.write(JSON.stringify(entry) + "\n");
}
