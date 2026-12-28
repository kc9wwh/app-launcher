// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			user: {
				sub: string;
				username: string;
				firstName?: string;
				name?: string;
				email?: string;
				groups?: string[];
				picture?: string;
				authMode?: 'user' | 'legacy' | 'api_key';
			} | null;
			isAuthenticated: boolean;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
