import { redirect } from '@sveltejs/kit';
import { PocketIDService } from '$lib/server/pocket-id';
import { normalizeBaseUrl } from '$lib/server/pocket-id-api';
import { env as publicEnv } from '$env/dynamic/public';
import { env as privateEnv } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ cookies, locals }) => {
    const username = locals.user?.username || 'unknown';
	cookies.delete('session', { path: '/' });
    cookies.delete('oidc_tokens', { path: '/' });
    cookies.delete('oidc_auth_mode', { path: '/' });
    cookies.delete('oidc_auth_fallback', { path: '/' });
    cookies.delete('oidc_legacy_rechecked', { path: '/' });

    const idToken = cookies.get('oidc_id_token');
    cookies.delete('oidc_id_token', { path: '/' });

    const { logger } = await import('$lib/server/logger');
    logger.info({ event: 'logout', user: username }, `User ${username} logged out`);

    let logoutRedirectUrl: string | null = null;
    try {
        const config = await PocketIDService.getConfig();
        const endSessionEndpoint = config.serverMetadata().end_session_endpoint;

        if (endSessionEndpoint) {
            const logoutUrl = new URL(endSessionEndpoint);
            if (idToken) {
                logoutUrl.searchParams.set('id_token_hint', idToken);
            }
            if (privateEnv.OIDC_CLIENT_ID) {
                logoutUrl.searchParams.set('client_id', privateEnv.OIDC_CLIENT_ID);
            }
            const appUrl = normalizeBaseUrl(
                publicEnv.PUBLIC_APP_URL || privateEnv.PUBLIC_APP_URL || ''
            );
            if (appUrl) {
                logoutUrl.searchParams.set('post_logout_redirect_uri', appUrl);
            }
            logoutRedirectUrl = logoutUrl.toString();
        }
    } catch (e: any) {
        logger.warn(
            { event: 'logout_oidc_config_failed', error: e?.message ?? String(e) },
            'Failed to load OIDC configuration for logout; redirecting locally'
        );
    }

    if (logoutRedirectUrl) {
        throw redirect(302, logoutRedirectUrl);
    }

	throw redirect(302, '/');
};
