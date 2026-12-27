import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  CalendarCheck2,
  CheckCircle2,
  Copy,
  Link2,
  Loader2,
  RotateCcw,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BOOKING_URL, REQUIRE_ACCOUNT } from "@/lib/config";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_BOOKING_TYPE, type BookingType } from "@/lib/booking-types";
import { useIsAdmin } from "@/lib/use-is-admin";

import { useBooking, formatBookingDate, getClientRef, type Booking } from "@/lib/booking-store";
import { upsertBooking, cancelBooking } from "@/lib/bookings.functions";
import { issueBookingToken } from "@/lib/booking-token.functions";
import { createSharedDiagnostic } from "@/lib/share.functions";
import { useLucie, useMetrics, useRecommendation } from "@/lib/lucie-store";
import { useJourneyAccess } from "@/lib/journey-access";
import { addShareHistoryEntry } from "@/lib/share-history";
import {
  accountContact,
  buildBookingUrl,
  hasBookingConfirmFlag,
  readBookingConfirmMessage,
  type BookingPrefill,
} from "@/lib/booking-confirm";
import { toast } from "sonner";


function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

export type BookingEmbedProps = {
  url?: string;
  /** Type métier du rendez-vous géré par ce module (défaut : RDV Démo). */
  bookingType?: BookingType;
  eyebrow?: string;
  title?: string;
  description?: string;
  bookedTitle?: string;
  bookedDescription?: string;
  /** État R2 serveur faisant autorité sur le cache local. */
  authoritativeBooking?: {
    statusNorm: Booking["statusNorm"] | null;
    meetingAt: string | null;
    loading: boolean;
  };
};

export function BookingEmbed({
  url,
  bookingType = DEFAULT_BOOKING_TYPE,
  eyebrow,
  title,
  description,
  bookedTitle,
  bookedDescription,
  authoritativeBooking,
}: BookingEmbedProps = {}) {
  const { getBookingFor, setBookingFor, clearBookingFor } = useBooking();
  const cachedBooking = getBookingFor(bookingType);
  const booking = (() => {
    if (!authoritativeBooking) return cachedBooking;
    if (authoritativeBooking.loading || authoritativeBooking.statusNorm !== "confirmed" || !authoritativeBooking.meetingAt) {
      return null;
    }
    const date = new Date(authoritativeBooking.meetingAt);
    if (Number.isNaN(date.getTime())) return null;
    return {
      ...(cachedBooking ?? {}),
      date: new Intl.DateTimeFormat("fr-CA", {
        timeZone: "Europe/Paris",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(date),
      time: new Intl.DateTimeFormat("fr-FR", {
        timeZone: "Europe/Paris",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date),
      status: "pending" as const,
      statusNorm: "confirmed" as const,
      bookingType,
      createdAt: cachedBooking?.createdAt ?? authoritativeBooking.meetingAt,
      updatedAt: cachedBooking?.updatedAt ?? authoritativeBooking.meetingAt,
    } satisfies Booking;
  })();
  const setBooking = (b: Parameters<typeof setBookingFor>[1]) => setBookingFor(bookingType, b);
  const clearBooking = () => clearBookingFor(bookingType);
  const isAdmin = useIsAdmin();

  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [manualDate, setManualDate] = useState(todayISO());
  const [manualTime, setManualTime] = useState("10:00");
  const [manualEmail, setManualEmail] = useState("");
  const [askEmail, setAskEmail] = useState(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const confirmPanelRef = useRef<HTMLDivElement>(null);
  const [widgetKey, setWidgetKey] = useState(0);
  const upsertBookingFn = useServerFn(upsertBooking);
  const cancelBookingFn = useServerFn(cancelBooking);
  const issueBookingTokenFn = useServerFn(issueBookingToken);
  const createShareFn = useServerFn(createSharedDiagnostic);
  const { state } = useLucie();
  const metrics = useMetrics();
  const recommendation = useRecommendation();
  const { refresh: refreshJourney } = useJourneyAccess();
  const refreshJourneyRef = useRef(refreshJourney);
  refreshJourneyRef.current = refreshJourney;

  /**
   * URL de l'agenda HighLevel (LeadConnector), affichée dans une iframe et
   * reprise par le lien « ouvrir dans un nouvel onglet ». On y ajoute les
   * paramètres de suivi `utm_*`, dont `utm_booking_token` : un token signé
   * côté serveur qui permet au webhook de rattacher le RDV au bon utilisateur
   * sans exposer d'identifiant métier. Les coordonnées du compte connecté
   * pré-remplissent le formulaire quand elles existent.
   */
  const baseBookingUrl = url ?? BOOKING_URL;
  const [bookingUrl, setBookingUrl] = useState(baseBookingUrl);
  // L'agenda n'est monté qu'une fois la tentative d'émission du token signée
  // terminée (succès, échec journalisé, ou délai de garde de 6 s).
  const [urlReady, setUrlReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Une fois le token émis, l'URL ne change plus : recharger l'iframe
    // ferait perdre la réservation en cours.
    let tokenIssued = false;
    async function buildUrl() {
      let hadSession = false;
      let prefill: BookingPrefill = {};
      try {
        const clientRef = getClientRef();
        // Référence héritée non-UUID : on ne sollicite pas le serveur (ZodError).
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientRef)) {
          throw new Error("invalid-client-ref");
        }
        // Le token est émis par une fonction serveur authentifiée : sans session
        // (bootstrap anonyme encore en cours), on part directement sur le repli
        // plutôt que de déclencher une 401.
        const { data: sessionData } = await supabase.auth.getSession();
        if (cancelled) return;
        const sessionUser = sessionData.session?.user;
        if (!sessionUser) throw new Error("no-session");
        const contact = accountContact(sessionUser);
        prefill = contact.prefill;
        setAccountEmail(contact.email ?? null);
        // Une session anonyme héritée ne doit jamais porter un RDV client.
        if (REQUIRE_ACCOUNT && !contact.email) {
          throw new Error("no-account");
        }
        hadSession = true;
        const { token } = await issueBookingTokenFn({
          data: { clientRef, bookingType },
        });
        if (cancelled) return;

        // Corrélation secondaire conservée : le token signé reste prioritaire
        // côté webhook, client_ref n'est qu'un repli.
        tokenIssued = true;
        setBookingUrl(buildBookingUrl(baseBookingUrl, { bookingType, token, clientRef, prefill }));
        setUrlReady(true);
      } catch (error) {
        if (cancelled) return;
        const reason = error instanceof Error ? error.message : "unknown";
        if (reason === "no-session") {
          // Session visiteur pas encore créée : on attend onAuthStateChange
          // (retente automatiquement) ; le délai de garde montera l'agenda.
          console.warn("[booking-token] waiting for visitor session before issuing token", { bookingType });
          return;
        }
        // Session présente mais émission échouée : ce n'est PAS un cas nominal.
        // On journalise une raison technique non sensible (pas de token, pas
        // d'identifiant) pour que le repli reste détectable en production.
        if (hadSession) {
          console.error(
            "[booking-token] emission failed with an active session",
            { bookingType, reason: error instanceof Error ? error.name : "unknown" },
          );
          toast.error("Le lien de réservation n'a pas pu être sécurisé. Ton RDV sera rattaché via ton e-mail.");
        } else {
          console.warn("[booking-token] no token issued", { bookingType, reason });
        }
        // Repli : sans token, on garde utm_client_ref pour la corrélation legacy.
        try {
          setBookingUrl(
            buildBookingUrl(baseBookingUrl, { bookingType, clientRef: getClientRef(), prefill }),
          );
        } catch {
          setBookingUrl(baseBookingUrl);
        }
        setUrlReady(true);
      }
    }

    void buildUrl();
    const guard = window.setTimeout(() => {
      if (cancelled) return;
      setUrlReady((ready) => {
        if (!ready) console.error("[booking-token] no visitor session after 6 s — calendar shown without signed token", { bookingType });
        return true;
      });
    }, 6000);
    // Dès qu'une session apparaît (bootstrap anonyme / connexion), on retente
    // l'émission du token signé, tant qu'aucun n'a encore été obtenu.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session && !tokenIssued) void buildUrl();
    });
    return () => {
      cancelled = true;
      window.clearTimeout(guard);
      sub.subscription.unsubscribe();
    };
  }, [baseBookingUrl, bookingType, issueBookingTokenFn]);

  // Realtime : le webhook de l'agenda peut confirmer/annuler le RDV côté serveur.
  useEffect(() => {
    const clientRef = getClientRef();
    if (!clientRef) return;
    const channel = supabase
      .channel(`bookings:${clientRef}:${bookingType}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings", filter: `client_ref=eq.${clientRef}` },
        (payload) => {
          const row = payload.new as Record<string, unknown> | null;
          if (!row || row.booking_type !== bookingType) return;
          if (row.status_norm === "cancelled") {
            clearBookingFor(bookingType);
            return;
          }
          if (typeof row.meeting_date !== "string") return;
          // Le serveur a enregistré le rendez-vous : le panneau de confirmation
          // n'a plus lieu d'être et l'état du parcours est relu.
          setAwaitingConfirm(false);
          void refreshJourneyRef.current();
          setBookingFor(bookingType, {
            date: row.meeting_date,
            time: typeof row.meeting_time === "string" ? row.meeting_time : undefined,
            inviteeName: typeof row.name === "string" ? row.name : undefined,
            user: typeof row.email === "string" ? { email: row.email } : undefined,
            iclosedEventId:
              typeof row.iclosed_event_id === "string" ? row.iclosed_event_id : undefined,
            meetingLocation:
              typeof row.meeting_location === "string" ? row.meeting_location : undefined,
            statusNorm:
              typeof row.status_norm === "string"
                ? (row.status_norm as Booking["statusNorm"])
                : undefined,
          });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [bookingType, clearBookingFor, setBookingFor]);

  const [recapUrl, setRecapUrl] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  /** Ouvre le panneau où la personne confirme la date et l'heure choisies. */
  function openConfirmPanel() {
    // Champs vides : aucune date préremplie qui pourrait induire en erreur.
    setManualDate("");
    setManualTime("");
    setConfirmError(null);
    setAwaitingConfirm(true);
    // Le webhook a peut-être déjà enregistré le rendez-vous.
    void refreshJourneyRef.current();
  }

  // Retour de l'agenda : /rdv-confirme (iframe de même origine) prévient
  // cette page par postMessage ; en nouvel onglet, l'URL porte rdv=confirme.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const confirmedType = readBookingConfirmMessage(event, window.location.origin);
      if (confirmedType !== bookingType) return;
      openConfirmPanel();
    }
    window.addEventListener("message", onMessage);
    if (hasBookingConfirmFlag(window.location.search)) openConfirmPanel();
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingType]);

  // Rendez-vous déjà enregistré (webhook, Realtime) : le panneau disparaît.
  const hasBooking = !!booking;
  useEffect(() => {
    if (hasBooking && !rescheduling) setAwaitingConfirm(false);
  }, [hasBooking, rescheduling]);

  // Amène le panneau de confirmation à l'écran et y place le focus.
  useEffect(() => {
    if (!awaitingConfirm) return;
    const frame = window.requestAnimationFrame(() => {
      const panel = confirmPanelRef.current;
      if (!panel) return;
      // Le module peut se trouver dans un bloc replié (réservation facultative).
      const folded = panel.closest("details");
      if (folded && !folded.open) folded.open = true;
      panel.scrollIntoView({ block: "center", behavior: "smooth" });
      panel.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [awaitingConfirm]);

  function retryWidget() {
    setWidgetKey((k) => k + 1);
    toast.info("Nouvelle tentative de chargement du calendrier…");
  }


  async function generateRecap() {
    if (!booking || sharing) return;
    setSharing(true);
    try {
      const { token } = await createShareFn({
        data: {
          companyName: state.companyName,
          activity: state.activity,
          city: state.city,
          employees: state.employees,
          callsPerWeek: state.callsPerWeek,
          missedCalls: state.missedCalls,
          averageBasket: state.averageBasket,
          revenueGoal: state.revenueGoal,
          conversionRate: state.conversionRate,
          channels: state.channels,
          recommendation: {
            score: recommendation.score,
            tier: recommendation.tier,
            plan: recommendation.plan,
            priority: recommendation.priority,
            estimatedMonthlyRoi: recommendation.estimatedMonthlyRoi,
            justifications: recommendation.justifications,
            concerns: recommendation.concerns,
            planReason: recommendation.planReason,
          },
          metrics: {
            monthlyReceived: metrics.monthlyReceived,
            monthlyMissed: metrics.monthlyMissed,
            monthlyLostRevenue: metrics.monthlyLostRevenue,
            yearlyLostRevenue: metrics.yearlyLostRevenue,
            recoverableOpportunities: metrics.recoverableOpportunities,
            timeSavedHours: metrics.timeSavedHours,
          },
          booking: {
            date: booking.date,
            time: booking.time,
            inviteeName: booking.user?.name,
          },
        },
      });
      const link = `${window.location.origin}/d/${token}`;
      setRecapUrl(link);
      addShareHistoryEntry({ url: link, token, companyName: state.companyName || "Récap RDV" });
      try {
        await navigator.clipboard.writeText(link);
        toast.success("Lien récap copié — envoie-le au prospect.");
      } catch {
        toast.info("Lien récap généré — copie-le ci-dessous.");
      }
    } catch (err) {
      console.error(err);
      toast.error("Impossible de générer le lien récap.");
    } finally {
      setSharing(false);
    }
  }

  async function copyRecap() {
    if (!recapUrl) return;
    try {
      await navigator.clipboard.writeText(recapUrl);
      toast.success("Lien copié dans le presse-papiers.");
    } catch {
      toast.error("Copie impossible. Sélectionne le lien manuellement.");
    }
  }
  async function confirm() {
    setConfirmError(null);
    if (!manualDate) {
      toast.error("Sélectionne la date de ton rendez-vous.");
      dateInputRef.current?.focus();
      return;
    }
    if (!manualTime) {
      toast.error("Indique l'heure de ton rendez-vous.");
      timeInputRef.current?.focus();
      return;
    }
    let email = booking?.user?.email;
    let name = booking?.user?.name;
    if (!email) {
      // Repli : coordonnées du compte connecté.
      try {
        const { data } = await supabase.auth.getUser();
        const contact = accountContact(data.user);
        email = contact.email;
        name = name ?? contact.name;
      } catch {
        /* pas de compte : l'e-mail est demandé ci-dessous */
      }
    }
    if (!email) {
      const typed = manualEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) {
        setAskEmail(true);
        toast.error("Indique ton e-mail pour enregistrer le rendez-vous.");
        window.setTimeout(() => emailInputRef.current?.focus(), 0);
        return;
      }
      email = typed;
    }
    setSaving(true);
    try {
      const meetingAt = new Date(`${manualDate}T${manualTime}:00`).toISOString();
      await upsertBookingFn({
        data: {
          clientRef: getClientRef(),
          email,
          ...(name ? { name } : {}),
          meetingDate: manualDate,
          meetingTime: manualTime,
          meetingAt,
          bookingType,
        },
      });
    } catch (e) {
      console.warn("[booking sync] failed", e instanceof Error ? e.name : "unknown");
      setConfirmError(
        "Ton rendez-vous n'a pas pu être enregistré. Vérifie la date et l'heure, puis réessaie.",
      );
      toast.error("Ton rendez-vous n'a pas pu être enregistré.");
      return;
    } finally {
      setSaving(false);
    }
    setBooking({
      date: manualDate,
      time: manualTime,
      inviteeName: name,
      user: { name, email },
      createdAt: new Date().toISOString(),
    });
    setAwaitingConfirm(false);
    setRescheduling(false);
    try {
      await refreshJourney();
    } catch {
      /* l'état du parcours sera relu au prochain chargement */
    }
    toast.success("Rendez-vous enregistré. La suite du parcours sera débloquée le jour J.");
  }

  if (booking && !rescheduling) {
    return (
      <section
        aria-labelledby="booking-booked-title"
        aria-live="polite"
        className="rounded-3xl border border-[oklch(0.65_0.17_155)]/40 bg-[oklch(0.65_0.17_155)]/[0.06] p-6 shadow-[var(--shadow-card)] sm:p-8"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 sm:flex sm:flex-wrap sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[oklch(0.65_0.17_155)]/15 text-[oklch(0.45_0.17_155)]">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-widest text-[oklch(0.45_0.17_155)]">
                Rendez-vous confirmé
              </div>
              <h2
                id="booking-booked-title"
                className="mt-1 text-lg font-semibold tracking-tight text-foreground sm:text-xl"
              >
                {bookedTitle
                  ? bookedTitle
                  : `${formatBookingDate(booking.date)}${booking.time ? ` · ${booking.time}` : ""}`}
              </h2>
              <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                {bookedDescription ??
                  "Ton rendez-vous est confirmé. La Démonstration sera accessible 15 minutes avant ton rendez-vous. Les étapes suivantes se débloqueront progressivement au fil de ton accompagnement."}
              </p>
            </div>
          </div>
          <div className="col-span-2 flex flex-wrap gap-2 sm:col-auto">
            <Button
              variant="outline"
              className="min-h-11 rounded-xl"
              onClick={() => {
                setRescheduling(true);
                setManualDate(booking.date);
                setManualTime(booking.time ?? "10:00");
                toast.info("Choisis un nouveau créneau ci-dessous.");
              }}
              aria-label="Reprogrammer mon rendez-vous"
            >
              <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Reprogrammer
            </Button>
            <Button
              variant="ghost"
              className="min-h-11 rounded-xl text-destructive hover:text-destructive"
              onClick={async () => {
                clearBooking();
                setRescheduling(false);
                setRecapUrl(null);
                try {
                  await cancelBookingFn({ data: { clientRef: getClientRef(), bookingType } });
                  await refreshJourney();
                } catch {
                  /* silent */
                }
                toast.info("Rendez-vous annulé. Les pages suivantes sont à nouveau verrouillées.");
              }}
              aria-label="Annuler mon rendez-vous"
            >
              Annuler le RDV
            </Button>
          </div>
        </div>

        <div className="mt-5 rounded-2xl border border-primary/25 bg-primary/[0.04] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-widest text-primary">
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            Lien récap partageable
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Génère un lien lecture seule (diagnostic + RDV confirmé) à envoyer au prospect
            juste après la prise de rendez-vous.
          </p>
          {recapUrl ? (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Input
                readOnly
                value={recapUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="h-11 min-h-11 rounded-xl bg-background font-mono text-xs"
                aria-label="Lien récapitulatif partageable"
              />
              <Button
                variant="outline"
                className="h-11 min-h-11 rounded-xl"
                onClick={copyRecap}
                aria-label="Copier le lien récap"
              >
                <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Copier
              </Button>
              <Button
                variant="ghost"
                className="h-11 min-h-11 rounded-xl"
                onClick={generateRecap}
                disabled={sharing}
                aria-label="Regénérer un nouveau lien"
              >
                Regénérer
              </Button>
            </div>
          ) : (
            <div className="mt-3">
              <Button
                onClick={generateRecap}
                disabled={sharing}
                className="h-11 min-h-11 rounded-xl"
              >
                {sharing ? (
                  <>
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                    Génération…
                  </>
                ) : (
                  <>
                    <Link2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Générer le lien récap
                  </>
                )}
              </Button>
            </div>
          )}
        </div>
      </section>
    );
  }

  // L'e-mail n'est demandé que si ni le rendez-vous ni le compte n'en fournissent.
  const showEmailField =
    !booking?.user?.email && !accountEmail && (awaitingConfirm || askEmail);

  return (
    <section
      aria-labelledby="booking-title"
      className="rounded-3xl border border-primary/30 bg-primary/[0.04] p-6 shadow-[var(--shadow-card)] sm:p-8"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
          <CalendarCheck2 className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <div className="text-[11px] font-medium uppercase tracking-widest text-primary">
            {eyebrow ?? "Étape suivante · Réserve ton rendez-vous"}
          </div>
          <h2
            id="booking-title"
            className="mt-1 text-lg font-semibold tracking-tight text-foreground sm:text-xl"
          >
            {title ?? "Choisis un créneau avec l'équipe Lucie"}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {description ??
              "Sélectionne directement ton horaire ci-dessous. La suite du parcours se débloque automatiquement dès que ton rendez-vous est confirmé."}
          </p>
        </div>
      </div>

      <div className="relative mt-6 overflow-hidden rounded-2xl border border-border bg-card">
        {urlReady ? (
          <iframe
            key={widgetKey}
            src={bookingUrl}
            title={title ?? "Prise de rendez-vous avec l'équipe Lucie"}
            scrolling="auto"
            className="block w-full border-0"
            style={{ width: "100%", height: 900 }}
          />
        ) : (
          <div
            role="status"
            className="flex min-h-[400px] items-center justify-center gap-2 p-6 text-sm text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Chargement du calendrier…
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center text-xs text-muted-foreground">
        <span>Le calendrier ne s'affiche pas ?</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={retryWidget}
          className="min-h-11 rounded-xl"
        >
          <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Réessayer
        </Button>
        <a
          href={bookingUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 rounded text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        >
          Ouvrir dans un nouvel onglet <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>

      {isAdmin || awaitingConfirm ? (
      <div
        ref={confirmPanelRef}
        tabIndex={-1}
        role={awaitingConfirm ? "status" : undefined}
        aria-live={awaitingConfirm ? "polite" : undefined}
        className={
          "mt-6 scroll-mt-24 rounded-2xl border p-4 outline-none transition-colors duration-300 focus-visible:ring-2 focus-visible:ring-primary/50 sm:p-5 " +
          (awaitingConfirm
            ? "border-[oklch(0.65_0.17_155)]/50 bg-[oklch(0.65_0.17_155)]/[0.08] ring-2 ring-[oklch(0.65_0.17_155)]/30 animate-fade-in"
            : "border-border bg-card")
        }
      >

        <div
          className={
            "flex items-center gap-2 text-[11px] font-medium uppercase tracking-widest " +
            (awaitingConfirm ? "text-[oklch(0.45_0.17_155)]" : "text-muted-foreground")
          }
        >
          {awaitingConfirm ? (
            <>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Créneau réservé — confirme pour débloquer la suite
            </>
          ) : (
            "Saisie manuelle (mode admin)"
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {awaitingConfirm
            ? "Indique la date et l'heure du créneau que tu viens de choisir, puis valide. La suite du parcours se débloquera automatiquement le jour J."
            : "Réservé à l'équipe : renseigne un créneau de test pour débloquer la suite du parcours."}
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_140px_auto]">

          <div>
            <Label htmlFor="booking-date" className="text-xs">
              Date du rendez-vous
            </Label>
            <Input
              id="booking-date"
              ref={dateInputRef}
              type="date"
              min={todayISO()}
              value={manualDate}
              onChange={(e) => setManualDate(e.target.value)}
              className="mt-1 h-11 min-h-11 rounded-xl"
              required
              aria-required="true"
            />
          </div>
          <div>
            <Label htmlFor="booking-time" className="text-xs">
              Heure
            </Label>
            <Input
              id="booking-time"
              ref={timeInputRef}
              type="time"
              required
              aria-required="true"
              value={manualTime}
              onChange={(e) => setManualTime(e.target.value)}
              className="mt-1 h-11 min-h-11 rounded-xl"
            />
          </div>
          <div className="flex items-end">
            <Button
              onClick={confirm}
              disabled={saving}
              className="h-11 min-h-11 w-full rounded-xl sm:w-auto"
            >
              {saving ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              Confirmer le RDV
            </Button>
          </div>
        </div>
        {showEmailField && (
          <div className="mt-3 max-w-sm">
            <Label htmlFor="booking-email" className="text-xs">
              Ton e-mail
            </Label>
            <Input
              id="booking-email"
              ref={emailInputRef}
              type="email"
              autoComplete="email"
              value={manualEmail}
              onChange={(e) => setManualEmail(e.target.value)}
              className="mt-1 h-11 min-h-11 rounded-xl"
              required
              aria-required="true"
            />
          </div>
        )}
        {confirmError && (
          <p role="alert" className="mt-3 text-sm font-medium text-destructive">
            {confirmError}
          </p>
        )}
      </div>
      ) : (
        <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <p className="min-w-0">
            Dès que ton créneau est réservé, confirme ici la date et l'heure pour débloquer la suite.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={openConfirmPanel}
            className="min-h-11 shrink-0 rounded-xl"
          >
            J'ai réservé mon créneau
          </Button>
        </div>
      )}
    </section>

  );
}
