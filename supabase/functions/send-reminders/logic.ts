// Pure scheduling logic for the send-reminders Edge Function.
// No Deno or network APIs here so it can be unit tested with vitest.

export type ReminderLanguage = "zh" | "en";

export type ReminderSetting = {
  user_id: string;
  enabled: boolean;
  remind_time: string;
  timezone: string;
  language: string;
  last_sent_on: string | null;
};

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const parseRemindTime = (
  value: string,
): { hour: number; minute: number } | null => {
  const match = TIME_RE.exec(value);
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
};

export const isValidTimeZone = (timeZone: string): boolean => {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
};

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string) => {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
};

/** Wall-clock fields of `date` in `timeZone`. */
export const zonedParts = (date: Date, timeZone: string): ZonedParts => {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour % 24,
    minute: parts.minute,
    second: parts.second,
  };
};

/** "YYYY-MM-DD" of `date` in `timeZone`. */
export const localDateString = (date: Date, timeZone: string): string => {
  const { year, month, day } = zonedParts(date, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
};

// Milliseconds `timeZone` is ahead of UTC at instant `ms`.
const offsetAt = (ms: number, timeZone: string): number => {
  const p = zonedParts(new Date(ms), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
};

/**
 * Last millisecond of the local day that contains `now` (local 23:59:59.999),
 * the same cutoff the dashboard uses for "due today".
 */
export const endOfLocalDay = (now: Date, timeZone: string): Date => {
  const { year, month, day } = zonedParts(now, timeZone);
  // Local midnight of the next day, as if it were UTC.
  const wall = Date.UTC(year, month - 1, day + 1, 0, 0, 0);
  let instant = wall - offsetAt(wall, timeZone);
  // Correct once when the offset differs on the other side of a DST change.
  const corrected = wall - offsetAt(instant, timeZone);
  if (corrected !== instant) instant = corrected;
  return new Date(instant - 1);
};

/**
 * True when this hourly run should remind the user: reminders are on, the
 * user's local hour equals their reminder hour, and nothing was sent today.
 */
export const isReminderDue = (setting: ReminderSetting, now: Date): boolean => {
  if (!setting.enabled) return false;
  const time = parseRemindTime(setting.remind_time);
  if (!time || !isValidTimeZone(setting.timezone)) return false;
  if (zonedParts(now, setting.timezone).hour !== time.hour) return false;
  return setting.last_sent_on !== localDateString(now, setting.timezone);
};

export const normalizeLanguage = (value: string | null | undefined): ReminderLanguage =>
  value === "en" ? "en" : "zh";

/** Notification text, or null when nothing is due (no reminder then). */
export const buildPayload = (
  dueCount: number,
  language: ReminderLanguage,
): PushPayload | null => {
  if (!Number.isFinite(dueCount) || dueCount <= 0) return null;
  const count = Math.floor(dueCount);
  const body =
    language === "en"
      ? `You have ${count} card${count === 1 ? "" : "s"} to review today.`
      : `今天有 ${count} 张卡片待复习。`;
  return {
    title: language === "en" ? "Time to study" : "该复习啦",
    body,
    url: "/dashboard",
    tag: "study-reminder",
  };
};

/** Push service says the subscription no longer exists: delete it. */
export const isGoneStatus = (status: number | undefined): boolean =>
  status === 404 || status === 410;
