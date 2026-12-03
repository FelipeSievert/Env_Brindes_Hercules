import { serveGmailAdmin } from "../_shared/gmail-admin-edge.ts";
import { refreshGmailAccess } from "../_shared/gmail.ts";
import { listGmailReminderCandidates, processGmailReminder } from "../_shared/gmail-reminders.ts";
import { processTrackingEmail } from "../send-tracking-email/process.ts";
import { handleGmailAdmin } from "./handler.ts";

serveGmailAdmin((req, deps) => handleGmailAdmin(req, {
  ...deps,
  verify: () => refreshGmailAccess(deps.admin, { probe: true }),
  listReminders: (limit) => listGmailReminderCandidates(deps.admin, limit),
  async processCandidate({ kind, id }) {
    if (kind === "reminder") return processGmailReminder(deps.admin, id);
    const result = await processTrackingEmail(deps.admin, id);
    return result.confirmedNow ? { status: "sent" } : result;
  },
}));
