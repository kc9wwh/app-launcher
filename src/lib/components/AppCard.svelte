<script lang="ts">
	import { ExternalLink } from '@lucide/svelte';

	interface Props {
		app: {
			id: string;
			name: string;
			description?: string;
			url: string;
			logo_url?: string | null;
			dark_logo_url?: string | null;
		};
	}

	let { app }: Props = $props();

	let lightLogoError = $state(false);
	let darkLogoError = $state(false);

	const lightLogoUrl = $derived(app.logo_url ?? null);
	const darkLogoUrl = $derived(app.dark_logo_url ?? app.logo_url ?? null);
	const initial = $derived((app.name || '?').charAt(0).toUpperCase());
    const displayUrl = $derived(app.url.replace(/^https?:\/\//, '').replace(/\/$/, ''));
</script>

<div class="group bg-card border border-border rounded-xl p-5 flex flex-col h-full transition-all duration-150 hover:bg-secondary/40 dark:hover:bg-secondary/20 animate-fade-in shadow-sm">
	<div class="flex items-start gap-4 mb-4">
		<div class="size-12 rounded-xl bg-muted flex items-center justify-center overflow-hidden border border-border shrink-0 shadow-inner">
			{#if !lightLogoError && lightLogoUrl}
				<img
					src={lightLogoUrl}
					alt={app.name}
					class="size-8 object-contain dark:hidden"
					onerror={() => (lightLogoError = true)}
				/>
			{:else}
				<span class="text-xl font-bold text-primary uppercase dark:hidden">{initial}</span>
			{/if}
			{#if !darkLogoError && darkLogoUrl}
				<img
					src={darkLogoUrl}
					alt={app.name}
					class="hidden size-8 object-contain dark:block"
					onerror={() => (darkLogoError = true)}
				/>
			{:else}
				<span class="hidden text-xl font-bold text-primary uppercase dark:block">{initial}</span>
			{/if}
		</div>
		<div class="flex flex-col min-w-0">
			<div class="mb-1 flex items-start gap-2">
				<h3 class="text-foreground line-clamp-2 leading-tight font-semibold break-words break-all text-ellipsis text-base">
					{app.name}
				</h3>
			</div>
			<span class="text-xs text-muted-foreground truncate font-medium tracking-tight opacity-70">{displayUrl}</span>
		</div>
	</div>

    <div class="mt-auto flex items-center justify-between pt-2">
        <div class="flex items-center gap-2 text-[10px] text-muted-foreground font-medium opacity-60">
            <div class="size-1.5 rounded-full bg-primary/60"></div>
            <span>Ready to launch</span>
        </div>
        
        <a
            href={app.url}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-2 bg-primary hover:bg-primary/90 text-white px-4 py-1.5 rounded-lg text-xs font-bold transition-all shadow-sm active:scale-95"
        >
            <span>Launch</span>
            <ExternalLink size={14} strokeWidth={2.5} />
        </a>
    </div>
</div>
