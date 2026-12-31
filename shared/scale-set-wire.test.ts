/**
 * Every request as GitHub's Go client sends it, and every answer as its types describe it
 * (`actions/scaleset` at 8acc0ce; the line beside each row is where it was read).
 */
import { describe, expect, test } from "bun:test";
import { INT64_MAX } from "./bigids";
import {
  acknowledgeRequest,
  acquireJobsRequest,
  adminConnectionRequest,
  configUrl,
  createScaleSetRequest,
  createSessionRequest,
  decodeAcquired,
  decodeAdminConnection,
  decodeError,
  decodeJitConfig,
  decodeMessage,
  decodeRegistrationToken,
  decodeRunner,
  decodeRunnerGroups,
  decodeRunnerList,
  decodeScaleSet,
  decodeScaleSetList,
  decodeSession,
  decodeTime,
  deleteScaleSetRequest,
  deleteSessionRequest,
  findRunnerGroupRequest,
  findRunnerRequest,
  findScaleSetRequest,
  generateJitConfigRequest,
  getMessageRequest,
  getRunnerRequest,
  getScaleSetRequest,
  isRateLimitedAnswer,
  isRetryableStatus,
  listRunnerGroupsRequest,
  refreshSessionRequest,
  registrationTokenRequest,
  removeRunnerRequest,
  retryAfterMs,
  retryDelayMs,
  serviceUrl,
  shapeOfBody,
  tokenExpiry,
  userAgent,
  WireError,
  type WireRequest,
} from "./scale-set-wire";

const UA = userAgent({ version: "0.8.3" });
const ORG = { kind: "organization", org: "octo" } as const;
const REPO = { kind: "repository", repoFullName: "mona/tools" } as const;
const CONN = { url: "https://pipelines.example.test/tenant/", token: "ADMIN" };
const QUEUE = { url: "https://broker.example.test/message?sessionId=abc&b=2", token: "QUEUE" };
const SESSION = "0b0f8c9e-3c0e-4a55-9d0f-1c2d3e4f5a6b";
const ADMIN_HEADERS = { "Content-Type": "application/json", Authorization: "Bearer ADMIN", "User-Agent": UA };
const BASE = "https://pipelines.example.test/tenant/_apis";
const V = "api-version=6.0-preview";

describe("identity", () => {
  test("the User-Agent is the JSON object the Go client sends, member for member (client.go:181-193, 326-331)", () => {
    expect(UA).toBe('{"system":"running-man","version":"0.8.3","commit_sha":"","scale_set_id":0,"subsystem":"server","build_version":"","build_commit_sha":"","kind":"scaleset"}');
    expect(userAgent({ version: "1", scaleSetId: 9, subsystem: "spike" })).toContain('"scale_set_id":9,"subsystem":"spike"');
    expect(userAgent({ version: "0.8.3" }, "plain")).toBe("running-man/0.8.3");
  });

  test("the config URL names an organization by one segment and a repository by two (config.go:47-70)", () => {
    expect(configUrl(ORG)).toBe("https://github.com/octo");
    expect(configUrl(REPO)).toBe("https://github.com/mona/tools");
    for (const bad of ["mona", "mona/", "/tools", "a/b/c"]) expect(() => configUrl({ kind: "repository", repoFullName: bad })).toThrow(WireError);
  });
});

describe("requests, exactly", () => {
  const table: Array<[string, WireRequest, Omit<WireRequest, "call" | "shape">]> = [
    [
      "registration token of an organization (client.go:936-985, 1109)",
      registrationTokenRequest(ORG, "INSTALL", UA),
      { method: "POST", url: "https://api.github.com/orgs/octo/actions/runners/registration-token", headers: { "Content-Type": "application/vnd.github.v3+json", Authorization: "Bearer INSTALL", "User-Agent": UA }, body: null },
    ],
    [
      "registration token of a repository (client.go:1117)",
      registrationTokenRequest(REPO, "INSTALL", UA),
      { method: "POST", url: "https://api.github.com/repos/mona/tools/actions/runners/registration-token", headers: { "Content-Type": "application/vnd.github.v3+json", Authorization: "Bearer INSTALL", "User-Agent": UA }, body: null },
    ],
    [
      "the exchange, with the RemoteAuth scheme and Go's trailing newline (client.go:1037-1072)",
      adminConnectionRequest(ORG, "REG", UA),
      { method: "POST", url: "https://api.github.com/actions/runner-registration", headers: { "Content-Type": "application/json", Authorization: "RemoteAuth REG", "User-Agent": UA }, body: '{"url":"https://github.com/octo","runner_event":"register"}\n' },
    ],
    [
      "the exchange for a repository",
      adminConnectionRequest(REPO, "REG", UA),
      { method: "POST", url: "https://api.github.com/actions/runner-registration", headers: { "Content-Type": "application/json", Authorization: "RemoteAuth REG", "User-Agent": UA }, body: '{"url":"https://github.com/mona/tools","runner_event":"register"}\n' },
    ],
    ["runner group by name (client.go:527-531)", findRunnerGroupRequest(CONN, UA, "Running Man"), { method: "GET", url: `${BASE}/runtime/runnergroups/?${V}&groupName=Running+Man`, headers: ADMIN_HEADERS, body: null }],
    ["runner groups (client.go:565-566)", listRunnerGroupsRequest(CONN, UA), { method: "GET", url: `${BASE}/runtime/runnergroups/?${V}`, headers: ADMIN_HEADERS, body: null }],
    ["scale set by name in a group (client.go:432-437)", findScaleSetRequest(CONN, UA, 4, "arm"), { method: "GET", url: `${BASE}/runtime/runnerscalesets?${V}&name=arm&runnerGroupId=4`, headers: ADMIN_HEADERS, body: null }],
    ["scale set by id (client.go:502-504)", getScaleSetRequest(CONN, UA, 12), { method: "GET", url: `${BASE}/runtime/runnerscalesets/12?${V}`, headers: ADMIN_HEADERS, body: null }],
    [
      "create, as Go's encoder writes it: the name as the only label, type System, RunnerSetting, the zero createdOn (client.go:614-626, types.go:81-91)",
      createScaleSetRequest(CONN, UA, { name: "arm", runnerGroupId: 4 }),
      {
        method: "POST",
        url: `${BASE}/runtime/runnerscalesets?${V}`,
        headers: ADMIN_HEADERS,
        body: '{"name":"arm","runnerGroupId":4,"labels":[{"type":"System","name":"arm"}],"RunnerSetting":{"disableUpdate":true},"createdOn":"0001-01-01T00:00:00Z"}',
      },
    ],
    ["delete (client.go:686-689)", deleteScaleSetRequest(CONN, UA, 12), { method: "DELETE", url: `${BASE}/runtime/runnerscalesets/12?${V}`, headers: ADMIN_HEADERS, body: null }],
    [
      "create a session: Go writes the nil session id too (session_client.go:44-53, types.go:125)",
      createSessionRequest(CONN, UA, 12, "running-man-1"),
      { method: "POST", url: `${BASE}/runtime/runnerscalesets/12/sessions?${V}`, headers: ADMIN_HEADERS, body: '{"sessionId":"00000000-0000-0000-0000-000000000000","ownerName":"running-man-1"}' },
    ],
    ["refresh a session: no body (session_client.go:81-95)", refreshSessionRequest(CONN, UA, 12, SESSION), { method: "PATCH", url: `${BASE}/runtime/runnerscalesets/12/sessions/${SESSION}?${V}`, headers: ADMIN_HEADERS, body: null }],
    ["delete a session (session_client.go:74-77)", deleteSessionRequest(CONN, UA, 12, SESSION), { method: "DELETE", url: `${BASE}/runtime/runnerscalesets/12/sessions/${SESSION}?${V}`, headers: ADMIN_HEADERS, body: null }],
    [
      "first poll: the queue URL exactly as given, no lastMessageId (session_client.go:147-166)",
      getMessageRequest(QUEUE, UA, 0, 3),
      { method: "GET", url: QUEUE.url, headers: { Accept: "application/json; api-version=6.0-preview", Authorization: "Bearer QUEUE", "User-Agent": UA, "X-ScaleSetMaxCapacity": "3" }, body: null },
    ],
    [
      "a later poll: lastMessageId added, the query in the order of its names",
      getMessageRequest(QUEUE, UA, 41, 0),
      { method: "GET", url: "https://broker.example.test/message?b=2&lastMessageId=41&sessionId=abc", headers: { Accept: "application/json; api-version=6.0-preview", Authorization: "Bearer QUEUE", "User-Agent": UA, "X-ScaleSetMaxCapacity": "0" }, body: null },
    ],
    [
      "acknowledge: the id on the queue URL's path, its query kept (session_client.go:219-234)",
      acknowledgeRequest(QUEUE, UA, 41),
      { method: "DELETE", url: "https://broker.example.test/message/41?sessionId=abc&b=2", headers: { "Content-Type": "application/json", Authorization: "Bearer QUEUE", "User-Agent": UA }, body: null },
    ],
    [
      "take jobs: the queue token in place of the admin token, ids digit for digit (session_client.go:282-296)",
      acquireJobsRequest(CONN, QUEUE, UA, 12, ["7", INT64_MAX]),
      { method: "POST", url: `${BASE}/runtime/runnerscalesets/12/acquirejobs?${V}`, headers: { ...ADMIN_HEADERS, Authorization: "Bearer QUEUE" }, body: `[7,${INT64_MAX}]` },
    ],
    [
      "one-job configuration (client.go:809-818, types.go:93-96)",
      generateJitConfigRequest(CONN, UA, 12, { name: "rm-a" }),
      { method: "POST", url: `${BASE}/runtime/runnerscalesets/12/generatejitconfig?${V}`, headers: ADMIN_HEADERS, body: '{"name":"rm-a","workFolder":"_work"}' },
    ],
    ["runner by id (client.go:844-848)", getRunnerRequest(CONN, UA, 55), { method: "GET", url: `${BASE}/distributedtask/pools/0/agents/55?${V}`, headers: ADMIN_HEADERS, body: null }],
    ["runner by name (client.go:871-874)", findRunnerRequest(CONN, UA, "rm-a"), { method: "GET", url: `${BASE}/distributedtask/pools/0/agents?agentName=rm-a&${V}`, headers: ADMIN_HEADERS, body: null }],
    ["remove a runner (client.go:910-914)", removeRunnerRequest(CONN, UA, 55), { method: "DELETE", url: `${BASE}/distributedtask/pools/0/agents/55?${V}`, headers: ADMIN_HEADERS, body: null }],
  ];

  test.each(table)("%s", (_, built, expected) => {
    expect({ method: built.method, url: built.url, headers: built.headers, body: built.body }).toEqual(expected);
  });

  test("no shape and no call name holds a value that was passed in", () => {
    for (const [, built] of table) {
      for (const value of ["octo", "mona", "tools", "ADMIN", "QUEUE", "REG", "INSTALL", SESSION, "12", "55", "41", "broker", "pipelines"]) {
        expect(built.shape).not.toContain(value);
        expect(built.call).not.toContain(value);
      }
    }
  });

  test("the plain forms, which only the spike sends (L-03)", () => {
    const plain = userAgent({ version: "0.8.3" }, "plain");
    expect(createScaleSetRequest(CONN, plain, { name: "arm", runnerGroupId: 4 }, "plain").body).toBe('{"name":"arm","runnerGroupId":4,"labels":[{"type":"System","name":"arm"}],"RunnerSetting":{"disableUpdate":true}}');
    expect(createSessionRequest(CONN, plain, 12, "x", "plain").body).toBe('{"ownerName":"x"}');
    expect(adminConnectionRequest(ORG, "REG", plain, undefined, "plain").body).toBe('{"url":"https://github.com/octo","runner_event":"register"}');
  });

  test("the service URL: one slash between base and path, api-version only when absent (client.go:379-423)", () => {
    expect(serviceUrl("https://h.test/t", "/_apis/x")).toBe("https://h.test/t/_apis/x?api-version=6.0-preview");
    expect(serviceUrl("https://h.test/t///", "_apis/x", { "api-version": "7.0" })).toBe("https://h.test/t/_apis/x?api-version=7.0");
  });

  test("another API host is used when given, for a stand-in", () => {
    expect(registrationTokenRequest(ORG, "t", UA, "http://127.0.0.1:9").url).toBe("http://127.0.0.1:9/orgs/octo/actions/runners/registration-token");
    expect(adminConnectionRequest(ORG, "t", UA, "http://127.0.0.1:9").url).toBe("http://127.0.0.1:9/actions/runner-registration");
  });

  test("ids that are not whole numbers are refused before anything is sent", () => {
    expect(() => getMessageRequest(QUEUE, UA, -1, 1)).toThrow(WireError);
    expect(() => getMessageRequest(QUEUE, UA, 0, 1.5)).toThrow(WireError);
    expect(() => acknowledgeRequest(QUEUE, UA, 1.5)).toThrow(WireError);
    expect(() => refreshSessionRequest(CONN, UA, 1, "../../x")).toThrow(WireError);
    expect(() => acquireJobsRequest(CONN, QUEUE, UA, 1, ["-4"])).toThrow();
  });
});

const jwt = (claims: object) => `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const STATS = { totalAvailableJobs: 1, totalAcquiredJobs: 2, totalAssignedJobs: 3, totalRunningJobs: 4, totalRegisteredRunners: 5, totalBusyRunners: 6, totalIdleRunners: 7 };
const READ_STATS = { available: 1, acquired: 2, assigned: 3, running: 4, registered: 5, busy: 6, idle: 7 };
const ABOVE = "9007199254740993";
const JOB = {
  runnerRequestId: `#${ABOVE}#`,
  repositoryName: "tools",
  ownerName: "octo",
  jobId: "b7c1",
  jobWorkflowRef: "octo/tools/.github/workflows/ci.yml@refs/heads/main",
  jobDisplayName: "build",
  workflowRunId: `#${INT64_MAX}#`,
  eventName: "workflow_dispatch",
  requestLabels: ["arm"],
  queueTime: "2026-12-29T10:00:00Z",
  scaleSetAssignTime: "0001-01-01T00:00:00Z",
  runnerAssignTime: "0001-01-01T00:00:00Z",
  finishTime: "0001-01-01T00:00:00Z",
};
/** JSON text with the marked ids written as numbers, as the service writes them. */
const wire = (value: unknown) => JSON.stringify(value).replace(/"#(\d+)#"/g, "$1");
const envelope = (entries: unknown[], extra: object = {}) => JSON.stringify({ messageId: 9, messageType: "RunnerScaleSetJobMessages", body: wire(entries), statistics: STATS, ...extra });

describe("answers", () => {
  test("the exchange: address, token, and the expiry from the token's exp claim (client.go:1031-1035, 1132-1149)", () => {
    expect(decodeAdminConnection(JSON.stringify({ url: "https://p.test/t/", token: jwt({ exp: 1_800_000_000 }) }))).toEqual({ url: "https://p.test/t/", token: jwt({ exp: 1_800_000_000 }), expiresAt: 1_800_000_000_000 });
    expect(tokenExpiry(jwt({ exp: 12.5 }))).toBe(12_500);
    for (const bad of ["abc", "a.b", jwt({}), jwt({ exp: "soon" }), `x.${Buffer.from("[1]").toString("base64url")}.y`]) expect(() => tokenExpiry(bad)).toThrow(WireError);
    for (const bad of ['{"url":"https://p.test"}', `{"token":"${jwt({ exp: 1 })}"}`, "null", "[]"]) expect(() => decodeAdminConnection(bad)).toThrow(WireError);
    expect(decodeRegistrationToken('{"token":"REG","expires_at":"2026-12-29T11:00:00Z"}')).toEqual({ token: "REG" });
    expect(() => decodeRegistrationToken("{}")).toThrow(WireError);
  });

  test("a scale set (types.go:81-91); JSON null is none (client.go:519-523)", () => {
    const body = JSON.stringify({ id: 12, name: "arm", runnerGroupId: 4, runnerGroupName: "Running Man", labels: [{ type: "System", name: "arm" }], RunnerSetting: { disableUpdate: true }, createdOn: "2026-12-29T10:00:00Z", runnerJitConfigUrl: "https://p.test/x", statistics: STATS });
    expect(decodeScaleSet(body)).toEqual({ id: 12, name: "arm", runnerGroupId: 4, runnerGroupName: "Running Man", labels: ["arm"], disableUpdate: true, createdOn: "2026-12-29T10:00:00Z" });
    expect(decodeScaleSet("null")).toBeNull();
    // A member written with a small letter, and the zero time, are read too.
    expect(decodeScaleSet('{"id":1,"name":"a","runnerGroupId":1,"runnerSetting":{"disableUpdate":true},"createdOn":"0001-01-01T00:00:00Z"}')).toMatchObject({ disableUpdate: true, createdOn: null, labels: [], runnerGroupName: null });
    expect(decodeScaleSetList(`{"count":1,"value":[${body}]}`)).toHaveLength(1);
    expect(decodeScaleSetList('{"count":0,"value":[]}')).toEqual([]);
    for (const bad of ['{"name":"a","runnerGroupId":1}', '{"id":"1","name":"a","runnerGroupId":1}', "[]", "x"]) expect(() => decodeScaleSet(bad)).toThrow(WireError);
    expect(() => decodeScaleSetList('{"count":0}')).toThrow(WireError);
  });

  test("runner groups (types.go:69-79)", () => {
    expect(decodeRunnerGroups('{"count":2,"value":[{"id":1,"name":"Default","size":0,"isDefaultGroup":true},{"id":4,"name":"Running Man","size":2,"isDefaultGroup":false}]}')).toEqual([
      { id: 1, name: "Default", isDefault: true },
      { id: 4, name: "Running Man", isDefault: false },
    ]);
  });

  test("a session (types.go:124-131); its statistics may be absent", () => {
    const body = { sessionId: SESSION, ownerName: "running-man-1", runnerScaleSet: { id: 12, name: "arm" }, messageQueueUrl: "https://b.test/m", messageQueueAccessToken: "QUEUE", statistics: STATS };
    expect(decodeSession(JSON.stringify(body))).toEqual({ sessionId: SESSION, ownerName: "running-man-1", queue: { url: "https://b.test/m", token: "QUEUE" }, statistics: READ_STATS });
    expect(decodeSession(JSON.stringify({ ...body, statistics: undefined })).statistics).toBeNull();
    for (const missing of ["sessionId", "messageQueueUrl", "messageQueueAccessToken"]) expect(() => decodeSession(JSON.stringify({ ...body, [missing]: "" }))).toThrow(WireError);
  });

  test("a message: the envelope, its string body, the four job messages, ids kept exactly (types.go:14-62, 98-103; client.go:706-772)", () => {
    const message = decodeMessage(
      envelope([
        { messageType: "JobAvailable", acquireJobUrl: "https://p.test/acquire", ...JOB },
        { messageType: "JobAssigned", ...JOB, scaleSetAssignTime: "2026-12-29T10:00:05Z" },
        { messageType: "JobStarted", runnerId: 55, runnerName: "rm-a", ...JOB, runnerAssignTime: "2026-12-29T10:00:09Z" },
        { messageType: "JobCompleted", result: "succeeded", runnerId: 55, runnerName: "rm-a", ...JOB, finishTime: "2026-12-29T10:03:09.5Z" },
      ])
    );
    expect(message.messageId).toBe(9);
    expect(message.statistics).toEqual(READ_STATS);
    expect(message.skipped).toBe(0);
    expect(message.jobs.map((job) => job.type)).toEqual(["available", "assigned", "started", "completed"]);
    const base = { requestId: ABOVE, runId: INT64_MAX, ownerName: "octo", repositoryName: "tools", jobId: "b7c1", workflowRef: JOB.jobWorkflowRef, displayName: "build", eventName: "workflow_dispatch", requestLabels: ["arm"], queuedAt: Date.parse("2026-12-29T10:00:00Z") };
    expect(message.jobs[0]).toEqual({ ...base, type: "available", assignedAt: null, runnerAssignedAt: null, finishedAt: null });
    expect(message.jobs[1]).toMatchObject({ type: "assigned", assignedAt: Date.parse("2026-12-29T10:00:05Z") });
    expect(message.jobs[2]).toMatchObject({ type: "started", runnerId: 55, runnerName: "rm-a", runnerAssignedAt: Date.parse("2026-12-29T10:00:09Z") });
    expect(message.jobs[3]).toMatchObject({ type: "completed", result: "succeeded", runnerId: 55, finishedAt: Date.parse("2026-12-29T10:03:09.5Z") });
  });

  test("a job assigned directly and taken back: a request id of 0 is kept as it is, and a completion that names no runner is read (README.md:114-118; research.md R21)", () => {
    const message = decodeMessage(
      envelope([
        { messageType: "JobAssigned", ...JOB, runnerRequestId: 0, scaleSetAssignTime: "2026-12-29T10:00:05Z" },
        { messageType: "JobCompleted", result: "canceled", runnerId: 0, runnerName: "", ...JOB, runnerRequestId: 0, finishTime: "2026-12-29T10:05:05Z" },
        { messageType: "JobCompleted", result: "canceled", ...JOB, runnerRequestId: 0 },
      ])
    );
    expect(message.skipped).toBe(0);
    expect(message.jobs.map((job) => [job.type, job.requestId])).toEqual([["assigned", "0"], ["completed", "0"], ["completed", "0"]]);
    expect(message.jobs[1]).toMatchObject({ type: "completed", result: "canceled", runnerId: 0, runnerName: "", finishedAt: Date.parse("2026-12-29T10:05:05Z") });
    // A completion without the runner's members at all reads the same way.
    expect(message.jobs[2]).toMatchObject({ type: "completed", result: "canceled", runnerId: 0, runnerName: "" });
  });

  test("an entry of an unknown type is skipped and counted; an empty body and absent statistics are read", () => {
    const message = decodeMessage(envelope([{ messageType: "JobReassigned", ...JOB }, { messageType: "JobAvailable", ...JOB }, 5, null]));
    expect(message.jobs).toHaveLength(1);
    expect(message.skipped).toBe(3);
    expect(decodeMessage(JSON.stringify({ messageId: 1, messageType: "RunnerScaleSetJobMessages", body: "", statistics: null }))).toEqual({ messageId: 1, statistics: null, jobs: [], skipped: 0 });
  });

  test("an envelope of another type is refused, and so is a body that is not a list or an id that cannot be kept", () => {
    expect(() => decodeMessage(envelope([], { messageType: "RunnerScaleSetSettings" }))).toThrow(WireError);
    expect(() => decodeMessage(envelope([], { messageId: "9" }))).toThrow(WireError);
    expect(() => decodeMessage(JSON.stringify({ messageId: 1, messageType: "RunnerScaleSetJobMessages", body: '{"a":1}' }))).toThrow(WireError);
    expect(() => decodeMessage(JSON.stringify({ messageId: 1, messageType: "RunnerScaleSetJobMessages", body: '[{"messageType":"JobAvailable","runnerRequestId":-1}]' }))).toThrow(WireError);
    expect(() => decodeMessage(JSON.stringify({ messageId: 1, messageType: "RunnerScaleSetJobMessages", body: '[{"messageType":"JobAvailable"}]' }))).toThrow(WireError);
  });

  test("the field names REPORTED from the full live run of 2026-12-30 are the ones read, and any of them may be absent", () => {
    // As reported: these fourteen in all three messages; runnerId and runnerName in JobStarted and JobCompleted as well.
    const reported = {
      repositoryName: "tools", ownerName: "octo", jobWorkflowRef: "octo/tools/.github/workflows/ci.yml@refs/heads/main", requestLabels: ["running-man-linux-arm64"],
      scaleSetAssignTime: "2026-12-30T02:52:34Z", jobId: "0d9f7a52-6c1e-4b8a-9f0e-5a2b7c3d4e6f", runnerAssignTime: "2026-12-30T02:52:44Z", finishTime: "2026-12-30T02:52:44Z",
      jobDisplayName: "build", workflowRunId: 21000000001, eventName: "workflow_dispatch", queueTime: "2026-12-30T02:52:30Z", runnerRequestId: 0,
    };
    const full = decodeMessage(envelope([{ messageType: "JobAssigned", ...reported }, { messageType: "JobStarted", ...reported, runnerId: 9001, runnerName: "rm-1" }, { messageType: "JobCompleted", ...reported, runnerId: 9001, runnerName: "rm-1", result: "succeeded" }]));
    expect(full.jobs.map((job) => job.type)).toEqual(["assigned", "started", "completed"]);
    for (const job of full.jobs) {
      expect(job).toMatchObject({ requestId: "0", ownerName: "octo", repositoryName: "tools", jobId: reported.jobId, workflowRef: reported.jobWorkflowRef, displayName: "build", runId: "21000000001", eventName: "workflow_dispatch", requestLabels: ["running-man-linux-arm64"] });
      expect([job.queuedAt, job.assignedAt, job.runnerAssignedAt, job.finishedAt]).toEqual([Date.parse(reported.queueTime), Date.parse(reported.scaleSetAssignTime), Date.parse(reported.runnerAssignTime), Date.parse(reported.finishTime)]);
    }
    expect(full.jobs[1]).toMatchObject({ runnerId: 9001, runnerName: "rm-1" });
    expect(full.jobs[2]).toMatchObject({ runnerId: 9001, runnerName: "rm-1", result: "succeeded" });

    // Each name left out in turn, and all of them at once: nothing is refused, and what is missing reads as empty, null or 0.
    for (const type of ["JobAssigned", "JobStarted", "JobCompleted"]) {
      for (const name of Object.keys(reported)) {
        const { [name as keyof typeof reported]: _left, ...rest } = reported;
        expect(decodeMessage(envelope([{ messageType: type, ...rest }])).jobs).toHaveLength(1);
      }
      const [bare] = decodeMessage(envelope([{ messageType: type }])).jobs;
      expect(bare).toMatchObject({ requestId: "0", ownerName: "", repositoryName: "", jobId: "", workflowRef: "", displayName: "", runId: "0", eventName: "", requestLabels: [], queuedAt: null, assignedAt: null, runnerAssignedAt: null, finishedAt: null });
      if (type !== "JobAssigned") expect(bare).toMatchObject({ runnerId: 0, runnerName: "" });
    }
    // A name the report did not give is ignored, not refused.
    expect(decodeMessage(envelope([{ messageType: "JobAssigned", ...reported, somethingNew: { a: 1 } }])).jobs).toHaveLength(1);
  });

  test("a byte order mark before any body is skipped (client.go:1128-1130)", () => {
    expect(decodeMessage(`\uFEFF${envelope([{ messageType: "JobAvailable", ...JOB }])}`).jobs[0]!.requestId).toBe(ABOVE);
    expect(decodeScaleSet('\uFEFF{"id":1,"name":"a","runnerGroupId":1}')!.id).toBe(1);
    expect(decodeScaleSet("\uFEFFnull")).toBeNull();
    expect(decodeError('\uFEFF{"typeName":"X","message":"m"}', null)).toEqual({ typeName: "X", message: "m", known: null });
  });

  test("taken jobs, the configuration, a runner (types.go:119-122, 143-161)", () => {
    expect(decodeAcquired(`{"count":2,"value":[${ABOVE},7]}`)).toEqual([ABOVE, "7"]);
    expect(decodeAcquired('{"count":0,"value":[]}')).toEqual([]);
    expect(decodeAcquired('{"count":0,"value":null}')).toEqual([]);
    expect(() => decodeAcquired('{"value":["a"]}')).toThrow(WireError);
    expect(decodeJitConfig('{"runner":{"id":55,"name":"rm-a","runnerScaleSetId":12},"encodedJITConfig":"Q09ORklH"}')).toEqual({ runner: { id: 55, name: "rm-a", scaleSetId: 12 }, encodedJitConfig: "Q09ORklH" });
    expect(() => decodeJitConfig('{"runner":null,"encodedJITConfig":"Q09ORklH"}')).toThrow(WireError);
    expect(() => decodeJitConfig('{"runner":{"id":55}}')).toThrow(WireError);
    expect(decodeRunner('{"id":55,"name":"rm-a","runnerScaleSetId":12}')).toEqual({ id: 55, name: "rm-a", scaleSetId: 12 });
    expect(decodeRunner("null")).toBeNull();
    expect(decodeRunnerList('{"count":1,"value":[{"id":55,"name":"rm-a","runnerScaleSetId":12}]}')).toHaveLength(1);
  });

  test("no decoding error repeats what was in the body", () => {
    const secret = "S3CRET-VALUE-IN-BODY";
    const bodies = [`{"token":"${secret}"`, `{"url":"${secret}","token":"${secret}"}`, `{"runner":{"id":"${secret}"},"encodedJITConfig":"${secret}"}`, `{"sessionId":"","messageQueueAccessToken":"${secret}"}`];
    for (const decode of [decodeAdminConnection, decodeJitConfig, decodeSession, decodeMessage, decodeScaleSet, decodeAcquired, decodeRegistrationToken]) {
      for (const body of bodies) {
        try {
          decode(body);
        } catch (error) {
          expect(error).toBeInstanceOf(WireError);
          expect((error as Error).message).not.toContain(secret);
        }
      }
    }
  });

  test("times: RFC 3339, and Go's zero time is none", () => {
    expect(decodeTime("2026-12-29T10:00:00Z")).toBe(Date.UTC(2026, 11, 29, 10));
    expect(decodeTime("0001-01-01T00:00:00Z")).toBeNull();
    expect(decodeTime("soon")).toBeNull();
    expect(decodeTime(5)).toBeNull();
  });
});

describe("refusals", () => {
  test("the three known type names, found by substring (errors.go:304-310)", () => {
    expect(decodeError('{"typeName":"GitHub.Actions.AgentExistsException, Server","message":"exists"}', "application/json")).toEqual({ typeName: "GitHub.Actions.AgentExistsException, Server", message: "exists", known: "runner_exists" });
    expect(decodeError('{"typeName":"AgentNotFoundException"}', null).known).toBe("runner_not_found");
    expect(decodeError('{"typeName":"JobStillRunningException","message":"busy"}', null).known).toBe("job_still_running");
    expect(decodeError('{"message":"no"}', null)).toEqual({ typeName: "", message: "no", known: null });
  });

  test("plain text is the message only when the answer says it is text (errors.go:296-300)", () => {
    expect(decodeError("gone away", "text/plain; charset=utf-8")).toEqual({ typeName: "", message: "gone away", known: null });
    expect(decodeError("<html>", "text/html")).toEqual({ typeName: "", message: "", known: null });
    expect(decodeError("", null)).toEqual({ typeName: "", message: "", known: null });
  });

  test("what is a rate limit (errors.go:152-165)", () => {
    const h = (entries: Record<string, string>) => new Headers(entries);
    expect(isRateLimitedAnswer(429, h({}), "")).toBe(true);
    expect(isRateLimitedAnswer(403, h({ "Retry-After": "30" }), "")).toBe(true);
    expect(isRateLimitedAnswer(403, h({ "X-RateLimit-Remaining": "0" }), "")).toBe(true);
    expect(isRateLimitedAnswer(403, h({}), "You have exceeded a secondary rate limit.")).toBe(true);
    expect(isRateLimitedAnswer(403, h({ "X-RateLimit-Remaining": "12" }), "Resource not accessible by integration")).toBe(false);
    expect(isRateLimitedAnswer(401, h({ "Retry-After": "30" }), "")).toBe(false);
    expect(retryAfterMs(h({ "Retry-After": "30" }))).toBe(30_000);
    expect(retryAfterMs(h({ "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }))).toBeNull();
    expect(retryAfterMs(h({}))).toBeNull();
  });

  test("what is tried again, and after how long (http_client.go:254-256, 304-374)", () => {
    expect([0, 429, 500, 502, 503].every(isRetryableStatus)).toBe(true);
    expect([200, 400, 401, 403, 404, 409, 501].some(isRetryableStatus)).toBe(false);
    expect(retryDelayMs(0, 0)).toBe(1000);
    expect(retryDelayMs(0, 0.999)).toBe(1500);
    expect(retryDelayMs(2, 0)).toBe(4000);
    expect(retryDelayMs(4, 0)).toBe(16_000);
    expect(retryDelayMs(4, 0.5)).toBe(20_000);
    expect(retryDelayMs(5, 0)).toBe(30_000);
    expect(retryDelayMs(9, 0.5)).toBe(30_000);
  });
});

describe("shapes", () => {
  test("a shape names members and types and holds no value", () => {
    const body = envelope([{ messageType: "JobAvailable", ...JOB }]);
    const shape = JSON.stringify(shapeOfBody(body));
    for (const value of ["octo", "tools", "b7c1", ABOVE, INT64_MAX, "workflow_dispatch", "2026-12-29"]) expect(shape).not.toContain(value);
    expect(shapeOfBody(body)).toMatchObject({
      messageId: "integer (1 digits)",
      messageType: "string (25)",
      body: { "string holding JSON": ["1 × ", { runnerRequestId: "digits (16)", workflowRunId: "digits (19)", requestLabels: ["1 × ", "string (3)"], ownerName: "string (4)" }] },
      statistics: { totalAvailableJobs: "integer (1 digits)" },
    });
    expect(shapeOfBody("")).toBe("empty");
    expect(shapeOfBody("<html>secret</html>")).toBe("not JSON (19 characters)");
    expect(shapeOfBody('{"a":[],"b":null,"c":true,"d":1.5}')).toEqual({ a: "[] (empty)", b: "null", c: "boolean", d: "number" });
  });
});
