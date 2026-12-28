import { isOAuthAuthRejection, PocketIDService } from '$lib/server/pocket-id';
import { mapAccessibleApps } from '$lib/server/apps';
import {
	isAccessTokenFresh,
	sealTokenPayload,
	unsealTokenPayload
} from '$lib/server/token-cookie';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/server/logger';
import { fail, isRedirect, redirect, type Cookies } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

const TOKEN_MAX_AGE = 60 * 60 * 24 * 7; // 1 week
const TOKEN_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	secure: true,
	sameSite: 'lax' as const,
	maxAge: TOKEN_MAX_AGE
};

function clearAuthCookies(cookies: Cookies) {
	cookies.delete('session', { path: '/' });
	cookies.delete('oidc_tokens', { path: '/' });
	cookies.delete('oidc_id_token', { path: '/' });
}

export const load: PageServerLoad = async ({ locals, cookies }) => {
	if (!locals.isAuthenticated || !locals.user) {
		return { apps: [] };
	}

	const apiKey = env.POCKET_ID_API_KEY?.trim() || undefined;
	const authMode = locals.user.authMode;

	try {
		let response: Awaited<ReturnType<typeof PocketIDService.fetchApps>>;

		if (apiKey) {
			response = await PocketIDService.fetchApps();
		} else if (authMode === 'user') {
			const tokenPayload = unsealTokenPayload(cookies.get('oidc_tokens'), env.AUTH_SECRET || '');
			if (!tokenPayload || (!tokenPayload.accessToken && !tokenPayload.refreshToken)) {
				clearAuthCookies(cookies);
				throw redirect(302, '/login');
			}

			let currentTokens = tokenPayload;

			const getAccessToken = async (forceRefresh = false): Promise<string> => {
				if (!forceRefresh && isAccessTokenFresh(currentTokens)) {
					return currentTokens.accessToken!;
				}

				if (!currentTokens.refreshToken) {
					if (!forceRefresh && currentTokens.accessToken) {
						return currentTokens.accessToken;
					}
					const err = new Error('Pocket ID session expired') as Error & { requiresLogin?: boolean };
					err.requiresLogin = true;
					throw err;
				}

				let refreshed;
				try {
					refreshed = await PocketIDService.refreshUserToken(currentTokens.refreshToken);
				} catch (e: any) {
					logger.warn(
						{ event: 'user_token_refresh_failed', error: e?.message ?? String(e) },
						'Failed to refresh user-delegated Pocket ID token'
					);
					if (isOAuthAuthRejection(e)) {
						const err = new Error(e?.message || 'Failed to refresh Pocket ID session') as Error & {
							requiresLogin?: boolean;
						};
						err.requiresLogin = true;
						throw err;
					}
					throw e;
				}

				currentTokens = {
					accessToken: refreshed.accessToken,
					refreshToken: refreshed.refreshToken ?? currentTokens.refreshToken,
					expiresAt: refreshed.expiresAt
				};
				const sealed = sealTokenPayload(currentTokens, env.AUTH_SECRET || '');
				if (sealed) {
					cookies.set('oidc_tokens', sealed, TOKEN_COOKIE_OPTIONS);
				} else {
					logger.warn(
						{ event: 'oauth_token_cookie_too_large' },
						'Refreshed OAuth tokens too large to store in cookie; keeping tokens in memory for this request'
					);
				}

				if (refreshed.idToken) {
					const idTokenBytes = Buffer.byteLength(refreshed.idToken, 'utf8');
					if (idTokenBytes < 3800) {
						cookies.set('oidc_id_token', refreshed.idToken, TOKEN_COOKIE_OPTIONS);
					} else {
						logger.warn(
							{ event: 'id_token_cookie_too_large', bytes: idTokenBytes },
							'ID token too large to store in cookie; RP-initiated logout will omit id_token_hint'
						);
						cookies.delete('oidc_id_token', { path: '/' });
					}
				}

				return refreshed.accessToken;
			};

			response = await PocketIDService.fetchUserApps(getAccessToken);
		} else if (authMode === 'legacy') {
			response = await PocketIDService.fetchApps();
		} else {
			// Pre-upgrade session cookie without an auth mode; re-negotiate auth mode via login.
			throw redirect(302, '/login');
		}

		// Handle the {"data": [...]} wrapper
		const allApps = Array.isArray(response) ? response : response.data || [];

		if (!Array.isArray(allApps)) {
			logger.error(
				{
					event: 'api_data_format_error',
					response
				},
				'Pocket ID API returned unexpected format'
			);
			throw new Error('API returned unexpected data format.');
		}

		const apiVersion = Array.isArray(response) ? 'v3' : response.apiVersion;
		const currentClientId = env.OIDC_CLIENT_ID;

		const processedApps = mapAccessibleApps(allApps, {
			apiVersion,
			baseUrl: env.POCKET_ID_URL || '',
			currentClientId,
			userGroups: locals.user.groups ?? []
		});

		if (cookies.get('oidc_legacy_rechecked')) {
			cookies.delete('oidc_legacy_rechecked', { path: '/' });
		}

		logger.info(
			{
				user: locals.user.username,
				processed_app_count: processedApps.length,
				api_version: apiVersion,
				auth_mode: authMode ?? (apiKey ? 'api_key' : 'unknown')
			},
			'Dashboard loaded for user'
		);

		return {
			apps: processedApps,
			user: locals.user
		};
	} catch (e: any) {
		if (isRedirect(e)) {
			throw e;
		}

		if (!apiKey && authMode === 'user' && (e?.requiresLogin || e?.status === 401)) {
			logger.warn(
				{
					event: 'dashboard_session_expired',
					user: locals.user.username,
					error: e?.message ?? String(e)
				},
				'Pocket ID user session expired; redirecting to login'
			);
			clearAuthCookies(cookies);
			throw redirect(302, '/login');
		}

		if (!apiKey && authMode === 'legacy' && cookies.get('oidc_legacy_rechecked') !== '1') {
			logger.warn(
				{
					event: 'legacy_auth_recheck',
					user: locals.user.username,
					error: e?.message ?? String(e)
				},
				'Legacy Pocket ID auth failed; re-checking OAuth mode via login'
			);
			cookies.set('oidc_legacy_rechecked', '1', {
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'lax',
				maxAge: 60
			});
			throw redirect(302, '/login');
		}

		logger.error(
			{
				event: 'dashboard_load_failed',
				user: locals.user.username,
				auth_mode: authMode ?? (apiKey ? 'api_key' : 'unknown'),
				error: e?.message ?? String(e)
			},
			'Failed to load dashboard apps'
		);

		let message = e?.message || 'Could not load applications';
		if (!apiKey && authMode === 'legacy') {
			message = `${message}. Grant the launcher client "On behalf of people" > "My apps" (account:apps) in Pocket ID, or set POCKET_ID_API_KEY when using Pocket ID 2.x.`;
		}

		return {
			apps: [],
			user: locals.user,
			error: message
		};
	}
};

export const actions = {
	reportIssue: async ({ request, locals }: { request: Request; locals: App.Locals }) => {
		const data = await request.formData();
		const selectedApps = data.getAll('apps');
		const description = data.get('description');
		const userName = locals.user?.name || locals.user?.username || 'A User';

		// Validate input
		if (!description || selectedApps.length === 0) {
			return fail(400, { error: 'Please select an app and provide a description.' });
		}

		// Build Discord payload
		let content = `🚨 **New Support Ticket from ${userName}** 🚨\n\n`;
		if (env.DISCORD_USER_ID) {
			content += `<@${env.DISCORD_USER_ID}>\n\n`;
		}
		content += `**Affected Apps:** ${selectedApps.join(', ')}\n`;
		content += `**Description:**\n> ${description.toString().replace(/\n/g, '\n> ')}\n`;

		// Send to Discord
		if (env.DISCORD_WEBHOOK_URL) {
			try {
				await fetch(env.DISCORD_WEBHOOK_URL, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ content })
				});
			} catch (error) {
				console.error('Failed to send Discord webhook:', error);
				return fail(500, { error: 'Failed to submit ticket. Please try again later.' });
			}
		} else {
			console.warn('Ticket submitted, but no Discord webhook URL is configured.');
		}

		return { success: true };
	}
};
