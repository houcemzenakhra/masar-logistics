import { auth, notFound, route } from "@/lib/api";
import { canUse } from "@/lib/staff";
import { getDb } from "@/server/db";
import { documentFile } from "@/server/services/kyc";

/** A verification document, for the merchant who sent it and operations staff who handle merchants. */
export const GET = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const s = await auth(req, "merchant", "admin");
  if (s.role === "admin" && !canUse(s.staffRole, "merchants")) throw notFound("Not found");
  const d = await documentFile(await getDb(), (await ctx.params).id, s);
  if (!d) throw notFound("Not found");
  const m = d.data.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw notFound("Not found");
  return new Response(Buffer.from(m[2], "base64"), {
    headers: {
      "content-type": m[1],
      "content-disposition": `inline; filename="${encodeURIComponent(d.fileName)}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    },
  });
});
