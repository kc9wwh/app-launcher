import test from 'node:test';
import assert from 'node:assert/strict';
import { getLogoUrls, mapAccessibleApps } from '../src/lib/server/apps.ts';
import type { PocketIDClient } from '../src/lib/server/pocket-id-api.ts';

const baseClient: PocketIDClient = {
	id: 'app-1',
	name: 'App One',
	launchURL: 'https://app-one.example.com',
	hasLogo: true
};

test('filters out the launcher itself, disabled clients, and blank launch URLs', () => {
	const clients: PocketIDClient[] = [
		baseClient,
		{ ...baseClient, id: 'launcher', name: 'Launcher' },
		{ ...baseClient, id: 'disabled', name: 'Disabled', disabled: true },
		{ ...baseClient, id: 'no-url', name: 'No URL', launchURL: null, url: null },
		{ ...baseClient, id: 'blank-url', name: 'Blank URL', launchURL: '   ' },
		{ ...baseClient, id: 'url-field', name: 'URL Field', launchURL: null, url: 'https://url-field.example.com' }
	];

	const apps = mapAccessibleApps(clients, {
		apiVersion: 'v3',
		baseUrl: 'https://auth.example.com',
		currentClientId: 'launcher',
		userGroups: ['family']
	});

	assert.deepEqual(apps.map((a) => a.id), ['app-1', 'url-field']);
	assert.equal(apps[1].url, 'https://url-field.example.com');
});

test('enforces group restrictions against the user groups claim', () => {
	const clients: PocketIDClient[] = [
		{ ...baseClient, id: 'open', name: 'Open' },
		{
			...baseClient,
			id: 'restricted-allowed',
			name: 'Restricted Allowed',
			isGroupRestricted: true,
			allowedUserGroups: [{ name: 'family' }, { name: 'friends' }]
		},
		{
			...baseClient,
			id: 'restricted-denied',
			name: 'Restricted Denied',
			isGroupRestricted: true,
			allowedUserGroups: [{ name: 'admins' }]
		},
		{
			...baseClient,
			id: 'restricted-empty',
			name: 'Restricted Empty',
			isGroupRestricted: true,
			allowedUserGroups: []
		}
	];
	// Simulate early Pocket ID 2.0.x, which omits allowedUserGroups entirely
	const legacyRestricted: PocketIDClient = {
		...baseClient,
		id: 'legacy-restricted',
		name: 'Legacy Restricted',
		isGroupRestricted: true
	};
	clients.push(legacyRestricted);

	const apps = mapAccessibleApps(clients, {
		apiVersion: 'v3',
		baseUrl: 'https://auth.example.com',
		userGroups: ['family']
	});

	assert.deepEqual(apps.map((a) => a.id), [
		'open',
		'restricted-allowed',
		'legacy-restricted'
	]);
});

test('generates light and dark logo URLs for Pocket ID 3.x', () => {
	const cimdId = 'https://apps.example.com/client.json';
	const encoded = `~${Buffer.from(cimdId).toString('base64url')}`;

	assert.deepEqual(
		getLogoUrls('https://auth.example.com/', 'v3', { id: cimdId, hasLogo: true }),
		{
			logo_url: `https://auth.example.com/api/clients/${encoded}/logo`,
			dark_logo_url: `https://auth.example.com/api/clients/${encoded}/logo?light=false`
		}
	);

	assert.deepEqual(
		getLogoUrls('https://auth.example.com', 'v3', { id: 'app-1', hasLogo: false, hasDarkLogo: true }),
		{
			logo_url: 'https://auth.example.com/api/clients/app-1/logo',
			dark_logo_url: 'https://auth.example.com/api/clients/app-1/logo?light=false'
		}
	);

	assert.deepEqual(
		getLogoUrls('https://auth.example.com', 'v2', { id: 'app-1', hasLogo: true }),
		{
			logo_url: 'https://auth.example.com/api/oidc/clients/app-1/logo',
			dark_logo_url: 'https://auth.example.com/api/oidc/clients/app-1/logo?light=false'
		}
	);

	assert.deepEqual(
		getLogoUrls('https://auth.example.com', 'v3', { id: 'app-1', hasLogo: false, hasDarkLogo: false }),
		{ logo_url: null, dark_logo_url: null }
	);
});

test('maps user-scoped AccessibleClientDto payloads without admin-only fields', () => {
	const clients: PocketIDClient[] = [
		{
			id: 'dto-app',
			name: 'DTO App',
			launchURL: 'https://dto.example.com',
			hasLogo: true,
			hasDarkLogo: true,
			clientType: 'public',
			lastUsedAt: '2026-01-01T00:00:00Z'
		},
		{
			id: 'launcher',
			name: 'Launcher',
			launchURL: 'https://launcher.example.com',
			hasLogo: false,
			hasDarkLogo: false,
			lastUsedAt: null
		},
		{
			id: 'no-launch',
			name: 'No Launch',
			hasLogo: false,
			hasDarkLogo: false,
			lastUsedAt: null
		}
	];

	const apps = mapAccessibleApps(clients, {
		apiVersion: 'v3',
		baseUrl: 'https://auth.example.com',
		currentClientId: 'launcher',
		userGroups: []
	});

	assert.deepEqual(apps, [
		{
			id: 'dto-app',
			name: 'DTO App',
			description: '',
			url: 'https://dto.example.com',
			logo_url: 'https://auth.example.com/api/clients/dto-app/logo',
			dark_logo_url: 'https://auth.example.com/api/clients/dto-app/logo?light=false'
		}
	]);
});

test('mapAccessibleApps returns logo URLs and empty description by default', () => {
	const apps = mapAccessibleApps([baseClient], {
		apiVersion: 'v3',
		baseUrl: 'https://auth.example.com/'
	});

	assert.deepEqual(apps, [
		{
			id: 'app-1',
			name: 'App One',
			description: '',
			url: 'https://app-one.example.com',
			logo_url: 'https://auth.example.com/api/clients/app-1/logo',
			dark_logo_url: 'https://auth.example.com/api/clients/app-1/logo?light=false'
		}
	]);
});
