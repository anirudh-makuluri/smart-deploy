import { CliError, EXIT_CODES } from "./output.js";

export type CommandHelp = {
	command: string;
	usage: string[];
	summary: string;
	options: string[];
};

const COMMANDS: CommandHelp[] = [
	{
		command: "login",
		usage: ["smart-deploy login"],
		summary: "Open a browser device authorization and store a CLI token for this user. Agents and CI can set SMART_DEPLOY_TOKEN instead.",
		options: [],
	},
	{
		command: "logout",
		usage: ["smart-deploy logout"],
		summary: "Revoke and remove the stored CLI login. A SMART_DEPLOY_TOKEN in the environment is left untouched.",
		options: [],
	},
	{
		command: "init",
		usage: ["smart-deploy init [--repo URL] [--branch NAME] [--service NAME] [--yes]"],
		summary: "Record the repository, branch, and service for this checkout in .smartdeploy/state.json.",
		options: [
			"--repo URL        GitHub repository URL (default: the origin remote)",
			"--branch NAME     Branch to deploy (default: the current branch)",
			"--service NAME    Service to select",
			"--yes             Never prompt; use detected defaults (implied without a terminal or with --json)",
			"--non-interactive Same as --yes",
		],
	},
	{
		command: "repo",
		usage: ["smart-deploy repo list", "smart-deploy repo show", "smart-deploy repo use URL [--branch NAME]"],
		summary: "List GitHub repositories Smart Deploy can access, show the selection, or select a repository.",
		options: ["--branch NAME     Branch to use with the selected repository"],
	},
	{
		command: "service",
		usage: ["smart-deploy service discover", "smart-deploy service list", "smart-deploy service select NAME"],
		summary: "Detect services in the selected repository, list discovered services, or select one.",
		options: [],
	},
	{
		command: "analyze",
		usage: ["smart-deploy analyze"],
		summary: "Run Smart Analysis on the selected branch's latest commit and save its deploy plan.",
		options: [],
	},
	{
		command: "env",
		usage: ["smart-deploy env list", "smart-deploy env set NAME --value-stdin", "smart-deploy env set NAME VALUE", "smart-deploy env unset NAME"],
		summary: "Manage the selected service's environment variables. list prints names only.",
		options: ["--value-stdin     Read the value from stdin (preferred: keeps secrets out of argv and shell history)"],
	},
	{
		command: "domain",
		usage: ["smart-deploy domain check SUBDOMAIN", "smart-deploy domain set URL", "smart-deploy domain clear"],
		summary: "Check subdomain availability, or set or clear the selected service's custom domain.",
		options: [],
	},
	{
		command: "deploy",
		usage: ["smart-deploy deploy [--commit SHA] [--wait [--timeout SECONDS]]"],
		summary: "Queue a deployment of the saved deploy plan and print its run ID.",
		options: [
			"--commit SHA      Deploy this commit instead of the analyzed one",
			"--wait            Stream the run's logs and exit when it finishes (non-zero if it fails)",
			"--timeout SECONDS Give up waiting after this long (default 1800); the run keeps going",
		],
	},
	{
		command: "deployment",
		usage: ["smart-deploy deployment delete"],
		summary: "Delete the selected service's deployment.",
		options: [],
	},
	{
		command: "status",
		usage: ["smart-deploy status"],
		summary: "Show the selected service's deployment record.",
		options: [],
	},
	{
		command: "logs",
		usage: ["smart-deploy logs [--run ID] [--follow]"],
		summary: "Show a deployment run's logs, or the selected service's recent runtime logs without --run.",
		options: ["--run ID          Deployment run to show", "--follow          Keep streaming until the run finishes"],
	},
	{
		command: "rollback",
		usage: ["smart-deploy rollback RUN_ID [--wait [--timeout SECONDS]]"],
		summary: "Redeploy the commit from a successful deployment run.",
		options: ["--wait            Stream the run's logs and exit when it finishes", "--timeout SECONDS Give up waiting after this long (default 1800)"],
	},
	{
		command: "config",
		usage: ["smart-deploy config show"],
		summary: "Print this checkout's saved Smart Deploy selection.",
		options: [],
	},
];

const GLOBAL_OPTIONS = [
	"--json            Print exactly one JSON object on stdout: {\"ok\":true,\"data\":...} or {\"ok\":false,\"error\":{\"code\",\"message\"}}. Progress goes to stderr.",
	"--help, -h        Show help for a command",
];

const ENVIRONMENT = [
	"SMART_DEPLOY_TOKEN       CLI token (sd_cli_...) to use instead of the stored login",
	"SMART_DEPLOY_API_URL     Platform URL (default https://smart-deploy.xyz)",
	"SMART_DEPLOY_CONFIG_DIR  Where the stored login is kept",
];

export type HelpDocument = {
	commands: CommandHelp[];
	globalOptions: string[];
	environment: string[];
	exitCodes: Record<string, number>;
};

export function helpFor(topic: string | null): HelpDocument {
	const commands = topic ? COMMANDS.filter((entry) => entry.command === topic) : COMMANDS;
	if (commands.length === 0) throw new CliError("usage", `Unknown command: ${topic}. Run smart-deploy --help.`);
	return { commands, globalOptions: GLOBAL_OPTIONS, environment: ENVIRONMENT, exitCodes: EXIT_CODES };
}

export function renderHelp(document: HelpDocument): string[] {
	if (document.commands.length === 1) {
		const [entry] = document.commands;
		return [
			"Usage:",
			...entry.usage.map((line) => `  ${line}`),
			"",
			entry.summary,
			...(entry.options.length ? ["", "Options:", ...entry.options.map((line) => `  ${line}`)] : []),
			"",
			"Global options:",
			...document.globalOptions.map((line) => `  ${line}`),
		];
	}
	const exitCodes = Object.entries(document.exitCodes).map(([code, exit]) => `  ${exit}  ${code}`);
	return [
		"Smart Deploy CLI",
		"",
		"Usage:",
		...document.commands.flatMap((entry) => entry.usage.map((line) => `  ${line}`)),
		"",
		"Global options:",
		...document.globalOptions.map((line) => `  ${line}`),
		"",
		"Environment:",
		...document.environment.map((line) => `  ${line}`),
		"",
		"Exit codes:",
		"  0  success",
		...exitCodes,
		"",
		"Run smart-deploy COMMAND --help for details. Smart Deploy stores the repository, branch, and selected service locally. Platform operations use your CLI login and execute against the selected GitHub repository.",
	];
}
