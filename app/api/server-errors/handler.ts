import { metricsAuthorized } from "@/modules/admin/instance-ops";
import { hoursParam, serverErrors } from "@/modules/platform/server-errors";

// The collected server errors for an outside monitoring tool, enabled with
// FLOWPLAN_METRICS_TOKEN like /api/metrics. Read-only; what leaves the
// instance is decided in modules/platform/server-errors.ts.
export async function GET(request: Request) {
  const authorized = metricsAuthorized(request.headers.get("authorization"));
  if (authorized === null)
    return Response.json(
      { error: "Metriken sind nicht aktiviert." },
      { status: 404 },
    );
  if (!authorized)
    return Response.json(
      { error: "Ungültiges Metrik-Token." },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  const noStore = { "Cache-Control": "no-store" };
  const hours = hoursParam(new URL(request.url).searchParams.get("hours"));
  if (hours === null)
    return Response.json(
      { error: "Ungültiger Zeitraum." },
      { status: 400, headers: noStore },
    );
  return Response.json(await serverErrors(hours), { headers: noStore });
}
