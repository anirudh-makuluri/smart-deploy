import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getProjectStatePath,
	readProjectState,
	writeProjectState,
	type ProjectState,
} from "../../../packages/cli/src/state";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "smart-deploy-cli-"));
	directories.push(directory);
	return directory;
}

afterEach(async () => {
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("Smart Deploy CLI project state", () => {
	it("writes and reads repository selection without secrets", async () => {
		const workdir = await temporaryDirectory();
		const state: ProjectState = {
			version: 1,
			repoUrl: "https://github.com/acme/storefront",
			branch: "main",
			serviceName: "web",
		};

		await writeProjectState(workdir, state);

		expect(await readProjectState(workdir)).toEqual(state);
		expect(getProjectStatePath(workdir)).toContain(".smartdeploy");
	});

	it("returns null when no local project selection exists", async () => {
		expect(await readProjectState(await temporaryDirectory())).toBeNull();
	});

	it.each([
		{ name: "missing file", content: null, expected: "/.smartdeploy/\n" },
		{ name: "existing rules without final newline", content: "node_modules/", expected: "node_modules/\n/.smartdeploy/\n" },
		{ name: "CRLF rules", content: "# Existing rules\r\nnode_modules/\r\n", expected: "# Existing rules\r\nnode_modules/\r\n/.smartdeploy/\r\n" },
		{ name: "existing ignore rule", content: "/.smartdeploy/\nnode_modules/\n", expected: "/.smartdeploy/\nnode_modules/\n" },
		{ name: "later negation", content: "/.smartdeploy/\n!/.smartdeploy/\n", expected: "/.smartdeploy/\n!/.smartdeploy/\n/.smartdeploy/\n" },
	])("ignores state in Git and remains idempotent with $name", async ({ content, expected }) => {
		const workdir = await temporaryDirectory();
		execFileSync("git", ["init", "--quiet"], { cwd: workdir });
		const ignorePath = join(workdir, ".gitignore");
		if (content !== null) await writeFile(ignorePath, content);
		const state: ProjectState = { version: 1, repoUrl: "https://github.com/acme/storefront", branch: "main", serviceName: "web" };

		await writeProjectState(workdir, state);
		await writeProjectState(workdir, state);

		expect(await readFile(ignorePath, "utf8")).toBe(expected);
		expect(execFileSync("git", ["check-ignore", ".smartdeploy/state.json"], { cwd: workdir, encoding: "utf8" }).trim()).toBe(".smartdeploy/state.json");
		expect(await readProjectState(workdir)).toEqual(state);
	});

	it("does not create state if the ignore file cannot be updated", async () => {
		const workdir = await temporaryDirectory();
		await mkdir(join(workdir, ".gitignore"));
		await expect(writeProjectState(workdir, { version: 1, repoUrl: "https://github.com/acme/storefront", branch: "main", serviceName: null })).rejects.toThrow();
		expect(await readProjectState(workdir)).toBeNull();
	});
});
