import DOMPurify from "dompurify";
import { useTranslation } from "react-i18next";
import { Pencil, Trash2 } from "lucide-react";
import type { CardWithState } from "@/hooks/useCardsWithState";
import { truncate } from "@/utils/format";

import {
  Checkbox,
  Text,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@stellar-ui-kit/web";

const stripHtml = (html: string): string =>
  DOMPurify.sanitize(html, { ALLOWED_TAGS: [] });

type CardRowProps = {
  card: CardWithState;
  selected: boolean;
  onToggle: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
};

export const CardRow = ({
  card,
  selected,
  onToggle,
  onEdit,
  onDelete,
}: CardRowProps) => {
  const { t } = useTranslation();
  const front = stripHtml(card.front);
  const back = stripHtml(card.back.replace(/<br\s*\/?>/gi, " · "))
    .replace(/\s+/g, " ")
    .trim();

  const formatDue = (due: string | null): string => {
    if (!due) return "—";
    const d = new Date(due);
    const today = new Date();

    today.setHours(0, 0, 0, 0);
    d.setHours(0, 0, 0, 0);

    const diff = Math.round((d.getTime() - today.getTime()) / 86400000);

    if (diff < 0) return t("cardRowOverdue");
    if (diff === 0) return t("cardRowToday");
    if (diff === 1) return t("cardRowTomorrow");
    return t("cardRowInDays", { count: diff });
  };

  return (
    <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-surface px-3 py-3 shadow-sm transition-colors md:px-4">
      <Checkbox
        checked={selected}
        onCheckedChange={() => onToggle(card.id)}
        className="mt-0.5 shrink-0"
      />

      <div className="min-w-0 flex-1">
        <Text as="p" className="line-clamp-2 text-sm">
          {truncate(front, 180) || "—"}
        </Text>

        {back && (
          <Text as="p" className="mt-0.5 line-clamp-1 text-xs text-muted">
            {back}
          </Text>
        )}

        <Text as="p" className="mt-1.5 text-xs text-muted">
          {card.status === "new"
            ? t("cardRowStatusNew")
            : `${t("cardRowLabelNextReview")}: ${formatDue(card.due)}`}
        </Text>
      </div>

      <TooltipProvider>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Edit card"
                onClick={() => onEdit(card.id)}
                className="flex size-7 items-center justify-center rounded text-muted hover:text-foreground"
              >
                <Pencil className="size-3.5" />
              </button>
            </TooltipTrigger>

            <TooltipContent className="bg-foreground">
              <Text as="span" className="text-xs font-medium text-background">
                {t("cardModalEditTitle")}
              </Text>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Delete card"
                onClick={() => onDelete(card.id)}
                className="flex size-7 items-center justify-center rounded text-muted hover:text-foreground"
              >
                <Trash2 className="size-3.5" />
              </button>
            </TooltipTrigger>

            <TooltipContent className="bg-foreground">
              <Text as="span" className="text-xs font-medium text-background">
                {t("deleteCardTitle")}
              </Text>
            </TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
    </div>
  );
};
