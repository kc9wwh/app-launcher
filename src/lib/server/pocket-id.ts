import { env } from '$env/dynamic/private';
import * as oidc from 'openid-client';
import { logger } from '$lib/server/logger';
import {
	fetchApps,
	normalizeBaseUrl,
	OAuthTokenCache
} from '$lib/server/pocket-id-api';
import { DEFAULT_ACCESS_TOKEN_LIFETIME_MS } from '$lib/server/token-cookie';

export interface RefreshedUserToken {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
	idToken?: string;
}

export function isOAuthAuthRejection(err: unknown): boolean {
	if (err instanceof oidc.ResponseBodyError) {
		return true;
	}
	const status = (err as { status?: unknown } | null)?.status;
	return status === 400 || status === 401;
}

const deprecationWarnings = new Set<string>();

function warnDeprecationOnce(key: string, context: Record<string, unknown>, message: string) {
	if (deprecationWarnings.has(key)) return;
	deprecationWarnings.add(key);
	logger.warn({ event: key, ...context }, message);
}

export class PocketIDService {
	private static config: oidc.Configuration | null = null;
	private static tokenCache = new OAuthTokenCache();

	static async getConfig() {
		if (this.config) return this.config;

		if (!env.POCKET_ID_URL || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) {
			logger.error(
				{
					config_check: {
						url: !!env.POCKET_ID_URL,
						client_id: !!env.OIDC_CLIENT_ID,
						client_secret: !!env.OIDC_CLIENT_SECRET
					}
				},
				'Missing Pocket ID OIDC configuration'
			);
			throw new Error('Missing Pocket ID OIDC configuration');
		}

		const issuerUrl = new URL(normalizeBaseUrl(env.POCKET_ID_URL));

		try {
			this.config = await oidc.discovery(
				issuerUrl,
				env.OIDC_CLIENT_ID,
				env.OIDC_CLIENT_SECRET
			);
			logger.info(
				{ event: 'oidc_discovery_success', issuer: env.POCKET_ID_URL },
				'Successfully discovered OIDC configuration'
			);
			return this.config;
		} catch (e: any) {
			logger.error(
				{ event: 'oidc_discovery_failed', error: e.message, issuer: env.POCKET_ID_URL },
				'Failed to discover OIDC configuration'
			);
			throw e;
		}
	}

	static getApiResource(): string {
		return `${normalizeBaseUrl(env.POCKET_ID_URL)}/api`;
	}

	static async getAccessToken(forceRefresh = false): Promise<string> {
		return this.tokenCache.get(async () => {
			const config = await this.getConfig();
			const issuer = normalizeBaseUrl(env.POCKET_ID_URL);
			const token = await oidc.clientCredentialsGrant(config, {
				resource: `${issuer}/api`,
				scope: 'clients:read'
			});

			return {
				accessToken: token.access_token,
				expiresInSeconds: token.expiresIn()
			};
		}, forceRefresh);
	}

	static async refreshUserToken(refreshToken: string): Promise<RefreshedUserToken> {
		const config = await this.getConfig();
		const token = await oidc.refreshTokenGrant(config, refreshToken);
		const expiresIn = token.expiresIn();

		return {
			accessToken: token.access_token,
			refreshToken: token.refresh_token ?? refreshToken,
			expiresAt:
				Date.now() +
				(typeof expiresIn === 'number' ? expiresIn * 1000 : DEFAULT_ACCESS_TOKEN_LIFETIME_MS),
			idToken: token.id_token
		};
	}

	static async fetchApps() {
		const baseUrl = normalizeBaseUrl(env.POCKET_ID_URL);
		const apiKey = env.POCKET_ID_API_KEY?.trim() || undefined;

		if (!baseUrl || (!apiKey && (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET))) {
			throw new Error('Missing Pocket ID API configuration');
		}

		const result = await fetchApps({
			baseUrl,
			apiKey,
			getAccessToken: apiKey ? undefined : (forceRefresh) => this.getAccessToken(forceRefresh),
			logger
		});

		if (result.apiVersion === 'v3') {
			if (result.authMode === 'api_key') {
				warnDeprecationOnce(
					'api_key_auth_deprecated',
					{ auth_mode: 'api_key', api_version: result.apiVersion },
					'POCKET_ID_API_KEY is deprecated with Pocket ID 3.x; grant the OIDC client "On behalf of people" -> "My apps" (account:apps) and unset POCKET_ID_API_KEY'
				);
			} else if (result.authMode === 'client_credentials') {
				warnDeprecationOnce(
					'client_credentials_auth_deprecated',
					{ auth_mode: 'client_credentials', api_version: result.apiVersion },
					'Grants via "As itself" (clients:read) are deprecated with Pocket ID 3.x; grant the OIDC client "On behalf of people" -> "My apps" (account:apps) instead'
				);
			}
		}

		return result;
	}

	static async fetchUserApps(getAccessToken: (forceRefresh?: boolean) => Promise<string>) {
		const baseUrl = normalizeBaseUrl(env.POCKET_ID_URL);
		if (!baseUrl) {
			throw new Error('Missing Pocket ID API configuration');
		}

		return fetchApps({
			baseUrl,
			mode: 'user',
			getAccessToken,
			logger
		});
	}
}
