import { createClient } from "npm:@supabase/supabase-js@2.115.0";
import { createRemindersHandler } from "../_shared/gmail-reminders.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(createRemindersHandler(admin, Deno.env.get("CRON_SECRET")));
