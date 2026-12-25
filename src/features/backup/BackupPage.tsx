import {
  CheckCircle2,
  Clock,
  CloudUpload,
  ExternalLink,
  HardDrive,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { useAuth } from "../../app/auth";
import { ErrorState } from "../../components/ErrorState";
import { LoadingState } from "../../components/LoadingState";
import { formatDateTimeIN } from "../../lib/format";
import { useBackupLogs, useTriggerBackup } from "./hooks";

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function BackupPage() {
  const { profile } = useAuth();
  const isOwner = profile?.role === "owner";

  const logsQuery = useBackupLogs(isOwner);
  const triggerBackup = useTriggerBackup();

  const logs = logsQuery.data ?? [];
  const latest = logs[0] ?? null;

  if (logsQuery.isLoading) {
    return <LoadingState label="Loading backup history..." />;
  }

  if (logsQuery.isError) {
    return (
      <ErrorState
        message={logsQuery.error.message}
        onRetry={() => void logsQuery.refetch()}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Database Backups</h2>
          <p className="text-sm text-stone-500">
            Automated daily PostgreSQL backups to Google Drive (30-day
            retention).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void logsQuery.refetch()}
            disabled={logsQuery.isFetching}
            className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${logsQuery.isFetching ? "animate-spin" : ""}`}
            />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => triggerBackup.mutate()}
            disabled={triggerBackup.isPending}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            <CloudUpload className="h-4 w-4" />
            {triggerBackup.isPending ? "Starting..." : "Run Backup Now"}
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
            <Clock className="h-4 w-4 text-amber-700" />
            Daily Schedule
          </div>
          <p className="mt-1.5 text-base font-bold text-stone-900">
            02:00 AM IST
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            Runs automatically every night via GitHub Actions
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
            <HardDrive className="h-4 w-4 text-amber-700" />
            Destination
          </div>
          <p className="mt-1.5 text-base font-bold text-stone-900">
            Google Drive
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            Compressed SQL dump, auto-pruned after 30 days
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
            {latest?.status === "failed" ? (
              <XCircle className="h-4 w-4 text-red-600" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            )}
            Latest Backup
          </div>
          <p className="mt-1.5 text-base font-bold text-stone-900">
            {latest ? formatDateTimeIN(latest.created_at) : "No backups yet"}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            {latest
              ? `${latest.status === "success" ? "Succeeded" : "Failed"} · ${formatBytes(latest.file_size_bytes)}`
              : "Trigger a backup or wait for tonight's schedule"}
          </p>
        </div>
      </div>

      {/* Backup History Table */}
      <div className="overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="border-b border-stone-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-stone-900">
            Backup History
          </h3>
        </div>
        {logs.length === 0 ? (
          <div className="p-8 text-center text-sm text-stone-500">
            No backup runs recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-stone-200 text-left text-sm">
              <thead className="bg-stone-50 text-xs font-semibold tracking-wide text-stone-600 uppercase">
                <tr>
                  <th className="px-4 py-2.5">Date & Time (IST)</th>
                  <th className="px-4 py-2.5">File</th>
                  <th className="px-4 py-2.5">Size</th>
                  <th className="px-4 py-2.5">Trigger</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Google Drive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 bg-white">
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2.5 whitespace-nowrap text-stone-700">
                      {formatDateTimeIN(log.created_at)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-stone-800">
                      {log.file_name ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-stone-600">
                      {formatBytes(log.file_size_bytes)}
                    </td>
                    <td className="px-4 py-2.5 capitalize text-stone-600">
                      {log.triggered_by}
                    </td>
                    <td className="px-4 py-2.5">
                      {log.status === "success" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                          Success
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800"
                          title={log.error_message ?? undefined}
                        >
                          Failed
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {log.drive_web_link ? (
                        <a
                          href={log.drive_web_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:underline"
                        >
                          Open in Drive
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-xs text-stone-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Setup & Restore Notes */}
      <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 text-xs text-stone-700">
        <p className="font-semibold text-stone-900">
          How to restore a backup
        </p>
        <p className="mt-1">
          Download the <code>.sql.gz</code> file from Google Drive, extract it
          with <code>gunzip</code> (or decrypt with <code>age -d</code> first if
          encryption is enabled), and restore into PostgreSQL with{" "}
          <code>psql &quot;$DB_URL&quot; -f kairali-....sql</code>.
        </p>
      </div>
    </div>
  );
}
