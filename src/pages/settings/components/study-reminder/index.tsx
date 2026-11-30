import { toast } from "sonner";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  Text,
} from "@stellar-ui-kit/web";

import {
  DEFAULT_REMIND_TIME,
  ReminderError,
  getPushSupport,
  useOnline,
  useStudyReminder,
} from "@/hooks";

// The reminder job runs once an hour, so offer whole hours only.
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

const ERROR_KEYS: Record<string, string> = {
  "needs-install": "reminderInstallHint",
  unsupported: "reminderUnsupported",
  denied: "reminderDenied",
  "missing-key": "reminderMissingKey",
};

export const StudyReminder = () => {
  const { t, i18n } = useTranslation();
  const isOnline = useOnline();
  const { settings, isLoading, isSaving, enable, disable, setTime } =
    useStudyReminder();

  const support = useMemo(() => getPushSupport(), []);
  const [permission, setPermission] = useState(support.permission);
  const [time, setLocalTime] = useState(settings?.remind_time ?? DEFAULT_REMIND_TIME);
  const enabled = settings?.enabled ?? false;

  useEffect(() => {
    if (settings?.remind_time) setLocalTime(settings.remind_time);
  }, [settings?.remind_time]);

  const hours = HOURS.includes(time) ? HOURS : [...HOURS, time].sort();

  const showError = (err: unknown) => {
    const key = err instanceof ReminderError ? ERROR_KEYS[err.code] : undefined;
    toast.error(t(key ?? "reminderError"));
  };

  // Must stay synchronous up to enable(): iOS only shows the permission
  // prompt while the tap is being handled.
  const handleToggle = (checked: boolean) => {
    const action = checked ? enable(time, i18n.language) : disable();
    action
      .then(() => toast.success(t(checked ? "reminderEnabled" : "reminderDisabled")))
      .catch(showError)
      .finally(() => {
        if ("Notification" in window) setPermission(Notification.permission);
      });
  };

  const handleTimeChange = (value: string) => {
    setLocalTime(value);
    if (!enabled) return;
    setTime(value, i18n.language)
      .then(() => toast.success(t("reminderTimeSaved")))
      .catch(showError);
  };

  if (isLoading) return <Skeleton className="h-12 w-full rounded-md" />;

  const blocked = support.needsInstall || !support.supported;
  const hint = support.needsInstall
    ? t("reminderInstallHint")
    : !support.supported
      ? t("reminderUnsupported")
      : permission === "denied"
        ? t("reminderDenied")
        : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Text as="p" className="text-sm font-semibold">
            {t("reminderTitle")}
          </Text>
          <Text as="p" className="text-xs text-muted">
            {t("reminderDesc")}
          </Text>
        </div>

        <Switch
          aria-label={t("reminderTitle")}
          checked={enabled}
          disabled={isSaving || !isOnline || (!enabled && blocked)}
          onCheckedChange={handleToggle}
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <Text as="p" className="text-xs text-muted">
          {t("reminderTimeLabel")}
        </Text>

        <Select
          value={time}
          onValueChange={handleTimeChange}
          disabled={isSaving || !isOnline}
        >
          <SelectTrigger className="w-28" aria-label={t("reminderTimeLabel")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {hours.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {enabled && settings?.timezone && (
        <Text as="p" className="text-xs text-muted">
          {t("reminderTimeZone", { tz: settings.timezone })}
        </Text>
      )}

      {hint && (
        <Text as="p" className="text-xs text-muted">
          {hint}
        </Text>
      )}

      {!isOnline && (
        <Text as="p" className="text-xs text-muted">
          {t("settingsRequiresOnline")}
        </Text>
      )}
    </div>
  );
};
