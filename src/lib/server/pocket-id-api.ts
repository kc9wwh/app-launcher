export type PocketIDApiVersion = 'v3' | 'v2';
export type FetchAppsMode = 'user' | 'admin';
export type FetchAppsAuthMode = 'user' | 'client_credentials' | 'api_key';

export interface PocketIDUserGroup {
	id?: string;
	name: string;
	friendlyName?: string;
}

export interface PocketIDClient {
	id: string;
	name: string;
	launchURL?: string | null;
	url?: string | null;
	description?: string;
	hasLogo?: boolean;
	hasDarkLogo?: boolean;
	disabled?: boolean;
	isGroupRestricted?: boolean;
	allowedUserGroups?: PocketIDUserGroup[];
	clientType?: string;
	lastUsedAt?: string | null;
}

export interface PocketIDPagination {
	page?: number;
	limit?: number;
	total?: number;
	totalPages?: number;
}

export interface FetchAppsResult {
	data: PocketIDClient[];
	apiVersion: PocketIDApiVersion;
	authMode?: FetchAppsAuthMode;
}

export interface PocketIDLogger {
	debug: (obj: Record<string, unknown>, msg: string) => void;
	info: (obj: Record<string, unknown>, msg: string) => void;
	warn: (obj: Record<string, unknown>, msg: string) => void;
	error: (obj: Record<string, unknown>, msg: string) => void;
}

export interface FetchAppsOptions {
	baseUrl: string;
	apiKey?: string;
	mode?: FetchAppsMode;
	getAccessToken?: (forceRefresh?: boolean) => Promise<string>;
	fetchImpl?: typeof fetch;
	logger?: PocketIDLogger;
}

export interface TokenGrantResult {
	accessToken: string;
	expiresInSeconds?: number;
}

const PAGE_LIMIT = 100;

const noop = () => {};
const defaultLogger: PocketIDLogger = {
	debug: noop,
	info: noop,
	warn: noop,
	error: noop
};

let cachedApiVersion: PocketIDApiVersion | null = null;

export function resetApiVersionCache(): void {
	cachedApiVersion = null;
}

export function normalizeBaseUrl(url: string | null | undefined): string {
	return (url ?? '').trim().replace(/\/+$/, '');
}

export function encodeClientIdParam(id: string): string {
	if (/^[a-zA-Z0-9._-]+$/.test(id) && id !== '.' && id !== '..') {
		return id;
	}
	return `~${Buffer.from(id, 'utf8').toString('base64url')}`;
}

export function formatPocketIDError(status: number, statusText: string, body: string): string {
	const fallback = statusText || 'Request failed';
	let message = fallback;
	let code: string | undefined;
	let requiredScope: string | undefined;

	const trimmed = (body ?? '').trim();
	if (trimmed) {
		try {
			const parsed = JSON.parse(trimmed);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				const detail = typeof parsed.detail === 'string' ? parsed.detail.trim() : '';
				const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
				const legacyError = typeof parsed.error === 'string' ? parsed.error.trim() : '';
				message = detail || title || legacyError || fallback;
				if (typeof parsed.code === 'string' && parsed.code.trim()) {
					code = parsed.code.trim();
				}
				const scope = parsed.details?.required_scope;
				if (Array.isArray(scope)) {
					const joined = scope.filter((s): s is string => typeof s === 'string').join(' ').trim();
					if (joined) requiredScope = joined;
				} else if (typeof scope === 'string' && scope.trim()) {
					requiredScope = scope.trim();
				}
			} else {
				message = trimmed;
			}
		} catch {
			message = trimmed;
		}
	}

	let formatted = `Pocket ID API error (${status}): ${message}`;
	if (code) formatted += ` [${code}]`;
	if (requiredScope) formatted += ` (required scope: ${requiredScope})`;
	return formatted;
}

export class OAuthTokenCache {
	private cached: { accessToken: string; expiresAt: number } | null = null;
	private readonly bufferMs: number;
	private readonly now: () => number;

	constructor(options: { bufferMs?: number; now?: () => number } = {}) {
		this.bufferMs = options.bufferMs ?? 60_000;
		this.now = options.now ?? Date.now;
	}

	getCached(): string | null {
		if (this.cached && this.now() < this.cached.expiresAt) {
			return this.cached.accessToken;
		}
		return null;
	}

	clear(): void {
		this.cached = null;
	}

	async get(fetchToken: () => Promise<TokenGrantResult>, forceRefresh = false): Promise<string> {
		if (!forceRefresh) {
			const cached = this.getCached();
			if (cached) return cached;
		}

		const now = this.now();
		const result = await fetchToken();
		const lifetimeMs =
			typeof result.expiresInSeconds === 'number' ? result.expiresInSeconds * 1000 : 300_000;
		this.cached = {
			accessToken: result.accessToken,
			expiresAt: now + Math.max(0, lifetimeMs - this.bufferMs)
		};
		return result.accessToken;
	}
}

function clientsEndpoint(baseUrl: string, version: PocketIDApiVersion): string {
	return version === 'v3' ? `${baseUrl}/api/admin/clients` : `${baseUrl}/api/oidc/clients`;
}

function userClientsEndpoint(baseUrl: string, page: number): string {
	return `${baseUrl}/api/users/me/clients?filters[hasLaunchURL]=true&pagination[page]=${page}&pagination[limit]=${PAGE_LIMIT}`;
}

export async function fetchApps(options: FetchAppsOptions): Promise<FetchAppsResult> {
	const baseUrl = normalizeBaseUrl(options.baseUrl);
	const apiKey = options.apiKey?.trim() || undefined;
	const mode: FetchAppsMode = options.mode ?? 'admin';
	const userMode = mode === 'user';
	const getAccessToken = options.getAccessToken;

	if (!baseUrl || (userMode ? !getAccessToken : !apiKey && !getAccessToken)) {
		throw new Error('Missing Pocket ID API configuration');
	}

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const logger = options.logger ?? defaultLogger;
	const useApiKey = !userMode && Boolean(apiKey);

	const authMode: FetchAppsAuthMode = userMode
		? 'user'
		: useApiKey
			? 'api_key'
			: 'client_credentials';

	const candidates: PocketIDApiVersion[] = [];
	if (userMode) {
		candidates.push('v3');
	} else if (useApiKey) {
		if (cachedApiVersion === 'v2') {
			candidates.push('v2', 'v3');
		} else {
			candidates.push('v3', 'v2');
		}
	} else {
		candidates.push('v3');
	}

	const authHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
		if (useApiKey) {
			return { 'X-API-Key': apiKey! };
		}
		const token = await getAccessToken!(forceRefresh);
		return { Authorization: `Bearer ${token}` };
	};

	const requestPage = async (version: PocketIDApiVersion, page: number): Promise<Response> => {
		const url = userMode
			? userClientsEndpoint(baseUrl, page)
			: `${clientsEndpoint(baseUrl, version)}?pagination[page]=${page}&pagination[limit]=${PAGE_LIMIT}`;
		logger.debug(
			{ event: 'api_fetch_page', page, limit: PAGE_LIMIT, url, api_version: version, auth_mode: authMode },
			`Fetching page ${page} from Pocket ID`
		);

		const fetchPage = async (forceRefresh: boolean) => {
			const headers = await authHeaders(forceRefresh);
			return fetchImpl(url, { headers });
		};

		let response = await fetchPage(false);
		if (response.status === 401 && !useApiKey) {
			logger.warn(
				{ event: 'api_auth_retry', status: 401, url, api_version: version, auth_mode: authMode },
				'Pocket ID API rejected OAuth token; refreshing and retrying once'
			);
			response = await fetchPage(true);
		}
		return response;
	};

	let version: PocketIDApiVersion | undefined;
	let page = 1;
	const allClients: PocketIDClient[] = [];

	try {
		while (true) {
			let response: Response | undefined;

			if (page === 1 && !version) {
				for (let i = 0; i < candidates.length; i++) {
					const candidate = candidates[i];
					response = await requestPage(candidate, page);
					if (response.ok) {
						version = candidate;
						if (!userMode) {
							cachedApiVersion = candidate;
						}
						break;
					}
					if (response.status === 404 && i < candidates.length - 1) {
						logger.warn(
							{
								event: 'api_version_fallback',
								from: candidate,
								to: candidates[i + 1],
								status: 404
							},
							`Pocket ID ${candidate} clients endpoint not found; falling back to ${candidates[i + 1]}`
						);
						continue;
					}
					break;
				}
			} else {
				response = await requestPage(version!, page);
			}

			if (!response) {
				throw new Error('Pocket ID API request failed');
			}

			if (!response.ok) {
				const text = await response.text().catch(() => '');
				const message = formatPocketIDError(response.status, response.statusText, text);
				logger.warn(
					{ event: 'api_fetch_error', status: response.status, url: response.url, auth_mode: authMode },
					message
				);
				const apiError = new Error(message) as Error & { status?: number };
				apiError.status = response.status;
				throw apiError;
			}

			const data = await response.json();
			const clients: PocketIDClient[] = Array.isArray(data)
				? data
				: Array.isArray(data?.data)
					? data.data
					: [];
			const pagination: PocketIDPagination | undefined = data?.pagination;

			logger.debug(
				{
					event: 'api_fetch_page_result',
					page,
					clients_on_page: clients.length,
					client_names: clients.map((c) => c.name),
					pagination,
					api_version: version,
					auth_mode: authMode
				},
				`Page ${page}: received ${clients.length} clients`
			);

			allClients.push(...clients);

			if (!pagination || clients.length < PAGE_LIMIT || page >= (pagination.totalPages || page)) {
				break;
			}
			page++;
		}

		logger.info(
			{
				event: 'api_fetch_success',
				total_app_count: allClients.length,
				all_app_names: allClients.map((c) => c.name),
				api_version: version,
				auth_mode: authMode
			},
			`Successfully fetched all ${allClients.length} applications`
		);

		return { data: allClients, apiVersion: version ?? 'v3', authMode };
	} catch (e: any) {
		logger.error(
			{ event: 'api_fetch_failed', error: e?.message ?? String(e), page },
			'Failed to fetch applications from Pocket ID'
		);
		throw e;
	}
}
