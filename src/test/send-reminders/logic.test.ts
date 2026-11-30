import { describe, expect, it } from "vitest";
import {
  buildPayload,
  endOfLocalDay,
  isGoneStatus,
  isReminderDue,
  isValidTimeZone,
  localDateString,
  normalizeLanguage,
  parseRemindTime,
  type ReminderSetting,
} from "../../../supabase/functions/send-reminders/logic";

const setting = (overrides: Partial<ReminderSetting> = {}): ReminderSetting => ({
  user_id: "u1",
  enabled: true,
  remind_time: "20:00",
  timezone: "Asia/Shanghai",
  language: "zh",
  last_sent_on: null,
  ...overrides,
});

describe("parseRemindTime", () => {
  it("parses HH:MM", () => {
    expect(parseRemindTime("08:30")).toEqual({ hour: 8, minute: 30 });
    expect(parseRemindTime("23:59")).toEqual({ hour: 23, minute: 59 });
  });

  it("rejects malformed values", () => {
    for (const bad of ["8:30", "24:00", "12:60", "", "12-00", "12:00:00"]) {
      expect(parseRemindTime(bad)).toBeNull();
    }
  });
});

describe("isValidTimeZone", () => {
  it("accepts IANA zones and rejects junk", () => {
    expect(isValidTimeZone("Asia/Shanghai")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("localDateString", () => {
  it("uses the user's local date, not UTC", () => {
    // 2026-11-28 17:30 UTC = 2026-11-29 01:30 in Shanghai.
    const now = new Date("2026-11-28T17:30:00Z");
    expect(localDateString(now, "UTC")).toBe("2026-11-28");
    expect(localDateString(now, "Asia/Shanghai")).toBe("2026-11-29");
  });
});

describe("endOfLocalDay", () => {
  it("returns local 23:59:59.999 in UTC+8", () => {
    const now = new Date("2026-11-28T04:00:00Z"); // 12:00 Shanghai
    expect(endOfLocalDay(now, "Asia/Shanghai").toISOString()).toBe(
      "2026-11-28T15:59:59.999Z",
    );
  });

  it("rolls to the next local day when UTC is still on the previous one", () => {
    const now = new Date("2026-11-28T17:30:00Z"); // 01:30 Nov 29 Shanghai
    expect(endOfLocalDay(now, "Asia/Shanghai").toISOString()).toBe(
      "2026-11-29T15:59:59.999Z",
    );
  });

  it("handles negative offsets", () => {
    const now = new Date("2026-11-28T15:00:00Z"); // 10:00 EST (UTC-5)
    expect(endOfLocalDay(now, "America/New_York").toISOString()).toBe(
      "2026-11-29T04:59:59.999Z",
    );
  });

  it("handles a DST start day (23-hour day)", () => {
    // 2026-03-08 is DST start in New York: midnight Mar 9 is EDT (UTC-4).
    const now = new Date("2026-03-08T06:00:00Z"); // 01:00 EST
    expect(endOfLocalDay(now, "America/New_York").toISOString()).toBe(
      "2026-03-09T03:59:59.999Z",
    );
  });

  it("handles a DST end day (25-hour day)", () => {
    // 2026-11-01 is DST end in New York: midnight Nov 2 is EST (UTC-5).
    const now = new Date("2026-11-01T05:00:00Z"); // 01:00 EDT
    expect(endOfLocalDay(now, "America/New_York").toISOString()).toBe(
      "2026-11-02T04:59:59.999Z",
    );
  });

  it("handles half-hour offsets", () => {
    const now = new Date("2026-11-28T06:00:00Z"); // 11:30 IST (UTC+5:30)
    expect(endOfLocalDay(now, "Asia/Kolkata").toISOString()).toBe(
      "2026-11-28T18:29:59.999Z",
    );
  });
});

describe("isReminderDue", () => {
  // 12:00 UTC = 20:00 Shanghai.
  const now = new Date("2026-11-28T12:00:00Z");

  it("matches when the local hour equals the reminder hour", () => {
    expect(isReminderDue(setting(), now)).toBe(true);
  });

  it("matches anywhere in the hour (cron may fire a few minutes late)", () => {
    expect(isReminderDue(setting(), new Date("2026-11-28T12:07:00Z"))).toBe(true);
    expect(isReminderDue(setting({ remind_time: "20:45" }), now)).toBe(true);
  });

  it("does not match other hours", () => {
    expect(isReminderDue(setting({ remind_time: "19:00" }), now)).toBe(false);
    expect(isReminderDue(setting({ remind_time: "21:00" }), now)).toBe(false);
  });

  it("uses each user's own timezone", () => {
    expect(isReminderDue(setting({ timezone: "UTC", remind_time: "12:00" }), now)).toBe(true);
    expect(isReminderDue(setting({ timezone: "UTC" }), now)).toBe(false);
    // 12:00 UTC = 07:00 in New York (EST).
    expect(
      isReminderDue(setting({ timezone: "America/New_York", remind_time: "07:00" }), now),
    ).toBe(true);
  });

  it("matches midnight as hour 0", () => {
    const midnight = new Date("2026-11-28T16:00:00Z"); // 00:00 Nov 29 Shanghai
    expect(isReminderDue(setting({ remind_time: "00:00" }), midnight)).toBe(true);
  });

  it("skips disabled users", () => {
    expect(isReminderDue(setting({ enabled: false }), now)).toBe(false);
  });

  it("skips users already reminded today (local date)", () => {
    expect(isReminderDue(setting({ last_sent_on: "2026-11-28" }), now)).toBe(false);
    expect(isReminderDue(setting({ last_sent_on: "2026-11-27" }), now)).toBe(true);
  });

  it("skips rows with an invalid time or timezone", () => {
    expect(isReminderDue(setting({ remind_time: "8pm" }), now)).toBe(false);
    expect(isReminderDue(setting({ timezone: "Mars/Olympus" }), now)).toBe(false);
  });
});

describe("buildPayload", () => {
  it("returns null when nothing is due", () => {
    expect(buildPayload(0, "zh")).toBeNull();
    expect(buildPayload(-1, "en")).toBeNull();
    expect(buildPayload(Number.NaN, "zh")).toBeNull();
  });

  it("builds a Chinese reminder that opens the dashboard", () => {
    expect(buildPayload(12, "zh")).toEqual({
      title: "该复习啦",
      body: "今天有 12 张卡片待复习。",
      url: "/dashboard",
      tag: "study-reminder",
    });
  });

  it("pluralises English", () => {
    expect(buildPayload(1, "en")?.body).toBe("You have 1 card to review today.");
    expect(buildPayload(3, "en")?.body).toBe("You have 3 cards to review today.");
  });
});

describe("helpers", () => {
  it("normalizeLanguage defaults to zh", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("zh")).toBe("zh");
    expect(normalizeLanguage("fr")).toBe("zh");
    expect(normalizeLanguage(null)).toBe("zh");
  });

  it("isGoneStatus is true only for 404 and 410", () => {
    expect(isGoneStatus(404)).toBe(true);
    expect(isGoneStatus(410)).toBe(true);
    expect(isGoneStatus(400)).toBe(false);
    expect(isGoneStatus(429)).toBe(false);
    expect(isGoneStatus(undefined)).toBe(false);
  });
});
