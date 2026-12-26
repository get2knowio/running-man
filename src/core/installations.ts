/** The installations of the GitHub App: which exist, which the operator accepted, and what each has granted (FR-059 to FR-066). */
import { comparePermissions, type PermissionComparison } from "../../shared/cloud";
import { appendCloudEvent } from "../db/cloud-events";
import { acceptInstallation as accept, getAccepted, listAccepted, reconcileAccepted } from "../db/installations";
import type { InstallationInfo } from "../github/client";
import { AppError, type Core } from "./context";

export const INSTALLATIONS_CACHE_MS = 60_000;

export interface InstallationView {
  id: number;
  account: string;
  accountType: "User" | "Organization" | null;
  repositorySelection: "all" | "selected";
  suspended: boolean;
  inUse: boolean;
  accepted: boolean;
  /** Granted against what this release needs, grouped. */
  permissions: PermissionComparison[];
  /** GitHub's own address of this installation's settings. */
  settingsUrl: string | null;
}

export interface InstallationsView {
  /** When GitHub was asked; null when it has not answered yet. */
  readAt: number | null;
  /** False when the latest attempt failed and this is an earlier answer. */
  fresh: boolean;
  app: {
    slug: string | null;
    owner: string | null;
    ownerType: "User" | "Organization" | null;
    /** Whether anyone may install it, as asked for when this server created it; null: not known here. */
    createdPublic: boolean | null;
    links: {
      /** Starts an installation on another account. */
      install: string;
      /** Constructed from the owner and the App's name: GitHub does not give this address. */
      settings: { url: string; confirmed: false } | null;
      permissions: { url: string; confirmed: false } | null;
    };
  };
  installations: InstallationView[];
  /** Accepted installations GitHub no longer lists. They are never used. */
  gone: Array<{ id: number; account: string }>;
}

/** Asks GitHub for the installations, at most once a minute unless forced. False when it could not be asked. */
export async function refreshInstallations(core: Core, force = false): Promise<boolean> {
  if (!core.credentials.status().created) return false;
  const now = core.clock.now();
  const cached = core.cloud.installations;
  if (!force && cached && now - cached.at < INSTALLATIONS_CACHE_MS) return true;
  const list = await core.github.listInstallations();
  if (!list.ok) return false;
  const app = await core.github.getApp();
  core.cloud.installations = { at: now, list: list.value, app: app.ok ? app.value : (cached?.app ?? null) };
  reconcileAccepted(core.db, list.value, now);
  core.bus.publish();
  return true;
}

function viewOf(core: Core, installation: InstallationInfo): InstallationView {
  const accepted = getAccepted(core.db, installation.id);
  return {
    id: installation.id,
    account: installation.account,
    accountType: installation.accountType,
    repositorySelection: installation.repositorySelection,
    suspended: installation.suspended,
    inUse: core.credentials.installationId() === installation.id,
    accepted: accepted !== null && accepted.goneAt === null,
    permissions: comparePermissions(installation.permissions, core.cloud.installations?.app?.permissions ?? null, installation.accountType),
    settingsUrl: installation.htmlUrl,
  };
}

export function installationsView(core: Core, fresh = true): InstallationsView {
  const cached = core.cloud.installations;
  const app = cached?.app ?? null;
  const slug = app?.slug || core.credentials.slug();
  const created = core.credentials.created();
  const base = !slug || !app ? null : app.ownerType === "Organization" && app.owner ? `https://github.com/organizations/${app.owner}/settings/apps/${slug}` : `https://github.com/settings/apps/${slug}`;
  const listed = new Set((cached?.list ?? []).map((installation) => installation.id));
  return {
    readAt: cached?.at ?? null,
    fresh: fresh && cached !== null,
    app: {
      slug: slug ?? null,
      owner: app?.owner ?? null,
      ownerType: app?.ownerType ?? null,
      createdPublic: created.public,
      links: {
        install: "/github-app/install",
        settings: base ? { url: base, confirmed: false } : null,
        permissions: base ? { url: `${base}/permissions`, confirmed: false } : null,
      },
    },
    installations: (cached?.list ?? []).map((installation) => viewOf(core, installation)),
    gone: cached ? listAccepted(core.db).filter((entry) => !listed.has(entry.id)).map((entry) => ({ id: entry.id, account: entry.account })) : [],
  };
}

/** Marks an installation GitHub lists as the operator's own. Only then are its repositories asked for. */
export async function acceptInstallation(core: Core, id: number, by: string): Promise<void> {
  if (!(await refreshInstallations(core, true))) throw new AppError(502, "github_unavailable", "GitHub could not be asked for the installations.");
  const installation = core.cloud.installations!.list.find((entry) => entry.id === id);
  if (!installation) throw new AppError(404, "unknown_installation", "GitHub lists no such installation of this App.");
  const now = core.clock.now();
  if (accept(core.db, installation, by, now)) {
    appendCloudEvent(core.db, { at: now, type: "installation_accepted", cause: "operator", by, detail: { installationId: id, account: installation.account, accountType: installation.accountType } });
    core.bus.publish();
  }
}

/** Accepted installations that exist and are not suspended, as last listed. */
export function usableInstallations(core: Core): InstallationInfo[] {
  return (core.cloud.installations?.list ?? []).filter((installation) => {
    const accepted = getAccepted(core.db, installation.id);
    return !installation.suspended && accepted !== null && accepted.goneAt === null;
  });
}

/** The comparison for the installation in use; null until GitHub has been asked. */
export function permissionsInUse(core: Core): PermissionComparison[] | null {
  const inUse = core.credentials.installationId();
  const installation = core.cloud.installations?.list.find((entry) => entry.id === inUse);
  return installation ? viewOf(core, installation).permissions : null;
}

export function installationsSummary(core: Core): { count: number; approvalPending: boolean } {
  const cached = core.cloud.installations;
  if (!cached) return { count: listAccepted(core.db).filter((entry) => entry.goneAt === null).length, approvalPending: false };
  const accepted = cached.list.filter((installation) => getAccepted(core.db, installation.id) !== null);
  return {
    count: cached.list.length,
    approvalPending: accepted.some((installation) => viewOf(core, installation).permissions.some((permission) => permission.status === "approval_pending")),
  };
}
