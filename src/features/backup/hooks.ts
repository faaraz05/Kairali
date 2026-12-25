import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../components/Toast";
import * as api from "./api";

export const backupKeys = {
  all: ["backup_logs"] as const,
};

export function useBackupLogs(enabled = true) {
  return useQuery({
    queryKey: backupKeys.all,
    queryFn: api.listBackupLogs,
    enabled,
  });
}

export function useTriggerBackup() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: api.triggerManualBackup,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backupKeys.all });
      toast({
        title: "Backup started",
        description:
          "GitHub Actions is dumping the database to Google Drive. Refresh in ~1 minute to see the new log.",
        variant: "success",
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Could not start backup",
        description: err.message,
        variant: "error",
      });
    },
  });
}
