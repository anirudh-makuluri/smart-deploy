import { getApiUrl, readCliToken } from "./auth.js";
import { CliError } from "./output.js";

type GraphQLError = { message: unknown };
type GraphQLResponse<T> = { data: T | null; errors: GraphQLError[] | null };

const AUTH_MESSAGE = /unauthori[sz]ed|not authenticated|not logged in/i;

export function errorForStatus(status: number, message: string): CliError {
	if (status === 401 || status === 403) return new CliError("auth", message);
	if (status === 404) return new CliError("not_found", message);
	return new CliError("platform", message);
}

export async function platformFetch(path: string, init: RequestInit = {}): Promise<Response> {
	const token = await readCliToken();
	if (!token) throw new CliError("auth", "Not logged in. Run smart-deploy login first, or set SMART_DEPLOY_TOKEN.");

	try {
		return await fetch(`${getApiUrl()}${path}`, {
			...init,
			headers: {
				Authorization: `Bearer ${token}`,
				...init.headers,
			},
		});
	} catch {
		throw new CliError("platform", `Could not reach Smart Deploy at ${getApiUrl()}.`);
	}
}

export async function platformJson<T>(path: string, init: RequestInit = {}): Promise<T> {
	const response = await platformFetch(path, init);
	const payload = (await response.json().catch(() => ({}))) as { error: unknown } & T;
	if (!response.ok) {
		const message = typeof payload.error === "string" ? payload.error : `Smart Deploy request failed (${response.status}).`;
		throw errorForStatus(response.status, message);
	}
	return payload;
}

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
	const payload = await platformJson<GraphQLResponse<T>>("/api/graphql", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ query, variables }),
	});
	const error = payload.errors?.find((candidate) => typeof candidate.message === "string");
	if (typeof error?.message === "string" && error.message) {
		throw new CliError(AUTH_MESSAGE.test(error.message) ? "auth" : "platform", error.message);
	}
	if (!payload.data) throw new CliError("platform", "Smart Deploy returned no data.");
	return payload.data;
}
