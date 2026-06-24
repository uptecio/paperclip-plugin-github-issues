import type { PluginToolDeclaration } from "@paperclipai/plugin-sdk";

export const PLUGIN_ID = "paperclip-plugin-github-issues";
export const PLUGIN_VERSION = "0.2.0";

export const TOOL_NAMES = {
  search: "search",
  link: "link",
  unlink: "unlink",
} as const;

/**
 * Shared agent-tool declarations. The manifest renders these into its `tools`
 * array, and the worker passes the matching declaration to
 * `ctx.tools.register(name, declaration, fn)` (SDK 2026.609.0 requires the
 * declaration at registration time — it is no longer inferred from the
 * manifest).
 *
 * Note: the SDK `ToolRunContext` no longer carries the current Paperclip
 * issue, so the `link`/`unlink` tools take `paperclipIssueId` as an explicit
 * parameter (the agent passes the issue it is working on).
 */
type ToolDecl = Pick<
  PluginToolDeclaration,
  "displayName" | "description" | "parametersSchema"
>;

export const TOOL_DECLARATIONS: Record<string, ToolDecl> = {
  [TOOL_NAMES.search]: {
    displayName: "Search GitHub Issues",
    description:
      "Search GitHub issues in a configured repository. Returns matching issues with status, labels, and assignees.",
    parametersSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query (GitHub issue search syntax)",
        },
        repo: {
          type: "string",
          description:
            "Repository in owner/repo format. Omit to use the configured default.",
        },
      },
      required: ["query"],
    },
  },
  [TOOL_NAMES.link]: {
    displayName: "Link GitHub Issue",
    description:
      "Link a GitHub issue to a Paperclip issue for bidirectional sync.",
    parametersSchema: {
      type: "object",
      properties: {
        ghIssueUrl: {
          type: "string",
          description: "GitHub issue URL or owner/repo#number",
        },
        paperclipIssueId: {
          type: "string",
          description:
            "UUID of the Paperclip issue to link (the issue you are currently working on).",
        },
      },
      required: ["ghIssueUrl", "paperclipIssueId"],
    },
  },
  [TOOL_NAMES.unlink]: {
    displayName: "Unlink GitHub Issue",
    description:
      "Remove the sync link between a GitHub issue and a Paperclip issue.",
    parametersSchema: {
      type: "object",
      properties: {
        paperclipIssueId: {
          type: "string",
          description: "UUID of the Paperclip issue to unlink.",
        },
      },
      required: ["paperclipIssueId"],
    },
  },
};

export const WEBHOOK_KEYS = {
  github: "github-events",
} as const;

export const JOB_KEYS = {
  periodicSync: "periodic-sync",
} as const;

export const SLOT_IDS = {
  issueTab: "github-issue-tab",
  settingsPage: "github-settings",
} as const;

export const EXPORT_NAMES = {
  issueTab: "GitHubIssueTab",
  settingsPage: "GitHubSettingsPage",
} as const;

export const STATE_KEYS = {
  linkPrefix: "link:",
  ghPrefix: "gh:",
  lastSyncPrefix: "last-sync:",
} as const;

export const DEFAULT_CONFIG = {
  githubTokenRef: "",
  defaultRepo: "",
  syncComments: false,
  syncDirection: "bidirectional" as const,
};
