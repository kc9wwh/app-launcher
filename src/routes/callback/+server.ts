import { redirect, error } from '@sveltejs/kit';
import { PocketIDService } from '$lib/server/pocket-id';
import { env } from '$env/dynamic/private';
import * as oidc from 'openid-client';
import type { RequestHandler } from './$types';
import { logger } from '$lib/server/logger';
import crypto from 'node:crypto';

export const GET: RequestHandler = async ({ url, cookies }) => {
	const config = await PocketIDService.getConfig();
    
    const code_verifier = cookies.get('oidc_code_verifier');
    const expected_state = cookies.get('oidc_state');
    
    if (!code_verifier || !expected_state) {
        throw error(400, 'Missing OIDC state or verifier');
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

    const user = {
        sub: claims.sub,
        username: (claims.preferred_username as string) || (claims.name as string) || (claims.sub as string),
        firstName: claims.given_name as string,
        email: claims.email as string,
        groups: (claims.groups as string[]) || [],
        picture: claims.picture as string
    };

    // Sign the session cookie to prevent spoofing
    const sessionData = JSON.stringify(user);
    
    if (!env.AUTH_SECRET) {
        logger.error('AUTH_SECRET is not set. Session cookies cannot be signed securely.');
        throw error(500, 'Server configuration error');
    }

    const signature = crypto.createHmac('sha256', env.AUTH_SECRET).update(sessionData).digest('hex');
    const cookieValue = `${sessionData}.${signature}`;

    // Store signed user info in a cookie
    cookies.set('session', cookieValue, {
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 7 // 1 week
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
                maxAge: 60 * 60 * 24 * 7 // 1 week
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
    cookies.delete('oidc_code_verifier', { path: '/' });
    cookies.delete('oidc_state', { path: '/' });

    logger.info({ 
        event: 'login_success', 
        user: user.username,
        ip: url.searchParams.get('ip') || 'unknown' // Middleware handles actual IP logging
    }, `User ${user.username} successfully logged in`);

	throw redirect(302, '/');
};
