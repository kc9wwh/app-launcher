import type { PocketIDApiVersion, PocketIDClient } from './pocket-id-api.ts';
import { encodeClientIdParam, normalizeBaseUrl } from './pocket-id-api.ts';

export interface LaunchApp {
	id: string;
	name: string;
	description: string;
	url: string;
	logo_url: string | null;
	dark_logo_url: string | null;
}

export interface MapAppsOptions {
	apiVersion: PocketIDApiVersion;
	baseUrl: string;
	currentClientId?: string;
	userGroups?: string[];
}

export function getLogoUrls(
	baseUrl: string,
	apiVersion: PocketIDApiVersion,
	client: Pick<PocketIDClient, 'id' | 'hasLogo' | 'hasDarkLogo'>
): { logo_url: string | null; dark_logo_url: string | null } {
	if (!client.hasLogo && !client.hasDarkLogo) {
		return { logo_url: null, dark_logo_url: null };
	}

	const base = normalizeBaseUrl(baseUrl);
	const encodedId = encodeClientIdParam(client.id);
	const logoUrl =
		apiVersion === 'v3'
			? `${base}/api/clients/${encodedId}/logo`
			: `${base}/api/oidc/clients/${encodedId}/logo`;

	return {
		logo_url: logoUrl,
		dark_logo_url: `${logoUrl}?light=false`
	};
}

function isClientAccessible(
	client: PocketIDClient,
	userGroups: Set<string>,
	currentClientId?: string
): boolean {
	if (currentClientId && client.id === currentClientId) {
		return false;
	}

	if (client.disabled === true) {
		return false;
	}

	const launchUrl = (client.launchURL || client.url || '').trim();
	if (!launchUrl) {
		return false;
	}

	if (client.isGroupRestricted === true && 'allowedUserGroups' in client) {
		const allowedGroups = Array.isArray(client.allowedUserGroups) ? client.allowedUserGroups : [];
		if (!allowedGroups.some((group) => typeof group?.name === 'string' && userGroups.has(group.name))) {
			return false;
		}
	}

	return true;
}

export function mapAccessibleApps(clients: PocketIDClient[], options: MapAppsOptions): LaunchApp[] {
	const userGroups = new Set(options.userGroups ?? []);
	const baseUrl = normalizeBaseUrl(options.baseUrl);

	return clients
		.filter((client) => isClientAccessible(client, userGroups, options.currentClientId))
		.map((client) => {
			const { logo_url, dark_logo_url } = getLogoUrls(baseUrl, options.apiVersion, client);
			return {
				id: client.id,
				name: client.name,
				description: client.description || '',
				url: (client.launchURL || client.url || '').trim(),
				logo_url,
				dark_logo_url
			};
		});
}
