import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import {
  buildPayload,
  endOfLocalDay,
  isGoneStatus,
  isReminderDue,
  localDateString,
  normalizeLanguage,
  type ReminderSetting,
} from "./logic.ts";

// Hourly study reminder, called by pg_cron through pg_net.
// Deploy with --no-verify-jwt: the caller authenticates with CRON_SECRET.
//
//   POST /send-reminders   Authorization: Bearer CRON_SECRET
//
// Secrets (supabase secrets set): CRON_SECRET, VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https: contact URL).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.

type Subscription = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

const jsonResponse = (body: object, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const sha256 = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );

const tokensMatch = async (given: string, expected: string): Promise<boolean> => {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const env = {
    cronSecret: Deno.env.get("CRON_SECRET"),
    url: Deno.env.get("SUPABASE_URL"),
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    vapidPublic: Deno.env.get("VAPID_PUBLIC_KEY"),
    vapidPrivate: Deno.env.get("VAPID_PRIVATE_KEY"),
    vapidSubject: Deno.env.get("VAPID_SUBJECT"),
  };
  if (Object.values(env).some((v) => !v)) {
    console.error("send-reminders: missing secrets");
    return jsonResponse({ error: "Server misconfigured" }, 500);
  }

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || !(await tokensMatch(token, env.cronSecret!))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  webpush.setVapidDetails(env.vapidSubject!, env.vapidPublic!, env.vapidPrivate!);
  const admin = createClient(env.url!, env.serviceKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const now = new Date();
  const { data: settings, error } = await admin
    .from("reminder_settings")
    .select("user_id, enabled, remind_time, timezone, language, last_sent_on")
    .eq("enabled", true);

  if (error) {
    console.error("send-reminders: load settings", error.message);
    return jsonResponse({ error: "Failed to load settings" }, 500);
  }

  const summary = { candidates: 0, nothingDue: 0, notified: 0, sent: 0, removed: 0, failed: 0 };

  for (const setting of (settings ?? []) as ReminderSetting[]) {
    if (!isReminderDue(setting, now)) continue;
    summary.candidates++;

    const until = endOfLocalDay(now, setting.timezone);
    const { data: dueCount, error: countError } = await admin.rpc("count_due_cards", {
      p_user_id: setting.user_id,
      p_until: until.toISOString(),
    });
    if (countError) {
      console.error("send-reminders: count", setting.user_id, countError.message);
      summary.failed++;
      continue;
    }

    const payload = buildPayload(Number(dueCount), normalizeLanguage(setting.language));
    if (!payload) {
      summary.nothingDue++;
      continue;
    }

    const { data: subs } = await admin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("user_id", setting.user_id);

    let delivered = 0;
    for (const sub of (subs ?? []) as Subscription[]) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 6, urgency: "normal" },
        );
        delivered++;
        summary.sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (isGoneStatus(status)) {
          await admin.from("push_subscriptions").delete().eq("id", sub.id);
          summary.removed++;
        } else {
          console.error("send-reminders: push failed", status, (err as Error).message);
          summary.failed++;
        }
      }
    }

    if (delivered > 0) {
      summary.notified++;
      await admin
        .from("reminder_settings")
        .update({ last_sent_on: localDateString(now, setting.timezone) })
        .eq("user_id", setting.user_id);
    }
  }

  return jsonResponse(summary, 200);
});
