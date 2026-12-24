import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import {
	setBedrockProviderModule,
	setCursorAgentProviderModule,
	setDevinAgentProviderModule,
} from "@earendil-works/pi-ai/compat";

let registered = false;

/**
 * Register bundled Node-only providers and OAuth flows once in each Bun isolate. The provider transports load on first
 * use: a session that never calls one does not hold its SDK. The specifiers stay inline literals, because Bun's bundler
 * only follows literal import() arguments.
 */
export function registerBunRuntimeModules(): void {
	if (registered) return;
	setBedrockProviderModule(async () => (await import("@earendil-works/pi-ai/bedrock-provider")).bedrockProviderModule);
	setCursorAgentProviderModule(
		async () => (await import("@earendil-works/pi-ai/cursor-agent-provider")).cursorAgentProviderModule,
	);
	setDevinAgentProviderModule(async () => (await import("@earendil-works/pi-ai/devin-provider")).devinProviderModule);
	registerBunOAuthFlows();
	registered = true;
}
