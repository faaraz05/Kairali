import { type AuthDependencies, requireOwner } from "../_shared/auth.ts";
import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, HttpError, json } from "../_shared/responses.ts";

export async function handleTriggerBackup(
  req: Request,
  overrideDeps?: AuthDependencies,
  allowedOriginsOverride?: string,
): Promise<Response> {
  const { preflightResponse, cors } = handlePreflight(
    req,
    allowedOriginsOverride,
  );
  if (preflightResponse) {
    return preflightResponse;
  }

  try {
    if (req.method !== "POST") {
      throw new HttpError(405, "Method not allowed");
    }

    await requireOwner(req, overrideDeps);

    const githubToken = Deno.env.get("GITHUB_BACKUP_TOKEN")?.trim();
    const githubRepo = Deno.env.get("GITHUB_REPO")?.trim();
    const githubRef = Deno.env.get("GITHUB_BACKUP_REF")?.trim() || "main";

    if (!githubToken || !githubRepo) {
      throw new HttpError(
        503,
        "Manual backup trigger is not configured. Set GITHUB_BACKUP_TOKEN and GITHUB_REPO secrets on the trigger-backup Edge Function.",
      );
    }

    const res = await fetch(
      `https://api.github.com/repos/${githubRepo}/actions/workflows/backup.yml/dispatches`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${githubToken}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "kairali-erp-trigger-backup",
        },
        body: JSON.stringify({ ref: githubRef }),
      },
    );

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new HttpError(
        502,
        `GitHub Actions dispatch failed (${res.status}). ${detail}`.trim(),
      );
    }

    return json(202, { triggered: true }, cors.headers);
  } catch (err) {
    return errorResponse(err, cors.headers);
  }
}

if (!Deno.env.get("TRIGGER_BACKUP_TEST_MODE")) {
  Deno.serve((req) => handleTriggerBackup(req));
}
