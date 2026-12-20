import { NextResponse } from "next/server";
import { googleConfigured } from "@/lib/google-oauth";

// Whether "Continue with Google" is set up on this server (the button hides itself when it is not).
export async function GET() {
  return NextResponse.json({ enabled: googleConfigured() && !!process.env.SESSION_SECRET }, { headers: { "Cache-Control": "no-store" } });
}
