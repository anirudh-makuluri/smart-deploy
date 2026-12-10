export type OutputMode = "human" | "json";

export type CliErrorCode =
	| "error"
	| "usage"
	| "auth"
	| "not_configured"
	| "not_found"
	| "platform"
	| "deploy_failed"
	| "timeout";

export const EXIT_CODES: Record<CliErrorCode, number> = {
	error: 1,
	usage: 2,
	auth: 3,
	not_configured: 4,
	not_found: 4,
	platform: 5,
	deploy_failed: 6,
	timeout: 7,
};

export class CliError extends Error {
	readonly code: CliErrorCode;

	constructor(code: CliErrorCode, message: string) {
		super(message);
		this.name = "CliError";
		this.code = code;
	}
}

export function exitCodeFor(code: CliErrorCode): number {
	return EXIT_CODES[code];
}

export function toCliError(error: unknown): CliError {
	if (error instanceof CliError) return error;
	if (error instanceof Error && error.message) return new CliError("error", error.message);
	return new CliError("error", "Smart Deploy command failed.");
}
