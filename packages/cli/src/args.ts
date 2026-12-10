import { CliError } from "./output.js";

export type ParsedArguments = {
	positionals: string[];
	options: Map<string, string>;
	flags: Set<string>;
};

export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["follow", "help", "json", "yes", "non-interactive", "wait", "value-stdin"]);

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
		const nextValue = inlineValue ?? args[index + 1];
		if (!name || !nextValue || (inlineValue === null && nextValue.startsWith("--"))) {
			throw new CliError("usage", `Option --${name || current} requires a value.`);
		}
		options.set(name, nextValue);
		if (inlineValue === null) index += 1;
	}
	return { positionals, options, flags };
}
