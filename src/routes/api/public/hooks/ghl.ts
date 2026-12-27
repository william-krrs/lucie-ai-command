import { createFileRoute } from "@tanstack/react-router";
import { handleGhlWebhook } from "@/lib/ghl-webhook.server";

/**
 * Webhook HighLevel (LeadConnector). Secret partagé attendu dans l'en-tête
 * `x-lucie-webhook-secret` (variable serveur GHL_WEBHOOK_SECRET).
 */
export const Route = createFileRoute("/api/public/hooks/ghl")({
  server: {
    handlers: {
      POST: async ({ request }) => handleGhlWebhook(request),
    },
  },
});
