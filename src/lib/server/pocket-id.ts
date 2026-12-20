import { env } from '$env/dynamic/private';
import * as oidc from 'openid-client';
import { logger } from '$lib/server/logger';
import {
	fetchApps,
	normalizeBaseUrl,
	OAuthTokenCache
} from '$lib/server/pocket-id-api';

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

	static async fetchApps() {
		const baseUrl = normalizeBaseUrl(env.POCKET_ID_URL);
		const apiKey = env.POCKET_ID_API_KEY?.trim() || undefined;

		if (!baseUrl || (!apiKey && (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET))) {
			throw new Error('Missing Pocket ID API configuration');
		}

		return fetchApps({
			baseUrl,
			apiKey,
			getAccessToken: apiKey ? undefined : (forceRefresh) => this.getAccessToken(forceRefresh),
			logger
		});
	}
}
