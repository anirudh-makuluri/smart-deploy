import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli, type CliIo } from "../../../packages/cli/src/cli";
import { writeCliToken } from "../../../packages/cli/src/auth";
import { writeProjectState } from "../../../packages/cli/src/state";

type Recorded = { url: string; method: string; authorization: string | null; body: unknown };
type Route = (request: Recorded) => { status: number; body: unknown } | null;
type Harness = { io: CliIo; stdout: string[]; stderr: string[]; ask: ReturnType<typeof vi.fn> };

const STORED_TOKEN = "sd_cli_stored";
const ENVIRONMENT_TOKEN = "sd_cli_environment";
const directories: string[] = [];
let requests: Recorded[] = [];

async function temporaryDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "smart-deploy-cli-run-"));
	directories.push(directory);
	return directory;
}

function harness(rootDirectory: string, overrides: Partial<CliIo> = {}): Harness {
	const stdout: string[] = [];
	const stderr: string[] = [];
	let clock = 0;
	const ask = vi.fn(async (_question: string, defaultValue: string) => defaultValue);
	const io: CliIo = {
		cwd: rootDirectory,
		interactive: false,
		stdout: (text) => stdout.push(text),
		stderr: (text) => stderr.push(text),
		readStdin: async () => "",
		ask,
		readGitContext: () => ({ rootDirectory, repoUrl: "https://github.com/acme/storefront", branch: "main", commitSha: "abc123", isWorkingTreeClean: true }),
		sleep: async (milliseconds) => {
			clock += milliseconds;
		},
		now: () => clock,
		...overrides,
	};
	return { io, stdout, stderr, ask };
}

function respondWith(...routes: Route[]): void {
	vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		const request: Recorded = {
			url: String(input),
			method: init.method ?? "GET",
			authorization: headers.get("authorization"),
			body: typeof init.body === "string" ? JSON.parse(init.body) as unknown : null,
		};
		requests.push(request);
		for (const route of routes) {
			const response = route(request);
			if (response?.body instanceof ReadableStream) return new Response(response.body, { status: response.status, headers: { "Content-Type": "text/event-stream" } });
			if (response) return new Response(JSON.stringify(response.body), { status: response.status, headers: { "Content-Type": "application/json" } });
		}
		throw new Error(`Unexpected request ${request.method} ${request.url}`);
	}));
}

function graphqlOperation(name: string, data: unknown): Route {
	return (request) => {
		const query = (request.body as { query: string } | null)?.query ?? "";
		return request.url.endsWith("/api/graphql") && query.includes(name) ? { status: 200, body: { data } } : null;
	};
}

function path(method: string, suffix: string, status: number, body: unknown): Route {
	return (request) => request.method === method && new URL(request.url).pathname === suffix ? { status, body } : null;
}

function sequence(method: string, suffix: string, bodies: unknown[]): Route {
	let index = 0;
	return (request) => {
		if (request.method !== method || new URL(request.url).pathname !== suffix) return null;
		const body = bodies[Math.min(index, bodies.length - 1)];
		index += 1;
		return { status: 200, body };
	};
}

const deploymentRecord = {
	id: "dep-1", repoName: "storefront", repoUrl: "https://github.com/acme/storefront", branch: "main", serviceName: "web",
	commitSha: "abc123", status: "running", scanResults: { deploy_units: [] },
};

async function selectedProjectDirectory(): Promise<string> {
	const root = await temporaryDirectory();
	await writeProjectState(root, { version: 1, repoUrl: "https://github.com/acme/storefront", branch: "main", serviceName: "web" });
	return root;
}

function lastJson(lines: string[]): { ok: boolean; data: Record<string, unknown>; error: { code: string; message: string } } {
	expect(lines).toHaveLength(1);
	return JSON.parse(lines[0]) as { ok: boolean; data: Record<string, unknown>; error: { code: string; message: string } };
}

beforeEach(async () => {
	requests = [];
	vi.stubEnv("SMART_DEPLOY_CONFIG_DIR", await temporaryDirectory());
	vi.stubEnv("SMART_DEPLOY_API_URL", "https://platform.test");
	vi.stubEnv("SMART_DEPLOY_TOKEN", "");
	await writeCliToken(STORED_TOKEN);
});

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("Smart Deploy CLI init", () => {
	it("uses detected defaults without prompting when there is no terminal", async () => {
		const root = await temporaryDirectory();
		const run = harness(root);

		const exit = await runCli(["init", "--json"], run.io);

		expect(exit).toBe(0);
		expect(run.ask).not.toHaveBeenCalled();
		const output = lastJson(run.stdout);
		expect(output.ok).toBe(true);
		expect(output.data).toMatchObject({ repoUrl: "https://github.com/acme/storefront", branch: "main", serviceName: null, workingTreeClean: true });
		expect(JSON.parse(await readFile(join(root, ".smartdeploy", "state.json"), "utf8"))).toMatchObject({ branch: "main" });
	});

	it("prompts at an interactive terminal unless --yes is passed", async () => {
		const root = await temporaryDirectory();
		const prompted = harness(root, { interactive: true });
		await runCli(["init"], prompted.io);
		expect(prompted.ask).toHaveBeenCalledTimes(2);
		expect(prompted.stdout[0]).toContain("Saved Smart Deploy project selection");

		const unattended = harness(root, { interactive: true });
		expect(await runCli(["init", "--yes", "--service", "web"], unattended.io)).toBe(0);
		expect(unattended.ask).not.toHaveBeenCalled();
		expect(unattended.stdout).toContain("Service: web");
	});

	it("reports a missing Git checkout as not configured", async () => {
		const run = harness(await temporaryDirectory(), { readGitContext: () => { throw new Error("Smart Deploy must run inside a Git repository with an origin remote."); } });

		expect(await runCli(["init", "--json"], run.io)).toBe(4);
		expect(lastJson(run.stdout).error).toEqual({ code: "not_configured", message: "Smart Deploy must run inside a Git repository with an origin remote." });
	});
});

describe("Smart Deploy CLI output and errors", () => {
	it("prints a JSON error with a stable code when no project is selected", async () => {
		const run = harness(await temporaryDirectory());

		expect(await runCli(["status", "--json"], run.io)).toBe(4);
		const output = lastJson(run.stdout);
		expect(output.ok).toBe(false);
		expect(output.error.code).toBe("not_configured");
	});

	it("exits 2 for an unknown command and writes the message to stderr in human mode", async () => {
		const run = harness(await temporaryDirectory());

		expect(await runCli(["launch"], run.io)).toBe(2);
		expect(run.stdout).toEqual([]);
		expect(run.stderr[0]).toContain("Unknown command: launch");
	});

	it("maps a platform 401 to the auth exit code", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(path("POST", "/api/graphql", 401, { error: "Unauthorized" }));

		expect(await runCli(["status", "--json"], run.io)).toBe(3);
		expect(lastJson(run.stdout).error).toEqual({ code: "auth", message: "Unauthorized" });
	});

	it("shows per-command help as text or structured JSON", async () => {
		const text = harness(await temporaryDirectory());
		expect(await runCli(["deploy", "--help"], text.io)).toBe(0);
		expect(text.stdout.join("\n")).toContain("--wait");

		const structured = harness(await temporaryDirectory());
		expect(await runCli(["help", "env", "--json"], structured.io)).toBe(0);
		const output = lastJson(structured.stdout);
		expect((output.data.commands as Array<{ command: string }>).map((entry) => entry.command)).toEqual(["env"]);
		expect(output.data.exitCodes).toMatchObject({ usage: 2, auth: 3, deploy_failed: 6, timeout: 7 });

		const unknown = harness(await temporaryDirectory());
		expect(await runCli(["help", "launch"], unknown.io)).toBe(2);
	});
});

describe("Smart Deploy CLI authentication", () => {
	it("prefers SMART_DEPLOY_TOKEN over the stored login", async () => {
		vi.stubEnv("SMART_DEPLOY_TOKEN", ENVIRONMENT_TOKEN);
		const run = harness(await selectedProjectDirectory());
		respondWith(graphqlOperation("CliDeployments", { repoDeployments: [deploymentRecord] }));

		expect(await runCli(["status", "--json"], run.io)).toBe(0);
		expect(requests[0].authorization).toBe(`Bearer ${ENVIRONMENT_TOKEN}`);
		expect(lastJson(run.stdout).data).toMatchObject({ serviceName: "web" });
	});

	it("falls back to the stored login and rejects a token that is not a CLI token", async () => {
		const stored = harness(await selectedProjectDirectory());
		respondWith(graphqlOperation("CliDeployments", { repoDeployments: [deploymentRecord] }));
		expect(await runCli(["status", "--json"], stored.io)).toBe(0);
		expect(requests[0].authorization).toBe(`Bearer ${STORED_TOKEN}`);

		vi.stubEnv("SMART_DEPLOY_TOKEN", "ghp_not_a_cli_token");
		const rejected = harness(await selectedProjectDirectory());
		expect(await runCli(["status", "--json"], rejected.io)).toBe(3);
		expect(lastJson(rejected.stdout).error.message).toContain("SMART_DEPLOY_TOKEN must be a Smart Deploy CLI token");
	});
});

describe("Smart Deploy CLI environment variables", () => {
	it("reads a secret from stdin without a trailing newline", async () => {
		const run = harness(await selectedProjectDirectory(), { readStdin: async () => "s3cret value\n" });
		respondWith(
			path("GET", "/api/deployments/env-secrets", 200, { entries: [{ name: "EXISTING", value: "x" }] }),
			path("PUT", "/api/deployments/env-secrets", 200, { secretsArn: "arn:secret", entryCount: 2 }),
		);

		expect(await runCli(["env", "set", "API_KEY", "--value-stdin", "--json"], run.io)).toBe(0);
		const put = requests.find((request) => request.method === "PUT");
		expect(put?.body).toMatchObject({ entries: [{ name: "EXISTING", value: "x" }, { name: "API_KEY", value: "s3cret value" }] });
		expect(lastJson(run.stdout).data).toEqual({ entryCount: 2, names: ["EXISTING", "API_KEY"] });
	});

	it("refuses a value given both as an argument and on stdin before calling the platform", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith();

		expect(await runCli(["env", "set", "API_KEY", "inline", "--value-stdin"], run.io)).toBe(2);
		expect(requests).toEqual([]);
	});

	it("lists variable names only", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(path("GET", "/api/deployments/env-secrets", 200, { entries: [{ name: "API_KEY", value: "hidden" }] }));

		expect(await runCli(["env", "list", "--json"], run.io)).toBe(0);
		expect(run.stdout[0]).not.toContain("hidden");
		expect(lastJson(run.stdout).data).toEqual({ names: ["API_KEY"] });
	});
});

describe("Smart Deploy CLI deploy --wait", () => {
	const queued = path("POST", "/api/cli/deployments/queue", 202, { runId: "run-1", status: "queued" });
	const deployments = graphqlOperation("CliDeployments", { repoDeployments: [deploymentRecord] });

	it.each([
		["--tiemout", "1"],
		["--tiemout=1"],
		["--branch", "other-branch"],
		["--follow"],
	])("rejects unsupported options before queuing: %s", async (...options) => {
		const run = harness(await selectedProjectDirectory());
		respondWith(deployments, queued);

		expect(await runCli(["deploy", ...options, "--json"], run.io)).toBe(2);
		expect(lastJson(run.stdout).error.code).toBe("usage");
		expect(requests).toEqual([]);
	});

	it("returns the run ID immediately without --wait", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(deployments, queued);

		expect(await runCli(["deploy"], run.io)).toBe(0);
		expect(run.stdout).toEqual(["Deployment queued: run-1"]);
	});

	it("streams new log lines to stderr and exits 0 when the run succeeds", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(
			deployments,
			queued,
			sequence("GET", "/api/deployment-runs/run-1/logs", [
				{ steps: [{ label: "Build", logs: ["one"], status: "in_progress" }], completed: false },
				{ steps: [{ label: "Build", logs: ["one", "two"], status: "success" }], completed: true },
			]),
			graphqlOperation("CliDeploymentHistory", { deploymentHistory: { history: [{ id: "run-1", commitSha: "abc123", success: true, timestamp: "t" }] } }),
		);

		expect(await runCli(["deploy", "--wait", "--json"], run.io)).toBe(0);
		expect(run.stderr).toEqual(["Deployment queued: run-1", "[Build] one", "[Build] two"]);
		expect(lastJson(run.stdout)).toEqual({ ok: true, data: { runId: "run-1", status: "succeeded", completed: true, steps: [{ label: "Build", status: "success" }] } });
	});

	it("exits 6 with the run data when the deployment fails", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(
			deployments,
			queued,
			sequence("GET", "/api/deployment-runs/run-1/logs", [{ steps: [{ label: "Build", logs: ["boom"], status: "error" }], completed: true }]),
			graphqlOperation("CliDeploymentHistory", { deploymentHistory: { history: [{ id: "run-1", commitSha: "abc123", success: false, timestamp: "t" }] } }),
		);

		expect(await runCli(["deploy", "--wait", "--json"], run.io)).toBe(6);
		const output = lastJson(run.stdout);
		expect(output.ok).toBe(false);
		expect(output.data).toMatchObject({ runId: "run-1", status: "failed" });
		expect(output.error.code).toBe("deploy_failed");
	});

	it("exits 7 when the run outlasts --timeout and leaves it running", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith(
			deployments,
			queued,
			sequence("GET", "/api/deployment-runs/run-1/logs", [{ steps: [{ label: "Build", logs: [], status: "in_progress" }], completed: false }]),
		);

		expect(await runCli(["deploy", "--wait", "--timeout", "3", "--json"], run.io)).toBe(7);
		const output = lastJson(run.stdout);
		expect(output.data).toMatchObject({ runId: "run-1", status: "running", completed: false });
		expect(output.error.code).toBe("timeout");
		expect(requests.filter((request) => request.url.includes("/logs"))).toHaveLength(3);
	});

	it("rejects an invalid --timeout before queuing anything", async () => {
		const run = harness(await selectedProjectDirectory());
		respondWith();

		expect(await runCli(["deploy", "--wait", "--timeout", "soon"], run.io)).toBe(2);
		expect(requests).toEqual([]);
	});
});

describe("Smart Deploy CLI analysis streams", () => {
	it.each(["\n", "\r\n"])("reads %j event separators split across chunks and persists the plan", async (newline) => {
		const run = harness(await selectedProjectDirectory());
		const scanResults = { response_id: "scan-1", deploy_units: [] };
		const stream = [
			"event: progress", 'data: {"message":"Analyzing"}', "",
			"event: complete", `data: ${JSON.stringify(scanResults)}`, "", "",
		].join(newline);
		const bytes = new TextEncoder().encode(stream);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			},
		});
		respondWith(
			graphqlOperation("CliRepoRecords", { repoRecords: [{ repo_url: "https://github.com/acme/storefront", services: [{ name: "web", path: "." }] }] }),
			graphqlOperation("CliLatestCommit", { latestCommit: { sha: "abc123" } }),
			path("POST", "/api/scan/stream", 200, body),
			path("POST", "/api/deployments/analysis", 200, { ok: true }),
		);

		expect(await runCli(["analyze", "--json"], run.io)).toBe(0);
		expect(lastJson(run.stdout)).toEqual({ ok: true, data: scanResults });
		expect(run.stderr.join("\n")).toContain("Analyzing");
		expect(requests.find((request) => request.url.endsWith("/api/deployments/analysis"))?.body).toMatchObject({ commitSha: "abc123", scanResults });
	});
});
