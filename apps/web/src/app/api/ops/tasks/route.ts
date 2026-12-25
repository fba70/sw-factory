import { handleOps } from "../../../../pipeline/ops";
import { opsDeps } from "../../../../pipeline/ops-deps";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handler = (request: Request): Promise<Response> => handleOps(request, opsDeps(process.env));

export { handler as DELETE, handler as GET, handler as POST };
