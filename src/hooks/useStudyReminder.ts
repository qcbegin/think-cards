import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "@/lib/supabase";
import { useAuthStore } from "@/store";

export type ReminderSettings = {
  enabled: boolean;
  remind_time: string;
  timezone: string;
  language: "zh" | "en";
};

export const DEFAULT_REMIND_TIME = "20:00";

/** Reasons `enable` can fail; the UI maps each to a message. */
export type ReminderErrorCode =
  | "unsupported"
  | "needs-install"
  | "denied"
  | "missing-key"
  | "not-authenticated";

export class ReminderError extends Error {
  readonly code: ReminderErrorCode;

  constructor(code: ReminderErrorCode) {
    super(code);
    this.code = code;
  }
}

export type PushSupport = {
  /** Service worker + PushManager + Notification all present. */
  supported: boolean;
  isIos: boolean;
  isStandalone: boolean;
  /** iOS only delivers Web Push to a Home Screen app (iOS 16.4+). */
  needsInstall: boolean;
  permission: NotificationPermission | "unsupported";
};

export const getPushSupport = (): PushSupport => {
  const nav = navigator as Navigator & { standalone?: boolean };
  const isIos =
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);

  const isStandalone =
    nav.standalone === true ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches);

  const supported =
    "serviceWorker" in nav && "PushManager" in window && "Notification" in window;

  return {
    supported,
    isIos,
    isStandalone,
    needsInstall: isIos && !isStandalone,
    permission: "Notification" in window ? Notification.permission : "unsupported",
  };
};

export const currentTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export const urlBase64ToUint8Array = (base64: string): Uint8Array<ArrayBuffer> => {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
};

const toLanguage = (value: string | undefined): "zh" | "en" =>
  value?.startsWith("en") ? "en" : "zh";

const fetchSettings = async (userId: string): Promise<ReminderSettings | null> => {
  const { data, error } = await supabase
    .from("reminder_settings")
    .select("enabled, remind_time, timezone, language")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  return (data as ReminderSettings | null) ?? null;
};

const saveSubscription = async (userId: string, subscription: PushSubscription) => {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error("Invalid push subscription");

  const { error } = await supabase.from("push_subscriptions").upsert(
    {
      user_id: userId,
      endpoint: json.endpoint,
      p256dh,
      auth,
      user_agent: navigator.userAgent.slice(0, 300),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,endpoint" },
  );
  if (error) throw error;
};

const subscribeThisDevice = async (vapidPublicKey: string) => {
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;

  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
};

export const useStudyReminder = () => {
  const qc = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  const queryKey = ["reminder-settings", userId];

  const settingsQuery = useQuery<ReminderSettings | null>({
    queryKey,
    queryFn: () => (userId ? fetchSettings(userId) : Promise.resolve(null)),
    enabled: !!userId,
  });

  const save = useMutation({
    mutationFn: async (
      updates: Partial<Omit<ReminderSettings, "timezone">> & { subscribe?: boolean },
    ) => {
      const uid = useAuthStore.getState().user?.id;
      if (!uid) throw new ReminderError("not-authenticated");

      const { subscribe, ...fields } = updates;
      if (subscribe) {
        const key = import.meta.env.VITE_VAPID_PUBLIC_KEY;
        if (!key) throw new ReminderError("missing-key");
        await saveSubscription(uid, await subscribeThisDevice(key));
      }

      const row = {
        user_id: uid,
        ...fields,
        // Re-read on every save so moving to another timezone follows along.
        timezone: currentTimeZone(),
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase
        .from("reminder_settings")
        .upsert(row, { onConflict: "user_id" });
      if (error) throw error;
      return uid;
    },
    onSuccess: (uid) => {
      qc.invalidateQueries({ queryKey: ["reminder-settings", uid] });
    },
  });

  /**
   * Turn reminders on for this user and subscribe this device. Call it
   * straight from the tap handler: iOS only shows the permission prompt
   * while handling a user gesture, so requestPermission runs first.
   */
  const enable = async (remindTime: string, language?: string) => {
    const support = getPushSupport();
    if (support.needsInstall) throw new ReminderError("needs-install");
    if (!support.supported) throw new ReminderError("unsupported");

    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new ReminderError("denied");

    await save.mutateAsync({
      enabled: true,
      remind_time: remindTime,
      language: toLanguage(language),
      subscribe: true,
    });
  };

  const disable = () => save.mutateAsync({ enabled: false });

  const setTime = (remindTime: string, language?: string) =>
    save.mutateAsync({ remind_time: remindTime, language: toLanguage(language) });

  return {
    settings: settingsQuery.data ?? null,
    isLoading: settingsQuery.isLoading,
    isSaving: save.isPending,
    enable,
    disable,
    setTime,
  };
};
