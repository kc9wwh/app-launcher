import crypto from 'node:crypto';

export interface UserTokenPayload {
	accessToken?: string;
	refreshToken?: string;
	expiresAt: number;
}

export const MAX_TOKEN_COOKIE_BYTES = 3800;
export const DEFAULT_ACCESS_TOKEN_LIFETIME_MS = 300_000;

const KEY_INFO = 'pocket-id-app-launcher:oauth-tokens:v1';
const TOKEN_VERSION = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function deriveKey(authSecret: string): Buffer {
	return Buffer.from(
		crypto.hkdfSync(
			'sha256',
			Buffer.from(authSecret, 'utf8'),
			Buffer.alloc(0),
			KEY_INFO,
			32
		)
	);
}

function sealRaw(payload: UserTokenPayload, key: Buffer): string {
	const iv = crypto.randomBytes(IV_BYTES);
	const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(JSON.stringify(payload), 'utf8'),
		cipher.final()
	]);
	const tag = cipher.getAuthTag();

	return [
		TOKEN_VERSION,
		iv.toString('base64url'),
		ciphertext.toString('base64url'),
		tag.toString('base64url')
	].join('.');
}

export function sealTokenPayload(payload: UserTokenPayload, authSecret: string): string | null {
	if (!authSecret) {
		throw new Error('AUTH_SECRET is required to seal OAuth tokens');
	}

	const key = deriveKey(authSecret);
	const sealed = sealRaw(payload, key);
	if (Buffer.byteLength(sealed, 'utf8') <= MAX_TOKEN_COOKIE_BYTES) {
		return sealed;
	}

	// The sealed payload is too large for a cookie; keep only the refresh token so
	// the access token can be refreshed on demand.
	if (!payload.refreshToken) {
		return null;
	}

	const refreshOnly = sealRaw({ refreshToken: payload.refreshToken, expiresAt: 0 }, key);
	if (Buffer.byteLength(refreshOnly, 'utf8') <= MAX_TOKEN_COOKIE_BYTES) {
		return refreshOnly;
	}

	return null;
}

export function unsealTokenPayload(
	sealed: string | null | undefined,
	authSecret: string
): UserTokenPayload | null {
	if (!sealed || !authSecret) {
		return null;
	}

	const parts = sealed.split('.');
	if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) {
		return null;
	}

	const [, ivPart, ciphertextPart, tagPart] = parts;
	if (!BASE64URL_PATTERN.test(ivPart) || !BASE64URL_PATTERN.test(ciphertextPart) || !BASE64URL_PATTERN.test(tagPart)) {
		return null;
	}

	try {
		const iv = Buffer.from(ivPart, 'base64url');
		const ciphertext = Buffer.from(ciphertextPart, 'base64url');
		const tag = Buffer.from(tagPart, 'base64url');
		if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
			return null;
		}

		const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(authSecret), iv);
		decipher.setAuthTag(tag);
		const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
		const parsed = JSON.parse(plaintext);

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null;
		}
		if (typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt)) {
			return null;
		}
		if (parsed.accessToken !== undefined && typeof parsed.accessToken !== 'string') {
			return null;
		}
		if (parsed.refreshToken !== undefined && typeof parsed.refreshToken !== 'string') {
			return null;
		}

		const payload: UserTokenPayload = { expiresAt: parsed.expiresAt };
		if (typeof parsed.accessToken === 'string') {
			payload.accessToken = parsed.accessToken;
		}
		if (typeof parsed.refreshToken === 'string') {
			payload.refreshToken = parsed.refreshToken;
		}
		return payload;
	} catch {
		return null;
	}
}

export function isAccessTokenFresh(
	payload: UserTokenPayload | null | undefined,
	bufferMs = 60_000,
	now = Date.now()
): boolean {
	if (!payload?.accessToken) {
		return false;
	}
	return now < payload.expiresAt - bufferMs;
}
