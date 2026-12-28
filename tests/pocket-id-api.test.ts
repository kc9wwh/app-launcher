import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
	encodeClientIdParam,
	fetchApps,
	formatPocketIDError,
	normalizeBaseUrl,
	OAuthTokenCache,
	resetApiVersionCache
} from '../src/lib/server/pocket-id-api.ts';

type FetchCall = { url: string; headers: Record<string, string> };

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function mockFetch(handler: (call: FetchCall) => Response | Promise<Response>) {
	const calls: FetchCall[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const call = { url, headers };
		calls.push(call);
		return handler(call);
	}) as typeof fetch;
	return { calls, fetchImpl };
}

test('normalizeBaseUrl trims whitespace and trailing slashes', () => {
	assert.equal(normalizeBaseUrl('https://auth.example.com/'), 'https://auth.example.com');
	assert.equal(normalizeBaseUrl(' https://auth.example.com/// '), 'https://auth.example.com');
	assert.equal(normalizeBaseUrl(undefined), '');
	assert.equal(normalizeBaseUrl(null), '');
	assert.equal(normalizeBaseUrl(''), '');
});

test('encodeClientIdParam leaves standard IDs untouched', () => {
	assert.equal(encodeClientIdParam('abc_123-XYZ.0'), 'abc_123-XYZ.0');
});

test('encodeClientIdParam encodes dot segments and URL client IDs', () => {
	assert.equal(encodeClientIdParam('.'), `~${Buffer.from('.').toString('base64url')}`);
	assert.equal(encodeClientIdParam('..'), `~${Buffer.from('..').toString('base64url')}`);

	const cimd = 'https://apps.example.com/clients/launcher.json';
	const encoded = encodeClientIdParam(cimd);
	assert.match(encoded, /^~[A-Za-z0-9_-]+$/);
	assert.equal(Buffer.from(encoded.slice(1), 'base64url').toString('utf8'), cimd);
});

test('formatPocketIDError formats RFC 9457 problem details with required scope', () => {
	const body = JSON.stringify({
		type: 'https://pocket-id.example/problems/forbidden',
		title: 'Forbidden',
		status: 403,
		detail: 'Missing required scope',
		code: 'forbidden',
		details: { required_scope: 'clients:read' }
	});
	const result = formatPocketIDError(403, 'Forbidden', body);
	assert.match(result, /^Pocket ID API error \(403\): Missing required scope/);
	assert.match(result, /\[forbidden\]/);
	assert.match(result, /\(required scope: clients:read\)/);
});

test('formatPocketIDError formats generic problem details', () => {
	const body = JSON.stringify({ title: 'Not Found', status: 404 });
	assert.equal(formatPocketIDError(404, 'Not Found', body), 'Pocket ID API error (404): Not Found');
});

test('formatPocketIDError falls back to legacy error payloads', () => {
	const body = JSON.stringify({ error: 'API endpoint not found' });
	assert.equal(
		formatPocketIDError(404, 'Not Found', body),
		'Pocket ID API error (404): API endpoint not found'
	);
});

test('formatPocketIDError handles plain text and empty bodies', () => {
	assert.equal(formatPocketIDError(500, 'Internal Server Error', 'boom'), 'Pocket ID API error (500): boom');
	assert.equal(
		formatPocketIDError(502, 'Bad Gateway', '   '),
		'Pocket ID API error (502): Bad Gateway'
	);
});

test('OAuthTokenCache caches tokens until the expiry buffer', async () => {
	let now = 1_000_000;
	const cache = new OAuthTokenCache({ bufferMs: 60_000, now: () => now });
	let grantCalls = 0;
	const fetchToken = async () => {
		grantCalls++;
		return { accessToken: `token-${grantCalls}`, expiresInSeconds: 300 };
	};

	assert.equal(await cache.get(fetchToken), 'token-1');
	assert.equal(await cache.get(fetchToken), 'token-1');
	assert.equal(grantCalls, 1);

	// 239s after issue = 61s before expiry -> still cached
	now += 239_000;
	assert.equal(cache.getCached(), 'token-1');

	// 240s after issue = 60s before expiry -> refresh
	now += 1_000;
	assert.equal(await cache.get(fetchToken), 'token-2');
	assert.equal(grantCalls, 2);

	// forceRefresh bypasses cache
	assert.equal(await cache.get(fetchToken, true), 'token-3');
	assert.equal(grantCalls, 3);

	cache.clear();
	assert.equal(cache.getCached(), null);
});

test('fetchApps paginates Pocket ID 3.x clients with an API key', async () => {
	resetApiVersionCache();
	const pageOne = Array.from({ length: 100 }, (_, i) => ({
		id: `client-${i}`,
		name: `Client ${i}`,
		launchURL: `https://app-${i}.example.com`,
		hasLogo: true
	}));
	const pageTwo = [{ id: 'client-100', name: 'Client 100', launchURL: 'https://app-100.example.com' }];

	const { calls, fetchImpl } = mockFetch(({ url }) => {
		if (url.includes('pagination[page]=1')) {
			return jsonResponse({ data: pageOne, pagination: { page: 1, limit: 100, total: 101, totalPages: 2 } });
		}
		return jsonResponse({ data: pageTwo, pagination: { page: 2, limit: 100, total: 101, totalPages: 2 } });
	});

	const result = await fetchApps({
		baseUrl: 'https://auth.example.com/',
		apiKey: 'secret-key',
		fetchImpl
	});

	assert.equal(result.apiVersion, 'v3');
	assert.equal(result.authMode, 'api_key');
	assert.equal(result.data.length, 101);
	assert.equal(calls.length, 2);
	for (const call of calls) {
		assert.match(call.url, /^https:\/\/auth\.example\.com\/api\/admin\/clients\?pagination\[page\]=\d&pagination\[limit\]=100$/);
		assert.equal(call.headers['X-API-Key'], 'secret-key');
		assert.equal(call.headers.Authorization, undefined);
	}
});

test('fetchApps falls back from v3 to v2 on 404 with an API key', async () => {
	resetApiVersionCache();
	const { calls, fetchImpl } = mockFetch(({ url }) => {
		if (url.startsWith('https://auth.example.com/api/admin/clients')) {
			return new Response(JSON.stringify({ error: 'API endpoint not found' }), { status: 404 });
		}
		if (url.startsWith('https://auth.example.com/api/oidc/clients')) {
			return jsonResponse({ data: [{ id: 'legacy', name: 'Legacy' }] });
		}
		return new Response('unexpected', { status: 500 });
	});

	const result = await fetchApps({
		baseUrl: 'https://auth.example.com',
		apiKey: 'secret-key',
		fetchImpl
	});

	assert.equal(result.apiVersion, 'v2');
	assert.deepEqual(result.data.map((c) => c.id), ['legacy']);
	assert.equal(calls.length, 2);
	assert.match(calls[0].url, /\/api\/admin\/clients/);
	assert.match(calls[1].url, /\/api\/oidc\/clients/);
});

test('fetchApps re-probes v3 when a cached v2 instance returns 404', async () => {
	resetApiVersionCache();
	const first = mockFetch(({ url }) => {
		if (url.includes('/api/admin/clients')) return new Response('', { status: 404 });
		return jsonResponse({ data: [{ id: 'legacy', name: 'Legacy' }] });
	});
	const firstResult = await fetchApps({
		baseUrl: 'https://auth.example.com',
		apiKey: 'secret-key',
		fetchImpl: first.fetchImpl
	});
	assert.equal(firstResult.apiVersion, 'v2');

	const second = mockFetch(({ url }) => {
		if (url.includes('/api/oidc/clients')) return new Response('', { status: 404 });
		return jsonResponse({ data: [{ id: 'modern', name: 'Modern' }] });
	});
	const secondResult = await fetchApps({
		baseUrl: 'https://auth.example.com',
		apiKey: 'secret-key',
		fetchImpl: second.fetchImpl
	});

	assert.equal(secondResult.apiVersion, 'v3');
	assert.deepEqual(secondResult.data.map((c) => c.id), ['modern']);
	assert.match(second.calls[0].url, /\/api\/oidc\/clients/);
	assert.match(second.calls[1].url, /\/api\/admin\/clients/);
});

test('fetchApps authenticates via OAuth client credentials and retries once on 401', async () => {
	resetApiVersionCache();
	const tokenRequests: boolean[] = [];
	let calls = 0;
	const { fetchImpl } = mockFetch(({ headers }) => {
		calls++;
		assert.match(headers.Authorization, /^Bearer token-/);
		if (calls === 1) {
			return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 });
		}
		return jsonResponse({ data: [{ id: 'app', name: 'App', launchURL: 'https://app.example.com' }] });
	});

	const result = await fetchApps({
		baseUrl: 'https://auth.example.com',
		getAccessToken: async (forceRefresh = false) => {
			tokenRequests.push(forceRefresh);
			return forceRefresh ? 'token-refreshed' : 'token-initial';
		},
		fetchImpl
	});

	assert.equal(result.apiVersion, 'v3');
	assert.equal(result.authMode, 'client_credentials');
	assert.deepEqual(tokenRequests, [false, true]);
	assert.deepEqual(result.data.map((c) => c.id), ['app']);
});

test('fetchApps surfaces v3 Problem Details errors', async () => {
	resetApiVersionCache();
	const { fetchImpl } = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					title: 'Forbidden',
					detail: 'Missing required scope',
					code: 'forbidden',
					details: { required_scope: 'clients:read' }
				}),
				{ status: 403, headers: { 'content-type': 'application/problem+json' } }
			)
	);

	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				apiKey: 'secret-key',
				fetchImpl
			}),
		(error: Error & { status?: number }) => {
			assert.equal(error.status, 403);
			assert.match(error.message, /\(403\): Missing required scope/);
			assert.match(error.message, /required scope: clients:read/);
			return true;
		}
	);
});

test('fetchApps does not fall back to v2 for OAuth credentials', async () => {
	resetApiVersionCache();
	const { calls, fetchImpl } = mockFetch(() => new Response('', { status: 404 }));

	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				getAccessToken: async () => 'token-initial',
				fetchImpl
			}),
		(error: Error & { status?: number }) => {
			assert.equal(error.status, 404);
			assert.match(error.message, /Pocket ID API error \(404\)/);
			return true;
		}
	);
	assert.equal(calls.length, 1);
	assert.match(calls[0].url, /\/api\/admin\/clients/);
});

test('fetchApps user mode paginates /api/users/me/clients with Bearer auth', async () => {
	resetApiVersionCache();
	const pageOne = Array.from({ length: 100 }, (_, i) => ({
		id: `client-${i}`,
		name: `Client ${i}`,
		launchURL: `https://app-${i}.example.com`
	}));
	const pageTwo = [{ id: 'client-100', name: 'Client 100', launchURL: 'https://app-100.example.com' }];

	const { calls, fetchImpl } = mockFetch(({ url }) => {
		if (url.includes('pagination[page]=1')) {
			return jsonResponse({ data: pageOne, pagination: { page: 1, limit: 100, total: 101, totalPages: 2 } });
		}
		return jsonResponse({ data: pageTwo, pagination: { page: 2, limit: 100, total: 101, totalPages: 2 } });
	});

	const result = await fetchApps({
		baseUrl: 'https://auth.example.com/',
		mode: 'user',
		getAccessToken: async () => 'user-token',
		fetchImpl
	});

	assert.equal(result.apiVersion, 'v3');
	assert.equal(result.authMode, 'user');
	assert.equal(result.data.length, 101);
	assert.equal(calls.length, 2);
	assert.equal(
		calls[0].url,
		'https://auth.example.com/api/users/me/clients?filters[hasLaunchURL]=true&pagination[page]=1&pagination[limit]=100'
	);
	assert.equal(
		calls[1].url,
		'https://auth.example.com/api/users/me/clients?filters[hasLaunchURL]=true&pagination[page]=2&pagination[limit]=100'
	);
	for (const call of calls) {
		assert.equal(call.headers.Authorization, 'Bearer user-token');
		assert.equal(call.headers['X-API-Key'], undefined);
	}
});

test('fetchApps user mode refreshes once and retries on 401', async () => {
	resetApiVersionCache();
	const tokenRequests: boolean[] = [];
	let calls = 0;
	const { calls: fetchCalls, fetchImpl } = mockFetch(({ headers }) => {
		calls++;
		assert.match(headers.Authorization, /^Bearer token-/);
		if (calls === 1) {
			return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 });
		}
		return jsonResponse({
			data: [{ id: 'app', name: 'App', launchURL: 'https://app.example.com' }],
			pagination: { page: 1, limit: 100, total: 1, totalPages: 1 }
		});
	});

	const result = await fetchApps({
		baseUrl: 'https://auth.example.com',
		mode: 'user',
		getAccessToken: async (forceRefresh = false) => {
			tokenRequests.push(forceRefresh);
			return forceRefresh ? 'token-refreshed' : 'token-initial';
		},
		fetchImpl
	});

	assert.equal(result.authMode, 'user');
	assert.deepEqual(tokenRequests, [false, true]);
	assert.equal(fetchCalls.length, 2);
	assert.match(fetchCalls[0].url, /\/api\/users\/me\/clients\?/);
	assert.deepEqual(result.data.map((c) => c.id), ['app']);
});

test('fetchApps user mode rejects with status 401 when retry also returns 401', async () => {
	resetApiVersionCache();
	const tokenRequests: boolean[] = [];
	const { calls, fetchImpl } = mockFetch(
		() => new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 })
	);

	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				mode: 'user',
				getAccessToken: async (forceRefresh = false) => {
					tokenRequests.push(forceRefresh);
					return forceRefresh ? 'token-refreshed' : 'token-initial';
				},
				fetchImpl
			}),
		(error: Error & { status?: number }) => {
			assert.equal(error.status, 401);
			assert.match(error.message, /Pocket ID API error \(401\)/);
			return true;
		}
	);
	assert.deepEqual(tokenRequests, [false, true]);
	assert.equal(calls.length, 2);
});

test('fetchApps user mode does not fall back to v2 on 404', async () => {
	resetApiVersionCache();
	const { calls, fetchImpl } = mockFetch(() => new Response('', { status: 404 }));

	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				mode: 'user',
				getAccessToken: async () => 'user-token',
				fetchImpl
			}),
		(error: Error & { status?: number }) => {
			assert.equal(error.status, 404);
			assert.match(error.message, /Pocket ID API error \(404\)/);
			return true;
		}
	);
	assert.equal(calls.length, 1);
	assert.match(calls[0].url, /\/api\/users\/me\/clients\?/);
});

test('fetchApps user mode surfaces 403 Problem Details', async () => {
	resetApiVersionCache();
	const { fetchImpl } = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					title: 'Forbidden',
					detail: 'Missing account:apps access',
					code: 'forbidden',
					details: { required_scope: 'account:apps' }
				}),
				{ status: 403, headers: { 'content-type': 'application/problem+json' } }
			)
	);

	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				mode: 'user',
				getAccessToken: async () => 'user-token',
				fetchImpl
			}),
		(error: Error & { status?: number }) => {
			assert.equal(error.status, 403);
			assert.match(error.message, /\(403\): Missing account:apps access/);
			assert.match(error.message, /required scope: account:apps/);
			return true;
		}
	);
});

test('fetchApps user mode does not mutate the cached admin API version', async () => {
	resetApiVersionCache();

	// A 404 in user mode must leave the admin API version cache untouched, so the
	// next admin API-key request still probes v3 first.
	const userFetch = mockFetch(() => new Response('', { status: 404 }));
	await assert.rejects(
		() =>
			fetchApps({
				baseUrl: 'https://auth.example.com',
				mode: 'user',
				getAccessToken: async () => 'user-token',
				fetchImpl: userFetch.fetchImpl
			}),
		/Pocket ID API error \(404\)/
	);

	const admin = mockFetch(({ url }) => {
		if (url.includes('/api/admin/clients')) {
			return jsonResponse({ data: [{ id: 'admin-v3', name: 'Admin v3' }] });
		}
		return new Response('', { status: 404 });
	});
	const result = await fetchApps({
		baseUrl: 'https://auth.example.com',
		apiKey: 'secret-key',
		fetchImpl: admin.fetchImpl
	});

	assert.equal(result.apiVersion, 'v3');
	assert.match(admin.calls[0].url, /\/api\/admin\/clients/);
});

beforeEach(() => {
	resetApiVersionCache();
});
