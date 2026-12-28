import { redirect, error } from '@sveltejs/kit';
import { PocketIDService } from '$lib/server/pocket-id';
import {
	DEFAULT_ACCESS_TOKEN_LIFETIME_MS,
	sealTokenPayload
} from '$lib/server/token-cookie';
import { env } from '$env/dynamic/private';
import * as oidc from 'openid-client';
import type { RequestHandler } from './$types';
import { logger } from '$lib/server/logger';
import crypto from 'node:crypto';

type AuthMode = 'user' | 'legacy' | 'api_key';

const FALLBACK_OAUTH_ERRORS = new Set(['invalid_request', 'invalid_scope', 'invalid_target']);
const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 1 week

function parseAuthMode(value: string | undefined): AuthMode | undefined {
	return value === 'user' || value === 'legacy' || value === 'api_key' ? value : undefined;
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	const config = await PocketIDService.getConfig();

	const code_verifier = cookies.get('oidc_code_verifier');
	const expected_state = cookies.get('oidc_state');

	if (!code_verifier || !expected_state) {
		throw error(400, 'Missing OIDC state or verifier');
	}

	const activeAuthMode = parseAuthMode(cookies.get('oidc_auth_mode'));
	const clearTemporaryCookies = () => {
		cookies.delete('oidc_code_verifier', { path: '/' });
		cookies.delete('oidc_state', { path: '/' });
		cookies.delete('oidc_auth_mode', { path: '/' });
	};

	const oauthError = url.searchParams.get('error');
	if (oauthError) {
		const errorDescription = url.searchParams.get('error_description') || undefined;
		if (url.searchParams.get('state') !== expected_state) {
			clearTemporaryCookies();
			cookies.delete('oidc_auth_fallback', { path: '/' });
			throw error(400, 'Invalid OIDC state');
		}

		if (activeAuthMode === 'user' && FALLBACK_OAUTH_ERRORS.has(oauthError)) {
			logger.warn(
				{ event: 'oauth_user_scope_fallback', error: oauthError, error_description: errorDescription },
				'Pocket ID rejected user-scoped OAuth request; retrying with legacy client credentials'
			);
			clearTemporaryCookies();
			cookies.set('oidc_auth_fallback', '1', {
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'lax',
				maxAge: 60
			});
			throw redirect(302, '/login');
		}

		clearTemporaryCookies();
		cookies.delete('oidc_auth_fallback', { path: '/' });
		logger.warn(
			{ event: 'oauth_authorization_error', error: oauthError, error_description: errorDescription },
			'Pocket ID returned an OAuth authorization error'
		);
		throw error(400, errorDescription || oauthError);
	}

	const currentUrl = new URL(url.href);
	const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
		pkceCodeVerifier: code_verifier,
		expectedState: expected_state
	});

	const claims = tokens.claims();
	if (!claims) {
		throw error(500, 'No claims found in ID token');
	}

	if (!env.AUTH_SECRET) {
		logger.error('AUTH_SECRET is not set. Session cookies cannot be signed securely.');
		throw error(500, 'Server configuration error');
	}

	let authMode: AuthMode =
		activeAuthMode ?? (env.POCKET_ID_API_KEY?.trim() ? 'api_key' : 'legacy');

	// Store encrypted user-delegated tokens for user-scoped API access before signing session
	if (authMode === 'user' && tokens.access_token) {
		const expiresIn = tokens.expiresIn();
		const expiresAt =
			Date.now() +
			(typeof expiresIn === 'number' ? expiresIn * 1000 : DEFAULT_ACCESS_TOKEN_LIFETIME_MS);
		const sealedTokens = sealTokenPayload(
			{
				accessToken: tokens.access_token,
				refreshToken: tokens.refresh_token,
				expiresAt
			},
			env.AUTH_SECRET
		);
		if (sealedTokens) {
			cookies.set('oidc_tokens', sealedTokens, {
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'lax',
				maxAge: SESSION_MAX_AGE
			});
		} else {
			logger.warn(
				{ event: 'oauth_token_cookie_too_large' },
				'OAuth tokens too large to store in cookie; falling back to legacy mode'
			);
			cookies.delete('oidc_tokens', { path: '/' });
			authMode = 'legacy';
		}
	} else {
		cookies.delete('oidc_tokens', { path: '/' });
	}

	const user = {
		sub: claims.sub,
		username: (claims.preferred_username as string) || (claims.name as string) || (claims.sub as string),
		firstName: claims.given_name as string,
		email: claims.email as string,
		groups: (claims.groups as string[]) || [],
		picture: claims.picture as string,
		authMode
	};

	// Sign the session cookie to prevent spoofing
	const sessionData = JSON.stringify(user);
	const signature = crypto.createHmac('sha256', env.AUTH_SECRET).update(sessionData).digest('hex');
	const cookieValue = `${sessionData}.${signature}`;

	// Store signed user info in a cookie
	cookies.set('session', cookieValue, {
		path: '/',
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		maxAge: SESSION_MAX_AGE
	});

	// Keep the ID token for RP-initiated logout (Pocket ID 3.x requires id_token_hint)
	const idToken = tokens.id_token;
	if (idToken) {
		const idTokenBytes = Buffer.byteLength(idToken, 'utf8');
		if (idTokenBytes < 3800) {
			cookies.set('oidc_id_token', idToken, {
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'lax',
				maxAge: SESSION_MAX_AGE
			});
		} else {
			logger.warn(
				{ event: 'id_token_cookie_too_large', bytes: idTokenBytes },
				'ID token too large to store in cookie; RP-initiated logout will omit id_token_hint'
			);
			cookies.delete('oidc_id_token', { path: '/' });
		}
	} else {
		cookies.delete('oidc_id_token', { path: '/' });
	}

	// Cleanup OIDC cookies
	clearTemporaryCookies();
	cookies.delete('oidc_auth_fallback', { path: '/' });
	if (authMode !== 'legacy') {
		cookies.delete('oidc_legacy_rechecked', { path: '/' });
	}

	logger.info(
		{
			event: 'login_success',
			user: user.username,
			auth_mode: authMode,
			ip: url.searchParams.get('ip') || 'unknown' // Middleware handles actual IP logging
		},
		`User ${user.username} successfully logged in`
	);

	throw redirect(302, '/');
};
