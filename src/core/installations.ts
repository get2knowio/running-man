/** The installations of the GitHub App: which exist, which the operator accepted, and what each has granted (FR-059 to FR-066). */
import { comparePermissions, type PermissionComparison } from "../../shared/cloud";
import { appendCloudEvent } from "../db/cloud-events";
import { acceptInstallation as accept, getAccepted, listAccepted, reconcileAccepted } from "../db/installations";
import type { InstallationInfo } from "../github/client";
import { AppError, type Core } from "./context";

import { listTargets } from "../db/targets";
import type { AppInfo } from "../github/client";
export const INSTALLATIONS_CACHE_MS = 60_000;

export interface InstallationView {
  id: number;
  account: string;
  accountType: "User" | "Organization" | null;
  repositorySelection: "all" | "selected";
  suspended: boolean;
  inUse: boolean;
  /** Repositories of it are served (0.7.0), the primary one or others. */
  serving: boolean;
  accepted: boolean;
  /** Granted against what this release needs, grouped. */
  permissions: PermissionComparison[];
  /** GitHub's own address of this installation's settings. */
  settingsUrl: string | null;
  /** The stored App it is an installation of (0.7.0). */
  appRef: string | null;
}

/** One stored GitHub App, as Settings lists it. Never its key. */
export interface AppView {
  ref: string;
  slug: string;
  owner: string | null;
  ownerType: "User" | "Organization" | null;
  /** The organization it was registered under when this server created it; '' for a person, null when not known. */
  createdOwner: string | null;
  createdPublic: boolean | null;
  /** The primary repository is reached through it. */
  primary: boolean;
  /** Targets served through it: it cannot be removed while there are any. */
  targets: number;
  installations: number;
  links: { install: string; settings: { url: string; confirmed: false } | null; permissions: { url: string; confirmed: false } | null };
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
  /** Every stored App (0.7.0). `app` above is the primary repository's. */
  apps: AppView[];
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
  // Further Apps (0.7.0), each asked with its own credentials. One that does not answer keeps what it last said, and hides no other.
  const primaryRef = core.credentials.appOf(core.credentials.installationId() ?? -1)?.id ?? core.credentials.apps()[0]?.id;
  const merged: InstallationInfo[] = list.value.map((installation) => ({ ...installation, ...(installation.appRef ?? primaryRef ? { appRef: installation.appRef ?? primaryRef } : {}) }));
  const apps: Record<string, AppInfo> = {};
  if (primaryRef !== undefined && app.ok) apps[primaryRef] = app.value;
  let complete = true;
  for (const stored of core.credentials.apps()) {
    if (stored.id === primaryRef) continue;
    const further = await core.github.listInstallations(stored.id);
    if (further.ok) merged.push(...further.value.map((installation) => ({ ...installation, appRef: stored.id })));
    else {
      complete = false;
      merged.push(...(cached?.list ?? []).filter((installation) => installation.appRef === stored.id));
    }
    const info = await core.github.getApp(stored.id);
    if (info.ok) {
      apps[stored.id] = info.value;
      if (info.value.owner !== stored.owner || info.value.ownerType !== stored.ownerType) core.credentials.noteOwner(stored.id, info.value.owner, info.value.ownerType);
    } else if (cached?.apps?.[stored.id]) apps[stored.id] = cached.apps[stored.id]!;
  }
  if (primaryRef !== undefined && app.ok) core.credentials.noteOwner(primaryRef, app.value.owner, app.value.ownerType);
  core.cloud.installations = { at: now, list: merged, app: app.ok ? app.value : (cached?.app ?? null), apps };
  // "Gone" is said only when every App answered: an App that did not answer has said nothing about its installations.
  if (complete) reconcileAccepted(core.db, merged, now);
  for (const installation of merged) {
    if (installation.appRef !== undefined && getAccepted(core.db, installation.id) !== null && core.credentials.appOf(installation.id)?.id !== installation.appRef) {
      core.db.run("UPDATE github_installations SET app_ref = ? WHERE id = ?", [installation.appRef, installation.id]);
    }
  }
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
    serving: listTargets(core.db).some((target) => target.installationId === installation.id),
    accepted: accepted !== null && accepted.goneAt === null,
    permissions: comparePermissions(
      installation.permissions,
      (installation.appRef !== undefined ? core.cloud.installations?.apps?.[installation.appRef]?.permissions : undefined) ?? core.cloud.installations?.app?.permissions ?? null,
      installation.accountType
    ),
    settingsUrl: installation.htmlUrl,
    appRef: installation.appRef ?? null,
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
    apps: appsView(core),
    installations: (cached?.list ?? []).map((installation) => viewOf(core, installation)),
    gone: cached ? listAccepted(core.db).filter((entry) => !listed.has(entry.id)).map((entry) => ({ id: entry.id, account: entry.account })) : [],
  };
}

/** Every stored App, with what GitHub last said of it. */
export function appsView(core: Core): AppView[] {
  const cached = core.cloud.installations;
  const primary = core.credentials.appOf(core.credentials.installationId() ?? -1)?.id ?? null;
  const targets = listTargets(core.db);
  return core.credentials.apps().map((stored) => {
    const info = cached?.apps?.[stored.id] ?? null;
    const owner = info?.owner ?? stored.owner;
    const ownerType = info?.ownerType ?? stored.ownerType;
    const base = ownerType === "Organization" && owner ? `https://github.com/organizations/${owner}/settings/apps/${stored.slug}` : ownerType ? `https://github.com/settings/apps/${stored.slug}` : null;
    return {
      ref: stored.id,
      slug: stored.slug,
      owner,
      ownerType,
      createdOwner: stored.createdOwner,
      createdPublic: stored.createdPublic,
      primary: stored.id === primary,
      targets: targets.filter((target) => target.appRef === stored.id).length,
      installations: (cached?.list ?? []).filter((installation) => installation.appRef === stored.id).length,
      links: {
        install: `/github-app/install?app=${encodeURIComponent(stored.id)}`,
        settings: base ? { url: base, confirmed: false } : null,
        permissions: base ? { url: `${base}/permissions`, confirmed: false } : null,
      },
    };
  });
}

/** Marks an installation GitHub lists as the operator's own. Only then are its repositories asked for. */
export async function acceptInstallation(core: Core, id: number, by: string): Promise<void> {
  if (!(await refreshInstallations(core, true))) throw new AppError(502, "github_unavailable", "GitHub could not be asked for the installations.");
  const installation = core.cloud.installations!.list.find((entry) => entry.id === id);
  if (!installation) throw new AppError(404, "unknown_installation", "GitHub lists no such installation of this App.");
  const now = core.clock.now();
  // Kept with the App it is an installation of: its tokens are asked for with that App's credentials.
  const record = () => {
    if (installation.appRef !== undefined) core.db.run("UPDATE github_installations SET app_ref = ? WHERE id = ?", [installation.appRef, id]);
  };
  if (accept(core.db, installation, by, now)) {
    record();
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
