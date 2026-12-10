import { normalizeGitHubRemote, type GitRepositoryContext } from "./git.js";
import { getProjectStatePath, readProjectState, writeProjectState, type ProjectState } from "./state.js";
import { login, logout, readEnvironmentToken } from "./auth.js";
import { errorForStatus, graphql, platformFetch, platformJson } from "./platform.js";
import { parseArguments, type ParsedArguments } from "./args.js";
import { CliError, exitCodeFor, toCliError, type OutputMode } from "./output.js";
import { helpFor, renderHelp } from "./help.js";

/** Everything the CLI touches outside the platform API, so commands run the same under a terminal, an agent, or a test. */
export type CliIo = {
	cwd: string;
	interactive: boolean;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	readStdin: () => Promise<string>;
	ask: (question: string, defaultValue: string) => Promise<string>;
	readGitContext: (workdir: string) => GitRepositoryContext;
	sleep: (milliseconds: number) => Promise<void>;
	now: () => number;
};

type CommandContext = {
	io: CliIo;
	args: ParsedArguments;
	mode: OutputMode;
	progress: (text: string) => void;
};

type CommandResult = {
	data: unknown;
	lines: string[];
	failure: CliError | null;
};

type SelectedProject = { rootDirectory: string; state: ProjectState; repoName: string };
type Service = { name: string; path: string; language: string; framework: string | null; port: number | null };
type RepoRecord = { repo_url: string; repo_name: string; branch: string; services: Service[] };
type Deployment = Record<string, unknown> & { repoName: string; serviceName: string; branch: string; scanResults: Record<string, unknown>; commitSha: string | null };
type HistoryEntry = { id: string; commitSha: string | null; success: boolean; timestamp: string };
type QueuedRun = { runId: string; status: string };
type RunStep = { label: string; logs: string[]; status: string };
type RunLogs = { steps: RunStep[]; completed: boolean };

const RUN_POLL_INTERVAL_MS = 2000;
const DEFAULT_WAIT_TIMEOUT_SECONDS = 1800;

function completed(data: unknown, lines: string[]): CommandResult {
	return { data, lines, failure: null };
}

function pretty(value: unknown): string {
	return JSON.stringify(value, null, 2);
}

function gitContext(io: CliIo): GitRepositoryContext {
	try {
		return io.readGitContext(io.cwd);
	} catch (error: unknown) {
		throw new CliError("not_configured", error instanceof Error ? error.message : "Smart Deploy must run inside a Git repository with an origin remote.");
	}
}

function githubUrl(value: string): string {
	try {
		return normalizeGitHubRemote(value);
	} catch (error: unknown) {
		throw new CliError("usage", error instanceof Error ? error.message : "Smart Deploy currently requires a GitHub repository.");
	}
}

async function projectState(rootDirectory: string): Promise<ProjectState | null> {
	try {
		return await readProjectState(rootDirectory);
	} catch (error: unknown) {
		throw new CliError("not_configured", error instanceof Error ? error.message : "Smart Deploy state is invalid. Run smart-deploy init again.");
	}
}

function repoNameFromUrl(repoUrl: string): string {
	const parts = repoUrl.replace(/\/+$/, "").split("/");
	const repoName = parts.at(-1)?.replace(/\.git$/i, "") ?? "";
	if (!repoName) throw new CliError("not_configured", "Could not determine the repository name.");
	return repoName;
}

async function selectedProject(io: CliIo): Promise<SelectedProject> {
	const context = gitContext(io);
	const state = await projectState(context.rootDirectory);
	if (!state) throw new CliError("not_configured", "No Smart Deploy project selection found. Run smart-deploy init first.");
	return { rootDirectory: context.rootDirectory, state, repoName: repoNameFromUrl(state.repoUrl) };
}

function selectedServiceName(project: SelectedProject): string {
	if (!project.state.serviceName) throw new CliError("not_configured", "No service selected. Run smart-deploy service select <name> first.");
	return project.state.serviceName;
}

async function initialize({ io, args, mode }: CommandContext): Promise<CommandResult> {
	const context = gitContext(io);
	const prompt = io.interactive && mode === "human" && !args.flags.has("yes") && !args.flags.has("non-interactive");
	const repoUrl = githubUrl(args.options.get("repo") ?? (prompt ? await io.ask("Repository URL", context.repoUrl) : context.repoUrl));
	const branch = args.options.get("branch") ?? (prompt ? await io.ask("Branch", context.branch) : context.branch);
	const serviceName = args.options.get("service") ?? null;
	const state: ProjectState = { version: 1, repoUrl, branch, serviceName };
	await writeProjectState(context.rootDirectory, state);
	const stateFile = getProjectStatePath(context.rootDirectory);
	const lines = [
		`Saved Smart Deploy project selection in ${stateFile}`,
		`Repository: ${repoUrl}`,
		`Branch: ${branch}`,
		`Service: ${serviceName ?? "not selected"}`,
	];
	if (!context.isWorkingTreeClean) {
		lines.push("", "Note: your working tree has uncommitted changes. Analysis and deploy will require a pushed commit.");
	}
	return completed({ ...state, stateFile, workingTreeClean: context.isWorkingTreeClean }, lines);
}

async function showConfig({ io }: CommandContext): Promise<CommandResult> {
	const context = gitContext(io);
	const state = await projectState(context.rootDirectory);
	if (!state) throw new CliError("not_configured", "No Smart Deploy project selection found. Run smart-deploy init first.");
	return completed(state, [pretty(state)]);
}

async function selectRepository({ io, args }: CommandContext): Promise<CommandResult> {
	const repoUrlInput = args.positionals[2]?.trim();
	if (!repoUrlInput) throw new CliError("usage", "Usage: smart-deploy repo use <repository-url> [--branch NAME]");
	const repoUrl = githubUrl(repoUrlInput);
	const context = gitContext(io);
	const current = await projectState(context.rootDirectory);
	const branch = args.options.get("branch") ?? current?.branch ?? context.branch;
	const state: ProjectState = { version: 1, repoUrl, branch, serviceName: null };
	await writeProjectState(context.rootDirectory, state);
	return completed(state, [`Selected repository ${repoUrl} on ${branch}. Choose a service with smart-deploy service select <name>.`]);
}

async function selectService({ io, args }: CommandContext): Promise<CommandResult> {
	const serviceName = args.positionals[2]?.trim();
	if (!serviceName) throw new CliError("usage", "Usage: smart-deploy service select <name>");
	const context = gitContext(io);
	const current = await projectState(context.rootDirectory);
	if (!current) throw new CliError("not_configured", "No Smart Deploy project selection found. Run smart-deploy init first.");
	const state: ProjectState = { ...current, serviceName };
	await writeProjectState(context.rootDirectory, state);
	return completed(state, [`Selected service ${serviceName}.`]);
}

async function repoRecords(): Promise<RepoRecord[]> {
	const data = await graphql<{ repoRecords: RepoRecord[] }>(`
		query CliRepoRecords { repoRecords { repo_url repo_name branch services { name path language framework port } } }
	`);
	return data.repoRecords;
}

async function selectedRecord(project: SelectedProject): Promise<RepoRecord> {
	const record = (await repoRecords()).find((candidate) => candidate.repo_url.toLowerCase() === project.state.repoUrl.toLowerCase());
	if (!record) throw new CliError("not_configured", "No discovered services for this repository. Run smart-deploy service discover first.");
	return record;
}

async function selectedDeployment(project: SelectedProject): Promise<Deployment> {
	const serviceName = selectedServiceName(project);
	const data = await graphql<{ repoDeployments: Deployment[] }>(`
		query CliDeployments($repoName: String!) {
			repoDeployments(repoName: $repoName) {
				id repoName repoUrl branch responseId commitSha hostedSubdomain hostedUrl screenshotUrl serviceName status
				firstDeployment lastDeployment revision cloudProvider deploymentTarget region secretsArn cloudResources scanResults
			}
		}
	`, { repoName: project.repoName });
	const deployment = data.repoDeployments.find((candidate) => candidate.serviceName === serviceName);
	if (!deployment) throw new CliError("not_configured", "No deployment configuration found. Run smart-deploy analyze first.");
	return deployment;
}

async function deploymentHistory(project: SelectedProject): Promise<HistoryEntry[]> {
	const data = await graphql<{ deploymentHistory: { history: HistoryEntry[] } }>(`query CliDeploymentHistory($repoName: String!, $serviceName: String!) { deploymentHistory(repoName: $repoName, serviceName: $serviceName, page: 1, limit: 100) { history { id commitSha success timestamp } } }`, { repoName: project.repoName, serviceName: selectedServiceName(project) });
	return data.deploymentHistory.history;
}

async function listRepositories(): Promise<CommandResult> {
	const data = await graphql<{ refreshRepos: { repoList: Array<{ full_name: string; html_url: string; default_branch: string; private: boolean }> } }>(`
		mutation CliRefreshRepos { refreshRepos { repoList { full_name html_url default_branch private } } }
	`);
	const repositories = data.refreshRepos.repoList;
	return completed(repositories, repositories.map((repo) => `${repo.full_name}\t${repo.default_branch}\t${repo.private ? "private" : "public"}\t${repo.html_url}`));
}

async function discoverServices({ io }: CommandContext): Promise<CommandResult> {
	const project = await selectedProject(io);
	const data = await graphql<{ detectServices: { services: Service[]; isMonorepo: boolean; isMultiService: boolean } }>(`
		mutation CliDetectServices($url: String!, $branch: String) {
			detectServices(url: $url, branch: $branch) {
				isMonorepo isMultiService services { name path language framework port }
			}
		}
	`, { url: project.state.repoUrl, branch: project.state.branch });
	return completed(data.detectServices, [pretty(data.detectServices)]);
}

async function listServices({ io }: CommandContext): Promise<CommandResult> {
	const record = await selectedRecord(await selectedProject(io));
	return completed(record.services, record.services.map((service) => `${service.name}\t${service.path}\t${service.framework ?? service.language}`));
}

function parseSseMessage(message: string): { event: string; data: unknown } | null {
	let event = "message";
	const dataLines: string[] = [];
	for (const line of message.split(/\r?\n/)) {
		if (line.startsWith("event:")) event = line.slice(6).trim();
		if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
	}
	if (dataLines.length === 0) return null;
	try {
		return { event, data: JSON.parse(dataLines.join("\n")) as unknown };
	} catch {
		throw new CliError("platform", `Could not parse ${event} event from Smart Analysis.`);
	}
}

async function runAnalysis({ io, progress }: CommandContext): Promise<CommandResult> {
	const project = await selectedProject(io);
	const serviceName = selectedServiceName(project);
	const record = await selectedRecord(project);
	const service = record.services.find((candidate) => candidate.name === serviceName);
	if (!service) throw new CliError("not_configured", "Selected service is not in the discovered catalog. Run smart-deploy service discover.");
	const ownerAndRepo = project.state.repoUrl.match(/github\.com\/([^/]+)\/([^/]+)$/i);
	if (!ownerAndRepo) throw new CliError("not_configured", "Selected repository is not a GitHub repository.");
	const commitResult = await graphql<{ latestCommit: { sha: string } }>(`
		query CliLatestCommit($owner: String!, $repo: String!, $branch: String) {
			latestCommit(owner: $owner, repo: $repo, branch: $branch) { sha }
		}
	`, { owner: ownerAndRepo[1], repo: ownerAndRepo[2], branch: project.state.branch });

	const response = await platformFetch("/api/scan/stream", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ repo_url: project.state.repoUrl, package_path: service.path, commit_sha: commitResult.latestCommit.sha }),
	});
	if (!response.ok || !response.body) {
		throw errorForStatus(response.status, (await response.text()) || `Failed to start Smart Analysis (${response.status}).`);
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let scanResults: Record<string, unknown> | null = null;
	for (;;) {
		const { done, value } = await reader.read();
		buffer += decoder.decode(value, { stream: !done });
		const messages = buffer.split(/\r?\n\r?\n/);
		buffer = messages.pop() ?? "";
		for (const message of messages) {
			const parsed = parseSseMessage(message);
			if (!parsed) continue;
			if (parsed.event === "progress") progress(pretty(parsed.data));
			if (parsed.event === "error") throw new CliError("platform", JSON.stringify(parsed.data));
			if (parsed.event === "complete" && parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)) {
				scanResults = parsed.data as Record<string, unknown>;
			}
		}
		if (done) break;
	}
	if (!scanResults || !Array.isArray(scanResults.deploy_units)) throw new CliError("platform", "Smart Analysis completed without a deploy plan.");
	const responseId = typeof scanResults.response_id === "string" ? scanResults.response_id : null;
	await platformJson("/api/deployments/analysis", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			repoName: project.repoName,
			serviceName,
			repoUrl: project.state.repoUrl,
			branch: project.state.branch,
			commitSha: commitResult.latestCommit.sha,
			responseId,
			scanResults,
		}),
	});
	return completed(scanResults, [pretty(scanResults)]);
}

function withoutTrailingNewline(value: string): string {
	return value.replace(/\r?\n$/, "");
}

async function environment({ io, args }: CommandContext): Promise<CommandResult> {
	const action = args.positionals[1];
	const name = args.positionals[2]?.trim();
	const fromStdin = args.flags.has("value-stdin");
	if (action !== "list") {
		if (!name || (action !== "set" && action !== "unset")) throw new CliError("usage", "Usage: smart-deploy env list | set NAME VALUE | set NAME --value-stdin | unset NAME");
		if (action === "set" && fromStdin && args.positionals[3] !== undefined) throw new CliError("usage", "Pass the value either as an argument or with --value-stdin, not both.");
		if (action === "set" && !fromStdin && args.positionals[3] === undefined) throw new CliError("usage", "Usage: smart-deploy env set NAME VALUE | set NAME --value-stdin");
	}
	const project = await selectedProject(io);
	const serviceName = selectedServiceName(project);
	const current = await platformJson<{ entries: Array<{ name: string; value: string }> }>(
		`/api/deployments/env-secrets?${new URLSearchParams({ repoName: project.repoName, serviceName }).toString()}`
	);
	if (action === "list") {
		const names = current.entries.map((entry) => entry.name);
		return completed({ names }, names);
	}
	if (!name) throw new CliError("usage", "Usage: smart-deploy env set NAME VALUE | unset NAME");
	const entries = current.entries.filter((entry) => entry.name !== name);
	if (action === "set") {
		const value = fromStdin ? withoutTrailingNewline(await io.readStdin()) : args.positionals[3];
		entries.push({ name, value });
	}
	const result = await platformJson<{ secretsArn: string; entryCount: number }>("/api/deployments/env-secrets", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ repoName: project.repoName, serviceName, entries }),
	});
	return completed({ entryCount: result.entryCount, names: entries.map((entry) => entry.name) }, [`Saved ${result.entryCount} environment variable(s).`]);
}

async function domain({ io, args }: CommandContext): Promise<CommandResult> {
	const action = args.positionals[1];
	if (action !== "check" && action !== "set" && action !== "clear") throw new CliError("usage", "Usage: smart-deploy domain check SUBDOMAIN | set URL | clear");
	const argument = args.positionals[2]?.trim();
	if (action === "check" && !argument) throw new CliError("usage", "Usage: smart-deploy domain check SUBDOMAIN");
	if (action === "set" && !argument) throw new CliError("usage", "Usage: smart-deploy domain set URL");
	const project = await selectedProject(io);
	const serviceName = selectedServiceName(project);
	if (action === "check") {
		const data = await graphql<{ verifyDns: unknown }>(`mutation CliVerifyDns($subdomain: String!, $repoName: String!, $serviceName: String!) { verifyDns(subdomain: $subdomain, repoName: $repoName, serviceName: $serviceName) { available isOwned subdomain customUrl alternatives message } }`, { subdomain: argument, repoName: project.repoName, serviceName });
		return completed(data.verifyDns, [pretty(data.verifyDns)]);
	}
	const customUrl = action === "set" ? argument : "";
	const data = await graphql<{ updateCustomDomain: { message: string | null; customUrl: string | null } }>(`mutation CliUpdateDomain($repoName: String!, $serviceName: String!, $customUrl: String) { updateCustomDomain(repoName: $repoName, serviceName: $serviceName, customUrl: $customUrl) { message customUrl } }`, { repoName: project.repoName, serviceName, customUrl });
	return completed(data.updateCustomDomain, [data.updateCustomDomain.message ?? "Domain updated."]);
}

async function queueDeployment(project: SelectedProject, commitSha: string | null): Promise<QueuedRun> {
	const deployment = await selectedDeployment(project);
	const config: Deployment = { ...deployment, ...(commitSha ? { commitSha } : {}) };
	return platformJson<QueuedRun>("/api/cli/deployments/queue", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ config }),
	});
}

/** Prints each new log line once, polling until the run completes, the deadline passes, or (without follow) after one read. */
async function followRun(context: CommandContext, runId: string, follow: boolean, deadline: number | null): Promise<RunLogs> {
	const printedLogCounts = new Map<string, number>();
	for (;;) {
		const result = await platformJson<RunLogs>(`/api/deployment-runs/${encodeURIComponent(runId)}/logs`);
		for (const step of result.steps) {
			const previousCount = printedLogCounts.get(step.label) ?? 0;
			for (const line of step.logs.slice(previousCount)) context.progress(`[${step.label}] ${line}`);
			printedLogCounts.set(step.label, step.logs.length);
		}
		if (!follow || result.completed) return result;
		if (deadline !== null && context.io.now() >= deadline) return result;
		await context.io.sleep(RUN_POLL_INTERVAL_MS);
	}
}

function waitTimeoutSeconds(args: ParsedArguments): number {
	const value = args.options.get("timeout");
	if (value === undefined) return DEFAULT_WAIT_TIMEOUT_SECONDS;
	if (!/^\d+$/.test(value) || Number(value) <= 0) throw new CliError("usage", "--timeout must be a whole number of seconds greater than zero.");
	return Number(value);
}

function stepSummary(steps: RunStep[]): Array<{ label: string; status: string }> {
	return steps.map((step) => ({ label: step.label, status: step.status }));
}

async function finishRun(context: CommandContext, project: SelectedProject, queued: QueuedRun): Promise<CommandResult> {
	const queuedLine = `Deployment ${queued.status}: ${queued.runId}`;
	if (!context.args.flags.has("wait")) return completed(queued, [queuedLine]);

	const timeoutSeconds = waitTimeoutSeconds(context.args);
	context.progress(queuedLine);
	const run = await followRun(context, queued.runId, true, context.io.now() + timeoutSeconds * 1000);
	if (!run.completed) {
		return {
			data: { runId: queued.runId, status: "running", completed: false, steps: stepSummary(run.steps) },
			lines: [],
			failure: new CliError("timeout", `Deployment ${queued.runId} did not finish within ${timeoutSeconds} seconds. It is still running; follow it with smart-deploy logs --run ${queued.runId} --follow.`),
		};
	}
	const entry = (await deploymentHistory(project)).find((candidate) => candidate.id === queued.runId);
	const succeeded = entry ? entry.success : !run.steps.some((step) => step.status === "error");
	const data = { runId: queued.runId, status: succeeded ? "succeeded" : "failed", completed: true, steps: stepSummary(run.steps) };
	if (succeeded) return completed(data, [`Deployment succeeded: ${queued.runId}`]);
	return { data, lines: [], failure: new CliError("deploy_failed", `Deployment ${queued.runId} failed. Inspect it with smart-deploy logs --run ${queued.runId}.`) };
}

async function deploy(context: CommandContext): Promise<CommandResult> {
	if (context.args.flags.has("wait")) waitTimeoutSeconds(context.args);
	const project = await selectedProject(context.io);
	const queued = await queueDeployment(project, context.args.options.get("commit") ?? null);
	return finishRun(context, project, queued);
}

async function rollback(context: CommandContext): Promise<CommandResult> {
	const runId = context.args.positionals[1];
	if (!runId) throw new CliError("usage", "Usage: smart-deploy rollback RUN_ID");
	if (context.args.flags.has("wait")) waitTimeoutSeconds(context.args);
	const project = await selectedProject(context.io);
	const entry = (await deploymentHistory(project)).find((candidate) => candidate.id === runId && candidate.success);
	if (!entry?.commitSha) throw new CliError("not_found", "Rollback requires a successful deployment run with a commit SHA.");
	const queued = await queueDeployment(project, entry.commitSha);
	return finishRun(context, project, queued);
}

async function deleteSelectedDeployment({ io }: CommandContext): Promise<CommandResult> {
	const project = await selectedProject(io);
	const data = await graphql<{ deleteDeployment: { message: string | null } }>(
		`mutation CliDeleteDeployment($payload: DeleteDeploymentInput!) {
			deleteDeployment(payload: $payload) { message }
		}`,
		{ payload: { repoName: project.repoName, serviceName: selectedServiceName(project) } }
	);
	return completed(data.deleteDeployment, [data.deleteDeployment.message ?? "Deployment deleted."]);
}

async function status({ io }: CommandContext): Promise<CommandResult> {
	const deployment = await selectedDeployment(await selectedProject(io));
	return completed(deployment, [pretty(deployment)]);
}

async function logs(context: CommandContext): Promise<CommandResult> {
	const project = await selectedProject(context.io);
	const runId = context.args.options.get("run");
	if (runId) {
		const result = await followRun(context, runId, context.args.flags.has("follow"), null);
		return completed({ runId, completed: result.completed, steps: result.steps }, []);
	}
	const data = await graphql<{ serviceLogs: { logs: Array<{ timestamp: string | null; message: string | null }> } }>(`query CliServiceLogs($repoName: String!, $serviceName: String!) { serviceLogs(repoName: $repoName, serviceName: $serviceName, limit: 200) { logs { timestamp message } } }`, { repoName: project.repoName, serviceName: selectedServiceName(project) });
	return completed(data.serviceLogs, data.serviceLogs.logs.map((entry) => `${entry.timestamp ?? ""}\t${entry.message ?? ""}`.trim()));
}

async function loginCommand({ progress }: CommandContext): Promise<CommandResult> {
	await login(progress);
	return completed({ connected: true }, ["Smart Deploy CLI is connected."]);
}

async function logoutCommand(): Promise<CommandResult> {
	await logout();
	const environmentTokenSet = readEnvironmentToken() !== null;
	const lines = ["Logged out."];
	if (environmentTokenSet) lines.push("SMART_DEPLOY_TOKEN is still set in this environment; unset it to stop using that token.");
	return completed({ loggedOut: true, environmentTokenSet }, lines);
}

function help(context: CommandContext): CommandResult {
	const [command, topic] = context.args.positionals;
	const document = helpFor(command === "help" ? topic ?? null : command ?? null);
	return completed(document, renderHelp(document));
}

async function dispatch(context: CommandContext): Promise<CommandResult> {
	const [command, subcommand] = context.args.positionals;
	if (!command || command === "help" || context.args.flags.has("help")) return help(context);
	if (command === "login") return loginCommand(context);
	if (command === "logout") return logoutCommand();
	if (command === "init") return initialize(context);
	if (command === "config" && subcommand === "show") return showConfig(context);
	if (command === "repo" && subcommand === "list") return listRepositories();
	if (command === "repo" && subcommand === "show") return showConfig(context);
	if (command === "repo" && subcommand === "use") return selectRepository(context);
	if (command === "service" && subcommand === "discover") return discoverServices(context);
	if (command === "service" && subcommand === "list") return listServices(context);
	if (command === "service" && subcommand === "select") return selectService(context);
	if (command === "analyze") return runAnalysis(context);
	if (command === "env") return environment(context);
	if (command === "domain") return domain(context);
	if (command === "deploy") return deploy(context);
	if (command === "deployment" && subcommand === "delete") return deleteSelectedDeployment(context);
	if (command === "status") return status(context);
	if (command === "logs") return logs(context);
	if (command === "rollback") return rollback(context);
	throw new CliError("usage", `Unknown command: ${context.args.positionals.join(" ")}. Run smart-deploy --help.`);
}

/** Runs one CLI invocation and returns its exit code. With --json, stdout carries exactly one JSON object. */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
	let mode: OutputMode = argv.includes("--json") ? "json" : "human";
	try {
		const args = parseArguments(argv);
		mode = args.flags.has("json") ? "json" : "human";
		const progress = mode === "json" ? io.stderr : io.stdout;
		const result = await dispatch({ io, args, mode, progress });
		if (mode === "json") {
			io.stdout(JSON.stringify(result.failure
				? { ok: false, data: result.data, error: { code: result.failure.code, message: result.failure.message } }
				: { ok: true, data: result.data }));
		} else {
			for (const line of result.lines) io.stdout(line);
			if (result.failure) io.stderr(result.failure.message);
		}
		return result.failure ? exitCodeFor(result.failure.code) : 0;
	} catch (error: unknown) {
		const failure = toCliError(error);
		if (mode === "json") io.stdout(JSON.stringify({ ok: false, error: { code: failure.code, message: failure.message } }));
		else io.stderr(failure.message);
		return exitCodeFor(failure.code);
	}
}
