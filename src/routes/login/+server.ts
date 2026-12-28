import { redirect } from '@sveltejs/kit';
import { PocketIDService } from '$lib/server/pocket-id';
import { normalizeBaseUrl } from '$lib/server/pocket-id-api';
import { env as privateEnv } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import * as oidc from 'openid-client';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies }) => {
	const config = await PocketIDService.getConfig();

	const code_verifier = oidc.randomPKCECodeVerifier();
	const code_challenge = await oidc.calculatePKCECodeChallenge(code_verifier);
	const state = oidc.randomState();

	cookies.set('oidc_code_verifier', code_verifier, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60 * 5 });
	cookies.set('oidc_state', state, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60 * 5 });

	const baseUrl = normalizeBaseUrl(publicEnv.PUBLIC_APP_URL || privateEnv.PUBLIC_APP_URL || '');
	const redirectUri = `${baseUrl}/callback`;

	const hasApiKey = Boolean(privateEnv.POCKET_ID_API_KEY?.trim());
	const hasFallback = cookies.get('oidc_auth_fallback') === '1';

	let authMode: 'user' | 'legacy' | 'api_key';
	let scope = 'openid profile email groups';
	let resource: string | undefined;

	if (hasApiKey) {
		authMode = 'api_key';
		if (hasFallback) {
			cookies.delete('oidc_auth_fallback', { path: '/' });
		}
	} else if (hasFallback) {
		cookies.delete('oidc_auth_fallback', { path: '/' });
		authMode = 'legacy';
	} else {
		authMode = 'user';
		scope = 'openid profile email groups account:apps';
		resource = PocketIDService.getApiResource();
	}

	cookies.set('oidc_auth_mode', authMode, {
		path: '/',
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		maxAge: 60 * 5
	});

	const parameters: Record<string, string> = {
		redirect_uri: redirectUri,
		scope,
		state,
		code_challenge,
		code_challenge_method: 'S256'
	};
	if (resource) {
		parameters.resource = resource;
	}

	const authUrl = oidc.buildAuthorizationUrl(config, parameters);
	throw redirect(302, authUrl.toString());
};
