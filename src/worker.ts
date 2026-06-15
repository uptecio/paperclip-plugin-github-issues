import {
  definePlugin,
  runWorker,
  type PluginContext,
  type PluginWebhookInput,
  type ToolResult,
} from "@paperclipai/plugin-sdk";
import { TOOL_DECLARATIONS, TOOL_NAMES, WEBHOOK_KEYS, JOB_KEYS } from "./constants.js";
import * as github from "./github.js";
import * as sync from "./sync.js";

// The host invokes `onWebhook` as a top-level lifecycle hook (SDK 2026.609.0
// removed `ctx.webhooks`). It does not receive the PluginContext, so we capture
// the context provided to `setup()` here and reuse it in `onWebhook`.
let pluginCtx: PluginContext | null = null;

const plugin = definePlugin({
  async setup(ctx) {
    pluginCtx = ctx;
    ctx.logger.info("GitHub Issues Sync plugin starting");

    // ---------------------------------------------------------------
    // Helper: resolve the GitHub token from config
    // ---------------------------------------------------------------
    async function resolveToken(): Promise<string> {
      const config = await ctx.config.get();
      const ref = config.githubTokenRef as string | undefined;
      if (!ref) throw new Error("githubTokenRef not configured");
      return ctx.secrets.resolve(ref);
    }

    // ---------------------------------------------------------------
    // Agent tool: search GitHub issues
    // ---------------------------------------------------------------
    ctx.tools.register(
      TOOL_NAMES.search,
      TOOL_DECLARATIONS[TOOL_NAMES.search],
      async (params): Promise<ToolResult> => {
        const p = (params ?? {}) as { query?: string; repo?: string };
        const token = await resolveToken();
        const config = await ctx.config.get();
        const repo = p.repo || (config.defaultRepo as string) || "";
        if (!repo) {
          return {
            error:
              "No repository specified. Pass repo parameter or configure a default repository.",
          };
        }
        const query = p.query ?? "";
        const results = await github.searchIssues(
          ctx.http.fetch.bind(ctx.http),
          token,
          repo,
          query,
        );
        const data = {
          total_count: results.total_count,
          issues: results.items.map((issue) => ({
            number: issue.number,
            title: issue.title,
            state: issue.state,
            url: issue.html_url,
            labels: issue.labels.map((l) => l.name),
            assignees: issue.assignees.map((a) => a.login),
            updated_at: issue.updated_at,
          })),
        };
        return {
          content: `Found ${data.total_count} GitHub issue(s) in ${repo}.`,
          data,
        };
      },
    );

    // ---------------------------------------------------------------
    // Agent tool: link a GitHub issue to a Paperclip issue
    // ---------------------------------------------------------------
    ctx.tools.register(
      TOOL_NAMES.link,
      TOOL_DECLARATIONS[TOOL_NAMES.link],
      async (params, runCtx): Promise<ToolResult> => {
        const p = (params ?? {}) as {
          ghIssueUrl?: string;
          paperclipIssueId?: string;
        };
        const token = await resolveToken();
        const config = await ctx.config.get();
        const defaultRepo = config.defaultRepo as string | undefined;
        const ref = github.parseGitHubIssueRef(p.ghIssueUrl ?? "", defaultRepo);
        if (!ref) {
          return { error: "Could not parse GitHub issue reference." };
        }

        const issueId = p.paperclipIssueId;
        const companyId = runCtx.companyId;
        if (!issueId || !companyId) {
          return {
            error:
              "This tool requires paperclipIssueId and must run in a company context.",
          };
        }

        // Check if already linked
        const existing = await sync.getLink(ctx, issueId);
        if (existing) {
          return {
            error: `This issue is already linked to ${existing.ghOwner}/${existing.ghRepo}#${existing.ghNumber}. Unlink first.`,
          };
        }

        const ghIssue = await github.getIssue(
          ctx.http.fetch.bind(ctx.http),
          token,
          ref.owner,
          ref.repo,
          ref.number,
        );

        const syncDirection =
          (config.syncDirection as sync.IssueLink["syncDirection"]) ||
          "bidirectional";

        const link = await sync.createLink(ctx, {
          paperclipIssueId: issueId,
          paperclipCompanyId: companyId,
          ghOwner: ref.owner,
          ghRepo: ref.repo,
          ghNumber: ref.number,
          ghHtmlUrl: ghIssue.html_url,
          ghState: ghIssue.state,
          syncDirection,
        });

        return {
          content: `Linked Paperclip issue to ${ref.owner}/${ref.repo}#${ghIssue.number}.`,
          data: {
            linked: true,
            github_issue: {
              number: ghIssue.number,
              title: ghIssue.title,
              state: ghIssue.state,
              url: ghIssue.html_url,
            },
            sync_direction: link.syncDirection,
          },
        };
      },
    );

    // ---------------------------------------------------------------
    // Agent tool: unlink
    // ---------------------------------------------------------------
    ctx.tools.register(
      TOOL_NAMES.unlink,
      TOOL_DECLARATIONS[TOOL_NAMES.unlink],
      async (params): Promise<ToolResult> => {
        const p = (params ?? {}) as { paperclipIssueId?: string };
        const issueId = p.paperclipIssueId;
        if (!issueId) {
          return { error: "This tool requires paperclipIssueId." };
        }

        const removed = await sync.removeLink(ctx, issueId);
        return {
          content: removed
            ? "Unlinked the GitHub issue from this Paperclip issue."
            : "No GitHub link found for this Paperclip issue.",
          data: { unlinked: removed },
        };
      },
    );

    // ---------------------------------------------------------------
    // Paperclip event: issue status changed -> sync to GitHub
    // ---------------------------------------------------------------
    ctx.events.on("issue.updated", async (event) => {
      const payload = (event.payload ?? {}) as {
        id?: string;
        status?: string;
      };
      const issueId = payload.id;
      if (!issueId) return;

      const status = payload.status;
      if (!status) return;

      const link = await sync.getLink(ctx, issueId);
      if (!link) return;

      try {
        const token = await resolveToken();
        await sync.syncToGitHub(ctx, link, status, token);
      } catch (err) {
        ctx.logger.error("Failed to sync status to GitHub", { error: err });
      }
    });

    // ---------------------------------------------------------------
    // Paperclip event: comment added -> bridge to GitHub
    // ---------------------------------------------------------------
    ctx.events.on("issue.comment.created", async (event) => {
      const config = await ctx.config.get();
      if (!config.syncComments) return;

      const payload = (event.payload ?? {}) as {
        issueId?: string;
        body?: string;
        authorName?: string;
      };
      const issueId = payload.issueId;
      const body = payload.body;
      const authorName = payload.authorName || "Paperclip user";
      if (!issueId || !body) return;

      const link = await sync.getLink(ctx, issueId);
      if (!link) return;

      try {
        const token = await resolveToken();
        await sync.bridgeCommentToGitHub(ctx, link, token, body, authorName);
      } catch (err) {
        ctx.logger.error("Failed to bridge comment to GitHub", { error: err });
      }
    });

    // ---------------------------------------------------------------
    // Periodic sync job: catch missed webhooks
    // ---------------------------------------------------------------
    ctx.jobs.register(JOB_KEYS.periodicSync, async () => {
      ctx.logger.info("Running periodic GitHub sync");

      // This is a simplified version - in production you'd iterate all
      // links stored in plugin state. The current SDK doesn't provide
      // a list/scan operation on state, so this job would need to maintain
      // its own index of linked issue IDs.
      //
      // For now, this job serves as the registration point. Full iteration
      // will be implemented once the plugin state API supports listing keys
      // or the plugin uses its own SQLite database.
      ctx.logger.info("Periodic sync complete (index-based iteration pending)");
    });

    // ---------------------------------------------------------------
    // UI data: provide link info for the issue detail tab
    // ---------------------------------------------------------------
    ctx.data.register("issue-link", async ({ issueId }) => {
      if (!issueId) return { linked: false };
      const link = await sync.getLink(ctx, String(issueId));
      if (!link) return { linked: false };

      try {
        const token = await resolveToken();
        const ghIssue = await github.getIssue(
          ctx.http.fetch.bind(ctx.http),
          token,
          link.ghOwner,
          link.ghRepo,
          link.ghNumber,
        );
        return {
          linked: true,
          github: {
            number: ghIssue.number,
            title: ghIssue.title,
            state: ghIssue.state,
            url: ghIssue.html_url,
            labels: ghIssue.labels.map((l) => l.name),
            assignees: ghIssue.assignees.map((a) => a.login),
            updated_at: ghIssue.updated_at,
          },
          syncDirection: link.syncDirection,
          lastSyncAt: link.lastSyncAt,
        };
      } catch {
        return {
          linked: true,
          github: {
            number: link.ghNumber,
            url: link.ghHtmlUrl,
            state: link.lastGhState,
          },
          syncDirection: link.syncDirection,
          lastSyncAt: link.lastSyncAt,
          fetchError: true,
        };
      }
    });

    ctx.logger.info("GitHub Issues Sync plugin ready");
  },

  // ---------------------------------------------------------------
  // Webhook: GitHub events (top-level lifecycle hook in SDK 2026.609.0)
  // ---------------------------------------------------------------
  async onWebhook(input: PluginWebhookInput) {
    const ctx = pluginCtx;
    if (!ctx) return;
    if (input.endpointKey !== WEBHOOK_KEYS.github) return;

    const eventHeader = input.headers["x-github-event"];
    const event = Array.isArray(eventHeader) ? eventHeader[0] : eventHeader;
    const payload = (input.parsedBody ?? {}) as Record<string, unknown>;
    if (!event) return;

    const action = payload.action as string | undefined;
    const issue = payload.issue as Record<string, unknown> | undefined;
    if (!issue) return;

    const number = issue.number as number;
    const repoObj = payload.repository as Record<string, unknown> | undefined;
    const fullName = repoObj?.full_name as string | undefined;
    if (!fullName) return;

    const [owner, repo] = fullName.split("/");
    if (!owner || !repo) return;

    const link = await sync.getLinkByGitHub(ctx, owner, repo, number);
    if (!link) return;

    // Issue state change
    if (event === "issues" && (action === "closed" || action === "reopened")) {
      const ghState = (action === "closed" ? "closed" : "open") as
        | "open"
        | "closed";
      const ghIssue = { state: ghState } as github.GitHubIssue;
      await sync.syncFromGitHub(ctx, link, ghIssue);
    }

    // Comment created
    if (event === "issue_comment" && action === "created") {
      const config = await ctx.config.get();
      if (!config.syncComments) return;

      const comment = payload.comment as Record<string, unknown> | undefined;
      const commentBody = comment?.body as string | undefined;
      const commentUser = (comment?.user as Record<string, unknown> | undefined)
        ?.login as string | undefined;
      if (!commentBody) return;

      // Skip comments bridged from Paperclip (prevent echo loop)
      if (commentBody.includes("[synced from Paperclip]")) return;

      const commentUrl = comment?.html_url as string | undefined;
      await ctx.issues.createComment(
        link.paperclipIssueId,
        `**@${commentUser ?? "github"}** ([GitHub](${commentUrl ?? link.ghHtmlUrl})):\n\n${commentBody}`,
        link.paperclipCompanyId,
      );
    }
  },

  async onHealth() {
    return { status: "ok", message: "GitHub Issues Sync operational" };
  },

  async onValidateConfig(config) {
    const errors: string[] = [];
    if (!config.githubTokenRef) {
      errors.push("githubTokenRef is required");
    }
    if (
      config.defaultRepo &&
      typeof config.defaultRepo === "string" &&
      !config.defaultRepo.includes("/")
    ) {
      errors.push("defaultRepo must be in owner/repo format");
    }
    return { ok: errors.length === 0, errors };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
