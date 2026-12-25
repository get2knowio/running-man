/** The dashboard snapshot (data-model.md). Types only; contains no secrets. */
import type { CheckResult, Facts, Reason } from "./verification";

export type RunnerState = "requested" | "verifying" | "starting" | "waiting" | "busy" | "finished" | "failed";

export interface RunnerView {
  id: string;
  name: string;
  state: RunnerState;
  stateReason: string | null;
  contactLost: boolean;
  hostId: string;
  hostName: string;
  repoFullName: string;
  labels: string[];
  runnerOs: string;
  runnerArch: string;
  executionMethod: string;
  imageRef: string;
  imageId: string | null;
  imageDigest: string | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  stopRequestedAt: number | null;
  containerRemoved: boolean | null;
  registrationRetired: boolean | null;
  job: { runId: number; jobId: number | null; url: string | null; conclusion: string | null } | null;
}

export interface HostView {
  id: string;
  displayName: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  pairedAt: number;
  lastSeenAt: number | null;
  inContact: boolean;
}

export interface Snapshot {
  operator: string;
  github: {
    appCreated: boolean;
    connected: boolean;
    owner: string | null;
    /** null until a repository is selected and has been checked. */
    accessOk: boolean | null;
    missing: string[];
  };
  repo: { id: number; fullName: string } | null;
  settings: { deploymentLabel: string; runnerImage: string };
  host: HostView | null;
  activeRunner: RunnerView | null;
  recentRunners: RunnerView[];
}

export interface RunnerEventView {
  id: number;
  at: number;
  type: string;
  detail: Record<string, unknown>;
}

export interface RunnerRecord {
  runner: RunnerView;
  verification: { facts: Facts; verdict: { pass: boolean; checks: CheckResult[]; reasons: Reason[] } } | null;
  githubRunnerId: number | null;
  events: RunnerEventView[];
}

export interface PairingOffer {
  command: string;
  token: string;
  expiresAt: number;
}
