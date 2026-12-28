/**
 * A first target whose account is not its repository's owner (0.8.1). SIMULATED against the fake GitHub.
 *
 * The state was reported by an operator and has not been seen by us: under 0.6.x the App was replaced by
 * one owned by and installed on an organization, while the connected repository still belonged to a
 * personal account. Migration 9 then took the target's account from the installation and its repository
 * from the settings.
 */
import { Database } from "bun:sqlite";
import { migrate } from "../src/db/schema";
import { createSecretBox } from "../src/github/credentials";
import { FakeGitHub } from "../src/github/fake";
import type { Snapshot } from "../shared/snapshot";
import { ORG_PERMISSIONS } from "./targets-support";
import { createHarness, TEST_PRIVATE_KEY, type Harness, type HarnessOptions } from "./support";

/** The organization the App is installed on, and the person whose repository is still connected. */
export const ORG = "acme";
export const PERSON = "pat";
export const ORG_INSTALLATION = 7;
/** `pat/tools`: connected under 0.6.x, and out of the reach of an App installed on `acme`. */
export const OLD_REPO = { id: 1, fullName: `${PERSON}/tools` };
export const ORG_API = { id: 21, fullName: `${ORG}/api` };
export const ORG_WEB = { id: 22, fullName: `${ORG}/web` };

/** The database as 0.6.1 left it after the App was replaced: migration 8, one App, its installation on the organization. */
export function database061(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys=ON");
  migrate(db, 8);
  db.run("UPDATE settings SET repo_id = ?, repo_full_name = ?, repo_selected_at = 1, repo_selected_by = 'alice'", [OLD_REPO.id, OLD_REPO.fullName]);
  db.run(
    "INSERT INTO github_app (id, app_id, slug, private_key, installation_id, installation_owner, created_at, updated_at) VALUES (1, '42', 'running-man-acme', ?, ?, ?, 1, 1)",
    [createSecretBox("test-secret").seal(TEST_PRIVATE_KEY), ORG_INSTALLATION, ORG]
  );
  db.run("INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by) VALUES (?, ?, 'Organization', 1, 'alice')", [ORG_INSTALLATION, ORG]);
  return db;
}

/** GitHub as it is then: the App is the organization's and reaches the organization's repositories only. */
export function githubOfOrg(options: { orgRunners?: boolean } = {}): FakeGitHub {
  const github = new FakeGitHub();
  const permissions: Record<string, string> = { ...ORG_PERMISSIONS };
  if (options.orgRunners === false) delete permissions.organization_self_hosted_runners;
  github.repos = [
    { ...ORG_API, private: true },
    { ...ORG_WEB, private: true },
    { id: 23, fullName: `${ORG}/site`, private: false },
  ];
  github.installations = [
    {
      id: ORG_INSTALLATION,
      account: ORG,
      accountType: "Organization",
      repositorySelection: "selected",
      permissions,
      suspended: false,
      htmlUrl: `https://github.com/organizations/${ORG}/settings/installations/${ORG_INSTALLATION}`,
    },
  ];
  github.app = { slug: "running-man-acme", owner: ORG, ownerType: "Organization", permissions: { ...permissions } };
  return github;
}

/** This release opened on that database. */
export function mismatched(options: HarnessOptions & { orgRunners?: boolean } = {}): Harness {
  const db = database061();
  migrate(db);
  return createHarness({ ...options, db, github: options.github ?? githubOfOrg(options), connected: false });
}

export const shown = async (h: Harness): Promise<Snapshot> => h.json(h.operator("GET", "/api/state"));
