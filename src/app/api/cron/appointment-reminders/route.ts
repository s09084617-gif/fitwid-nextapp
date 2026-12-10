import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { appointmentReminderEmail } from "@/lib/email/templates";

/**
 * Runs daily via Vercel Cron.
 * Finds confirmed or pending PT sessions happening tomorrow
 * and sends reminder emails.
 */
export async function GET(request: Request) {
  // Mandatory cron authentication
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    return NextResponse.json(
      { error: "Cron authentication is not configured" },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  // Initialize Supabase admin client
  const admin = createAdminClient();

  if (!admin) {
    return NextResponse.json(
      { error: "SUPABASE_SERVICE_ROLE_KEY not configured" },
      { status: 500 }
    );
  }

  try {
    // Calculate tomorrow's date
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    const tomorrowIso = tomorrow.toISOString().slice(0, 10);

    // Retrieve scheduled PT sessions
    const { data: events, error: eventsError } = await admin
      .from("calendar_events")
      .select("id, user_id, title, event_date")
      .eq("event_type", "pt_session")
      .in("status", ["confirmed", "pending"])
      .eq("event_date", tomorrowIso);

    if (eventsError) {
      console.error(
        "Appointment events query failed:",
        eventsError.message
      );

      return NextResponse.json(
        { error: "Failed to retrieve appointment events" },
        { status: 500 }
      );
    }

    let sent = 0;
    let failed = 0;

    // Process appointment reminders
    for (const event of events ?? []) {
      try {
        const { data: userRes, error: userError } =
          await admin.auth.admin.getUserById(event.user_id);

        if (userError || !userRes.user?.email) {
          failed += 1;

          console.error(
            "Could not retrieve appointment user:",
            event.user_id,
            userError?.message
          );

          continue;
        }

        const email = userRes.user.email;

        const emailError = await sendEmail({
          to: email,
          subject: "Session reminder — tomorrow",
          html: appointmentReminderEmail(
            event.title ?? "PT Session",
            event.event_date
          ),
        });

        if (emailError) {
          failed += 1;
          console.error("Appointment reminder email failed:", emailError);
        } else {
          sent += 1;
        }
      } catch (error) {
        failed += 1;
        console.error(
          "Appointment reminder processing failed:",
          error
        );
      }
    }

    return NextResponse.json({
      success: failed === 0,
      sent,
      failed,
      checked: events?.length ?? 0,
      date: tomorrowIso,
    });
  } catch (error) {
    console.error("Appointment reminder cron failed:", error);

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}