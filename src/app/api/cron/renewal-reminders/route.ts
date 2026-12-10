import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { renewalReminderEmail } from "@/lib/email/templates";

/**
 * Runs daily via Vercel Cron.
 * Finds active subscriptions renewing in exactly 3 days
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
    // Calculate subscription renewal date
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + 3);

    const targetDateIso = targetDate.toISOString().slice(0, 10);

    // Fetch active subscriptions and subscription plans
    const [{ data: subs, error: subsError }, { data: plans, error: plansError }] =
      await Promise.all([
        admin
          .from("user_subscriptions")
          .select("id, user_id, plan_id, ends_at")
          .eq("status", "active")
          .eq("ends_at", targetDateIso),

        admin
          .from("subscription_plans")
          .select("id, name"),
      ]);

    if (subsError) {
      console.error("Renewal subscriptions query failed:", subsError.message);

      return NextResponse.json(
        { error: "Failed to retrieve subscriptions" },
        { status: 500 }
      );
    }

    if (plansError) {
      console.error("Subscription plans query failed:", plansError.message);

      return NextResponse.json(
        { error: "Failed to retrieve subscription plans" },
        { status: 500 }
      );
    }

    const planNameById = new Map(
      (plans ?? []).map((plan) => [plan.id, plan.name])
    );

    let sent = 0;
    let failed = 0;

    // Send renewal reminders
    for (const sub of subs ?? []) {
      try {
        const { data: userRes, error: userError } =
          await admin.auth.admin.getUserById(sub.user_id);

        if (userError || !userRes.user?.email) {
          failed += 1;
          console.error(
            "Could not retrieve subscription user:",
            sub.user_id,
            userError?.message
          );
          continue;
        }

        const email = userRes.user.email;
        const planName =
          planNameById.get(sub.plan_id) ?? "your plan";

        const emailError = await sendEmail({
          to: email,
          subject: `Your ${planName} renews in 3 days`,
          html: renewalReminderEmail(planName, 3),
        });

        if (emailError) {
          failed += 1;
          console.error("Renewal reminder email failed:", emailError);
        } else {
          sent += 1;
        }
      } catch (error) {
        failed += 1;
        console.error("Renewal reminder processing failed:", error);
      }
    }

    return NextResponse.json({
      success: failed === 0,
      sent,
      failed,
      checked: subs?.length ?? 0,
      date: targetDateIso,
    });
  } catch (error) {
    console.error("Renewal reminder cron failed:", error);

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}