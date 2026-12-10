import { describe, expect, it } from "vitest";
import { parseArguments } from "../../../packages/cli/src/args";
import { CliError } from "../../../packages/cli/src/output";

describe("Smart Deploy CLI argument parsing", () => {
	it("separates positionals, valued options, and boolean flags", () => {
		const parsed = parseArguments(["deploy", "--commit", "abc123", "--wait", "--json", "--timeout=60"]);

		expect(parsed.positionals).toEqual(["deploy"]);
		expect(parsed.options.get("commit")).toBe("abc123");
		expect(parsed.options.get("timeout")).toBe("60");
		expect([...parsed.flags].sort()).toEqual(["json", "wait"]);
	});

	it("keeps everything after the first equals sign in an inline value", () => {
		expect(parseArguments(["init", "--repo=https://github.com/acme/app?x=1"]).options.get("repo")).toBe("https://github.com/acme/app?x=1");
	});

	it("treats -h as help and does not consume the next argument for flags", () => {
		const parsed = parseArguments(["env", "set", "API_KEY", "--value-stdin", "-h"]);

		expect(parsed.positionals).toEqual(["env", "set", "API_KEY"]);
		expect(parsed.flags.has("value-stdin")).toBe(true);
		expect(parsed.flags.has("help")).toBe(true);
	});

	it("rejects a value on a boolean flag and a missing option value as usage errors", () => {
		expect(() => parseArguments(["deploy", "--wait=true"])).toThrow(CliError);
		expect(() => parseArguments(["deploy", "--commit"])).toThrow("Option --commit requires a value.");
		try {
			parseArguments(["deploy", "--commit", "--wait"]);
		} catch (error) {
			expect(error).toBeInstanceOf(CliError);
			expect((error as CliError).code).toBe("usage");
		}
	});

	it.each(["--tiemout", "--tiemout=1", "--dry-run"])("rejects unknown option %s", (option) => {
		expect(() => parseArguments(["deploy", option, "1"])).toThrow("Unknown option");
	});

	it.each([
		["deploy", "--branch", "main"],
		["deploy", "--follow"],
		["repo", "list", "--branch", "main"],
		["env", "list", "--value-stdin"],
	])("rejects options belonging to another command: %s %s", (...args) => {
		expect(() => parseArguments(args)).toThrow("is not supported");
	});

	it.each([
		["init", "--repo", "https://github.com/acme/app", "--branch", "main", "--service", "web", "--non-interactive"],
		["repo", "use", "https://github.com/acme/app", "--branch", "main"],
		["rollback", "run-1", "--wait", "--timeout", "60"],
		["logs", "--run", "run-1", "--follow"],
	])("accepts supported options for %s", (...args) => {
		expect(() => parseArguments(args)).not.toThrow();
	});
});
