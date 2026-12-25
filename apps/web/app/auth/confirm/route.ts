import type { NextRequest } from "next/server";
import { finishEmailLink } from "@/lib/auth-finish";

export const dynamic = "force-dynamic";

// GET /auth/confirm: the link in the confirmation and password reset emails.
export const GET = (req: NextRequest) => finishEmailLink(req);
