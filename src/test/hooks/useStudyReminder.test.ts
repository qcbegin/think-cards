import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ReminderError,
  getPushSupport,
  urlBase64ToUint8Array,
  useStudyReminder,
} from "@/hooks/useStudyReminder";
import { makeWrapper } from "@/test/helpers";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  maybeSingle: vi.fn(),
  upserts: new Array<{ table: string; row: Record<string, unknown>; options: unknown }>(),
  upsertError: null as Error | null,
  requestPermission: vi.fn(),
  subscribe: vi.fn(),
  getSubscription: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({ supabase: { from: mocks.from } }));

vi.mock("@/store", () => {
  const state = { user: { id: "test-user" } };
  const useAuthStore = (selector: (value: typeof state) => unknown) => selector(state);
  useAuthStore.getState = () => state;
  return { useAuthStore };
});

const VAPID_KEY = "BAAAAQ"; // decodes to bytes [4, 0, 0, 1]

const subscription = {
  endpoint: "https://web.push.apple.com/abc",
  toJSON: () => ({
    endpoint: "https://web.push.apple.com/abc",
    keys: { p256dh: "p256-key", auth: "auth-key" },
  }),
};

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const originalUA = navigator.userAgent;

const setUserAgent = (ua: string) =>
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: ua });

const setStandalone = (value: boolean | undefined) =>
  Object.defineProperty(navigator, "standalone", { configurable: true, value });

const installPush = (permission: NotificationPermission = "default") => {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: mocks.getSubscription,
          subscribe: mocks.subscribe,
        },
      }),
    },
  });
  const NotificationMock = Object.assign(function Notification() {}, {
    permission,
    requestPermission: mocks.requestPermission,
  });
  vi.stubGlobal("Notification", NotificationMock);
  vi.stubGlobal("PushManager", function PushManager() {});
};

const removePush = () => {
  // jsdom has none of these; delete what installPush added.
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  vi.unstubAllGlobals();
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upserts.length = 0;
  mocks.upsertError = null;
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY", VAPID_KEY);
  setUserAgent(originalUA);
  setStandalone(undefined);

  mocks.maybeSingle.mockResolvedValue({
    data: { enabled: false, remind_time: "21:00", timezone: "Asia/Shanghai", language: "zh" },
    error: null,
  });
  mocks.requestPermission.mockResolvedValue("granted");
  mocks.getSubscription.mockResolvedValue(null);
  mocks.subscribe.mockResolvedValue(subscription);

  mocks.from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: mocks.maybeSingle,
      upsert: (row: Record<string, unknown>, options: unknown) => {
        mocks.upserts.push({ table, row, options });
        return Promise.resolve({ error: mocks.upsertError });
      },
    };
    return query;
  });

  installPush();
});

afterEach(() => {
  removePush();
  vi.unstubAllEnvs();
});

const render = async () => {
  const hook = renderHook(() => useStudyReminder(), { wrapper: makeWrapper() });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook;
};

describe("urlBase64ToUint8Array", () => {
  it("decodes URL-safe base64 without padding", () => {
    expect(Array.from(urlBase64ToUint8Array(VAPID_KEY))).toEqual([4, 0, 0, 1]);
    expect(Array.from(urlBase64ToUint8Array("-_8"))).toEqual([251, 255]);
  });
});

describe("getPushSupport", () => {
  it("reports support when service worker, PushManager and Notification exist", () => {
    expect(getPushSupport()).toMatchObject({
      supported: true,
      isIos: false,
      needsInstall: false,
      permission: "default",
    });
  });

  it("asks iOS Safari users to add the app to the Home Screen first", () => {
    removePush();
    setUserAgent(IPHONE_UA);
    expect(getPushSupport()).toMatchObject({
      supported: false,
      isIos: true,
      isStandalone: false,
      needsInstall: true,
      permission: "unsupported",
    });
  });

  it("does not ask when already running from the Home Screen", () => {
    setUserAgent(IPHONE_UA);
    setStandalone(true);
    expect(getPushSupport()).toMatchObject({
      supported: true,
      isIos: true,
      isStandalone: true,
      needsInstall: false,
    });
  });
});

describe("useStudyReminder", () => {
  it("loads the saved settings", async () => {
    const { result } = await render();
    expect(result.current.settings).toEqual({
      enabled: false,
      remind_time: "21:00",
      timezone: "Asia/Shanghai",
      language: "zh",
    });
  });

  it("enable asks permission, subscribes with the VAPID key and saves both rows", async () => {
    const { result } = await render();

    await act(() => result.current.enable("08:00", "en-US"));

    expect(mocks.requestPermission).toHaveBeenCalledTimes(1);
    expect(mocks.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_KEY),
    });

    const [sub, settings] = mocks.upserts;
    expect(sub.table).toBe("push_subscriptions");
    expect(sub.row).toMatchObject({
      user_id: "test-user",
      endpoint: "https://web.push.apple.com/abc",
      p256dh: "p256-key",
      auth: "auth-key",
    });
    expect(sub.options).toEqual({ onConflict: "user_id,endpoint" });

    expect(settings.table).toBe("reminder_settings");
    expect(settings.row).toMatchObject({
      user_id: "test-user",
      enabled: true,
      remind_time: "08:00",
      language: "en",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(settings.row).not.toHaveProperty("subscribe");
    expect(settings.options).toEqual({ onConflict: "user_id" });
  });

  it("requests permission before any other await (iOS user-gesture rule)", async () => {
    const { result } = await render();
    let settled = false;
    const pending = result.current.enable("08:00").then(() => (settled = true));
    // Synchronously after the call, the prompt has already been requested.
    expect(mocks.requestPermission).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    await act(() => pending);
  });

  it("reuses an existing push subscription", async () => {
    mocks.getSubscription.mockResolvedValue(subscription);
    const { result } = await render();

    await act(() => result.current.enable("20:00"));

    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(mocks.upserts.map((u) => u.table)).toEqual([
      "push_subscriptions",
      "reminder_settings",
    ]);
  });

  it("saves nothing when permission is denied", async () => {
    mocks.requestPermission.mockResolvedValue("denied");
    const { result } = await render();

    await expect(result.current.enable("20:00")).rejects.toMatchObject({ code: "denied" });
    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(mocks.upserts).toHaveLength(0);
  });

  it("refuses on iOS outside the Home Screen app without prompting", async () => {
    removePush();
    setUserAgent(IPHONE_UA);
    const { result } = await render();

    const error = await result.current.enable("20:00").catch((e) => e);
    expect(error).toBeInstanceOf(ReminderError);
    expect(error.code).toBe("needs-install");
    expect(mocks.upserts).toHaveLength(0);
  });

  it("refuses on browsers without Web Push", async () => {
    removePush();
    const { result } = await render();

    await expect(result.current.enable("20:00")).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  it("fails clearly when the VAPID public key is not configured", async () => {
    vi.stubEnv("VITE_VAPID_PUBLIC_KEY", "");
    const { result } = await render();

    await expect(result.current.enable("20:00")).rejects.toMatchObject({
      code: "missing-key",
    });
    expect(mocks.upserts).toHaveLength(0);
  });

  it("disable only turns the setting off", async () => {
    const { result } = await render();

    await act(() => result.current.disable());

    expect(mocks.requestPermission).not.toHaveBeenCalled();
    expect(mocks.upserts).toHaveLength(1);
    expect(mocks.upserts[0].table).toBe("reminder_settings");
    expect(mocks.upserts[0].row).toMatchObject({ user_id: "test-user", enabled: false });
    expect(mocks.upserts[0].row).not.toHaveProperty("remind_time");
  });

  it("setTime saves the new time and current timezone without subscribing", async () => {
    const { result } = await render();

    await act(() => result.current.setTime("07:00", "zh"));

    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(mocks.upserts).toHaveLength(1);
    expect(mocks.upserts[0].row).toMatchObject({
      remind_time: "07:00",
      language: "zh",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(mocks.upserts[0].row).not.toHaveProperty("enabled");
  });

  it("surfaces database errors", async () => {
    mocks.upsertError = new Error("rls");
    const { result } = await render();

    await expect(result.current.disable()).rejects.toThrow("rls");
  });
});
