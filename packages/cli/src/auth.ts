import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./output.js";

const DEFAULT_API_URL = "https://smart-deploy.xyz";
const CLI_TOKEN_PREFIX = "sd_cli_";
export const TOKEN_ENVIRONMENT_VARIABLE = "SMART_DEPLOY_TOKEN";

function credentialPath(): string {
	const base = process.env.SMART_DEPLOY_CONFIG_DIR?.trim() || process.env.APPDATA || join(homedir(), ".config");
	return join(base, "smart-deploy", "credentials.json");
}

export function getApiUrl(): string {
	return (process.env.SMART_DEPLOY_API_URL?.trim() || DEFAULT_API_URL).replace(/\/$/, "");
}

/** A token supplied through SMART_DEPLOY_TOKEN, for agents and CI that cannot complete the browser login. */
export function readEnvironmentToken(): string | null {
	const value = process.env[TOKEN_ENVIRONMENT_VARIABLE]?.trim();
	if (!value) return null;
	if (!value.startsWith(CLI_TOKEN_PREFIX)) {
		throw new CliError("auth", `${TOKEN_ENVIRONMENT_VARIABLE} must be a Smart Deploy CLI token (${CLI_TOKEN_PREFIX}...).`);
	}
	return value;
}

export async function readStoredCliToken(): Promise<string | null> {
	try {
		const content = await readFile(credentialPath(), "utf8");
		const value = JSON.parse(content) as { token: unknown };
		return typeof value.token === "string" && value.token.trim() ? value.token.trim() : null;
	} catch (error: unknown) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new CliError("auth", "Smart Deploy CLI credentials are invalid. Run smart-deploy logout and log in again.");
	}
}

/** The environment token wins over the stored login so an agent never picks up a human's session by accident. */
export async function readCliToken(): Promise<string | null> {
	return readEnvironmentToken() ?? await readStoredCliToken();
}

export async function writeCliToken(token: string): Promise<void> {
	const path = credentialPath();
	const temporary = path + "." + process.pid + ".tmp";
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	await writeFile(temporary, JSON.stringify({ token }) + "\n", { encoding: "utf8", mode: 0o600 });
	await rename(temporary, path);
}

export async function clearCliToken(): Promise<void> {
	await rm(credentialPath(), { force: true });
}

export async function login(progress: (text: string) => void): Promise<void> {
	const start = await fetch(getApiUrl() + "/api/cli/device/start", { method: "POST" });
	if (!start.ok) throw new CliError("auth", "Could not begin CLI login.");
	const request = await start.json() as { deviceCode: string; verificationUri: string; interval: number; expiresIn: number };
	progress("Open this URL in a browser and approve Smart Deploy CLI:");
	progress(request.verificationUri);
	const deadline = Date.now() + request.expiresIn * 1000;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, request.interval * 1000));
		const response = await fetch(getApiUrl() + "/api/cli/device/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceCode: request.deviceCode }) });
		if (response.status === 202) continue;
		if (!response.ok) throw new CliError("auth", "CLI login failed.");
		const token = await response.json() as { accessToken: unknown };
		if (typeof token.accessToken !== "string") throw new CliError("auth", "CLI login returned no access token.");
		await writeCliToken(token.accessToken);
		return;
	}
	throw new CliError("auth", "CLI authorization expired. Run smart-deploy login again.");
}

/** Revokes and removes only the stored login; a SMART_DEPLOY_TOKEN belongs to whoever set it. */
export async function logout(): Promise<void> {
	const token = await readStoredCliToken();
	if (token) await fetch(getApiUrl() + "/api/cli/logout", { method: "POST", headers: { Authorization: "Bearer " + token } });
	await clearCliToken();
}
