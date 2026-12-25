import { auth } from "../../../../auth";
import { streamBoard } from "../../../../live/board-stream";
import { liveBoard } from "../../../../services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

export function GET(request: Request): Promise<Response> {
  return streamBoard(request, {
    isAdmitted: async (headers) => (await auth().admit(headers)).kind === "admitted",
    board: liveBoard(),
  });
}
