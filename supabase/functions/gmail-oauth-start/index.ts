import { serveGmailAdmin } from "../_shared/gmail-admin-edge.ts";
import { handleOAuthStart } from "./handler.ts";

serveGmailAdmin(handleOAuthStart);
