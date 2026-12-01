import { route } from "@/server/http";
import { getReportCsv } from "@/server/services/reports";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  const { filename, csv } = await getReportCsv({ db, actor }, id);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
    },
  });
});
