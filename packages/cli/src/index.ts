#!/usr/bin/env node

import { cwd, stderr, stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { runCli } from "./cli.js";
import { readGitRepositoryContext } from "./git.js";

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	return Buffer.concat(chunks).toString("utf8");
}

async function ask(question: string, defaultValue: string): Promise<string> {
	const prompt = createInterface({ input: stdin, output: stdout });
	try {
		const answer = (await prompt.question(`${question} [${defaultValue}]: `)).trim();
		return answer || defaultValue;
	} finally {
		prompt.close();
	}
}

process.exitCode = await runCli(process.argv.slice(2), {
	cwd: cwd(),
	interactive: Boolean(stdin.isTTY && stdout.isTTY),
	stdout: (text) => stdout.write(text + "\n"),
	stderr: (text) => stderr.write(text + "\n"),
	readStdin,
	ask,
	readGitContext: (workdir) => readGitRepositoryContext(workdir),
	sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
	now: () => Date.now(),
});
