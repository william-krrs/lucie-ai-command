import { useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { CheckCircle2 } from "lucide-react";
import {
  bookingConfirmRedirect,
  bookingTypeFromSearch,
  buildBookingConfirmMessage,
} from "@/lib/booking-confirm";
import type { BookingType } from "@/lib/booking-types";

/**
 * Page de retour de l'agenda après une réservation. Elle ne fait que
 * prévenir la page parente (iframe de même origine) ou renvoyer vers la
 * bonne étape (nouvel onglet) : aucun rendez-vous n'est inscrit d'ici.
 */
export const Route = createFileRoute("/rdv-confirme")({
  validateSearch: (search: Record<string, unknown>): { type?: BookingType } => ({
    type: bookingTypeFromSearch(search["type"]),
  }),
  head: () => ({
    meta: [
      { title: "Rendez-vous confirmé — Lucie" },
      { name: "description", content: "Ton rendez-vous avec l'équipe Lucie est confirmé." },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: RdvConfirme,
});

/** true si la page est affichée dans une iframe dont le parent est de même origine. */
function sameOriginParent(): boolean {
  if (window.parent === window) return false;
  try {
    return window.parent.location.origin === window.location.origin;
  } catch {
    return false;
  }
}

function RdvConfirme() {
  const { type } = Route.useSearch();
  const bookingType = bookingTypeFromSearch(type);

  useEffect(() => {
    if (sameOriginParent()) {
      window.parent.postMessage(buildBookingConfirmMessage(bookingType), window.location.origin);
      return;
    }
    window.location.replace(bookingConfirmRedirect(bookingType));
  }, [bookingType]);

  return (
    <main className="grid min-h-[60vh] place-items-center bg-background p-6 text-center">
      <p
        role="status"
        className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight text-foreground"
      >
        <CheckCircle2 className="h-5 w-5 text-primary" aria-hidden="true" />
        Rendez-vous confirmé
      </p>
    </main>
  );
}
