import { GETUsers, POSTUsers } from "@/backend/http/auth";
import { getDatabase } from "@/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = GETUsers;

class RejectedUserMutation extends Error {
  constructor(readonly response: Response) { super("El cambio de usuario no se confirmó."); }
}

export async function POST(request: Request) {
  try {
    return await getDatabase().transaction(async () => {
      const response = await POSTUsers(request);
      if (!response.ok) throw new RejectedUserMutation(response);
      return response;
    });
  } catch (error) {
    if (error instanceof RejectedUserMutation) return error.response;
    console.error("user-mutation-transaction", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ error: "No se pudo completar el cambio; no se aplicaron cambios." }, { status: 503 });
  }
}
