import test from 'node:test';
import assert from 'node:assert/strict';
import {
	isAccessTokenFresh,
	MAX_TOKEN_COOKIE_BYTES,
	sealTokenPayload,
	unsealTokenPayload
} from '../src/lib/server/token-cookie.ts';

const SECRET = 'test-auth-secret-for-token-cookie';
const payload = {
	accessToken: 'access-token-value',
	refreshToken: 'refresh-token-value',
	expiresAt: 1_800_000_000_000
};

test('sealTokenPayload and unsealTokenPayload round-trip a payload', () => {
	const sealed = sealTokenPayload(payload, SECRET);
	assert.notEqual(sealed, null);
	assert.match(sealed!, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
	assert.ok(Buffer.byteLength(sealed!, 'utf8') <= MAX_TOKEN_COOKIE_BYTES);
	assert.deepEqual(unsealTokenPayload(sealed, SECRET), payload);
});

test('unsealTokenPayload supports payloads without optional token fields', () => {
	const sealed = sealTokenPayload({ expiresAt: 123 }, SECRET);
	assert.deepEqual(unsealTokenPayload(sealed, SECRET), { expiresAt: 123 });
});

test('unsealTokenPayload rejects tampered IV, ciphertext, and auth tag', () => {
	const sealed = sealTokenPayload(payload, SECRET);
	assert.notEqual(sealed, null);
	const parts = sealed!.split('.');

	for (const index of [1, 2, 3]) {
		const tampered = [...parts];
		const part = tampered[index];
		tampered[index] = (part[0] === 'A' ? 'B' : 'A') + part.slice(1);
		assert.equal(unsealTokenPayload(tampered.join('.'), SECRET), null);
	}
});

test('unsealTokenPayload rejects a wrong secret', () => {
	const sealed = sealTokenPayload(payload, SECRET);
	assert.equal(unsealTokenPayload(sealed, 'another-secret'), null);
});

test('unsealTokenPayload rejects malformed input', () => {
	const sealed = sealTokenPayload(payload, SECRET);
	assert.notEqual(sealed, null);
	const parts = sealed!.split('.');

	assert.equal(unsealTokenPayload(undefined, SECRET), null);
	assert.equal(unsealTokenPayload(null, SECRET), null);
	assert.equal(unsealTokenPayload('', SECRET), null);
	assert.equal(unsealTokenPayload('v2.' + parts.slice(1).join('.'), SECRET), null);
	assert.equal(unsealTokenPayload(parts.slice(0, 3).join('.'), SECRET), null);
	assert.equal(unsealTokenPayload('v1.not!base64.*.*', SECRET), null);
	assert.equal(unsealTokenPayload('v1.' + parts[1] + '..' + parts[3], SECRET), null);
	assert.equal(unsealTokenPayload(sealed, ''), null);
});

test('sealTokenPayload rejects a missing secret', () => {
	assert.throws(() => sealTokenPayload(payload, ''), /AUTH_SECRET/);
});

test('unsealTokenPayload rejects malformed payload shapes', () => {
	const sealed = sealTokenPayload({ expiresAt: 'not-a-number' } as any, SECRET);
	assert.equal(unsealTokenPayload(sealed, SECRET), null);

	const sealedBadToken = sealTokenPayload({ expiresAt: 123, accessToken: 5 } as any, SECRET);
	assert.equal(unsealTokenPayload(sealedBadToken, SECRET), null);
});

test('isAccessTokenFresh respects the expiry buffer', () => {
	const now = 1_000_000;
	assert.equal(isAccessTokenFresh(null, 60_000, now), false);
	assert.equal(isAccessTokenFresh({ expiresAt: now + 61_000 }, 60_000, now), false);
	assert.equal(
		isAccessTokenFresh({ accessToken: 'token', expiresAt: now + 60_001 }, 60_000, now),
		true
	);
	assert.equal(
		isAccessTokenFresh({ accessToken: 'token', expiresAt: now + 60_000 }, 60_000, now),
		false
	);
	assert.equal(isAccessTokenFresh({ accessToken: 'token', expiresAt: 0 }, 60_000, now), false);
});

test('sealTokenPayload falls back to refresh token only when too large for a cookie', () => {
	const huge = {
		accessToken: 'a'.repeat(4000),
		refreshToken: 'refresh-token-value',
		expiresAt: 1_800_000_000_000
	};
	const sealed = sealTokenPayload(huge, SECRET);

	assert.notEqual(sealed, null);
	assert.ok(Buffer.byteLength(sealed!, 'utf8') <= MAX_TOKEN_COOKIE_BYTES);
	assert.deepEqual(unsealTokenPayload(sealed, SECRET), {
		refreshToken: 'refresh-token-value',
		expiresAt: 0
	});
});

test('sealTokenPayload returns null when oversized without a refresh token', () => {
	const huge = {
		accessToken: 'a'.repeat(4000),
		expiresAt: 1_800_000_000_000
	};
	assert.equal(sealTokenPayload(huge, SECRET), null);
});

test('sealTokenPayload returns null when refresh token itself exceeds cookie limit', () => {
	const huge = {
		accessToken: 'a'.repeat(4000),
		refreshToken: 'r'.repeat(4000),
		expiresAt: 1_800_000_000_000
	};
	assert.equal(sealTokenPayload(huge, SECRET), null);
});
