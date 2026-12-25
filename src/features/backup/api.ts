import type { Tables } from "../../lib/database.types";
import { supabase } from "../../lib/supabase";

export type BackupLogRow = Tables<"backup_logs">;

function toBackupError(err: { code?: string; message?: string }): Error {
  const msg = (err.message ?? "").toLowerCase();
  if (
    err.code === "42501" ||
    msg.includes("row-level security") ||
    msg.includes("permission denied") ||
    msg.includes("forbidden")
  ) {
    return new Error("You do not have permission to view backups.");
  }
  return new Error(err.message || "Request failed. Please try again.");
}

async function extractFunctionError(error: unknown): Promise<Error> {
  if (error && typeof error === "object") {
    const errObj = error as {
      message?: string;
      context?: { json?: () => Promise<{ error?: string; message?: string }> };
    };
    if (errObj.context && typeof errObj.context.json === "function") {
      try {
        const body = await errObj.context.json();
        const serverMessage = body?.error || body?.message;
        if (typeof serverMessage === "string" && serverMessage.trim() !== "") {
          return new Error(serverMessage);
        }
      } catch {
        // Ignore JSON parse failures on non-JSON error responses.
      }
    }
    if (typeof errObj.message === "string" && errObj.message.trim() !== "") {
      return new Error(errObj.message);
    }
  }
  return new Error("Could not trigger backup. Please try again.");
}

export async function listBackupLogs(): Promise<BackupLogRow[]> {
  const { data, error } = await supabase
    .from("backup_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw toBackupError(error);
  return data ?? [];
}

export async function triggerManualBackup(): Promise<{ triggered: boolean }> {
  const { data: sessionData, error: sessionError } =
    await supabase.auth.getSession();
  if (sessionError || !sessionData.session?.access_token) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  const { data, error } = await supabase.functions.invoke<{
    triggered: boolean;
  }>("trigger-backup", {
    headers: {
      Authorization: `Bearer ${sessionData.session.access_token}`,
    },
  });

  if (error) {
    throw await extractFunctionError(error);
  }

  return data ?? { triggered: true };
}
