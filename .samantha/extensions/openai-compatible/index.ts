/**
 * OpenAI-compatible providers.
 *
 * The "OpenAI Compatible" entry in `/login`'s "Sign in with an API key" list adds one: an alias,
 * an endpoint, and an API key. The endpoint's models are discovered, all are enabled, and the
 * provider is written to models.json so it survives restarts and shows up in `/model`. Run the
 * flow again with a different alias to add another.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import openaiCompatibleProvider from "./provider.ts";

export default function openaiCompatibleExtension(pi: ExtensionAPI): void {
	openaiCompatibleProvider(pi);
}
