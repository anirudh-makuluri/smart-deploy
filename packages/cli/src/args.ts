import { CliError } from "./output.js";

export type ParsedArguments = {
	positionals: string[];
	options: Map<string, string>;
	flags: Set<string>;
};

export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["follow", "help", "json", "yes", "non-interactive", "wait", "value-stdin"]);
const VALUE_OPTIONS: ReadonlySet<string> = new Set(["repo", "branch", "service", "commit", "timeout", "run"]);
const COMMAND_OPTIONS = new Map<string, readonly string[]>([
	["init", ["repo", "branch", "service", "yes", "non-interactive"]],
	["repo use", ["branch"]],
	["env set", ["value-stdin"]],
	["deploy", ["commit", "wait", "timeout"]],
	["rollback", ["wait", "timeout"]],
	["logs", ["run", "follow"]],
]);

export function parseArguments(args: string[]): ParsedArguments {
	const positionals: string[] = [];
	const options = new Map<string, string>();
	const flags = new Set<string>();
	for (let index = 0; index < args.length; index += 1) {
		const current = args[index];
		if (current === "-h") {
			flags.add("help");
			continue;
		}
		if (!current.startsWith("--")) {
			positionals.push(current);
			continue;
		}
		const body = current.slice(2);
		const equals = body.indexOf("=");
		const name = equals === -1 ? body : body.slice(0, equals);
		const inlineValue = equals === -1 ? null : body.slice(equals + 1);
		if (BOOLEAN_FLAGS.has(name)) {
			if (inlineValue !== null) throw new CliError("usage", `Option --${name} does not take a value.`);
			flags.add(name);
			continue;
		}
		if (!VALUE_OPTIONS.has(name)) throw new CliError("usage", `Unknown option --${name || current}.`);
		const nextValue = inlineValue ?? args[index + 1];
		if (!name || !nextValue || (inlineValue === null && nextValue.startsWith("--"))) {
			throw new CliError("usage", `Option --${name || current} requires a value.`);
		}
		options.set(name, nextValue);
		if (inlineValue === null) index += 1;
	}
	const command = positionals[0] ?? "help";
	const commandKey = command === "repo" || command === "env" ? `${command} ${positionals[1] ?? ""}` : command;
	const allowed = new Set(["help", "json", ...(COMMAND_OPTIONS.get(commandKey) ?? [])]);
	for (const name of [...options.keys(), ...flags]) {
		if (!allowed.has(name)) throw new CliError("usage", `Option --${name} is not supported by ${commandKey}.`);
	}
	return { positionals, options, flags };
}
