import { createFileRoute, useSearch } from "@tanstack/react-router";
import { AuthGuard } from "@/components";
import { DecksPage } from "@/pages";

export const Route = createFileRoute("/_app/decks")({
  validateSearch: (search: Record<string, unknown>): { deckId?: string } =>
    typeof search.deckId === "string" ? { deckId: search.deckId } : {},

  component: () => {
    const { deckId } = useSearch({ from: "/_app/decks" });
    return (
      <AuthGuard>
        <DecksPage initialDeckId={deckId} />
      </AuthGuard>
    );
  },
});
