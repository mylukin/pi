import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	getModel,
	type RawProviderPayload,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionEvent } from "../src/core/extensions/index.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import type { ExtensionFactory } from "../src/core/sdk.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("createAgentSession provider raw events", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pi-provider-raw-events-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	async function createSession(extensionFactories: ExtensionFactory[]) {
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		const sessionManager = SessionManager.inMemory();
		const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
		authStorage.setRuntimeApiKey("anthropic", "test-key");
		const resourceLoader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager,
			extensionFactories,
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-5")!,
			settingsManager,
			sessionManager,
			authStorage,
			resourceLoader,
		});
		await session.bindExtensions({});
		return session;
	}

	function successfulStream(emitRaw?: () => Promise<void>): AssistantMessageEventStream {
		const stream = createAssistantMessageEventStream();
		const message: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: "ok" }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		};

		void (async () => {
			await emitRaw?.();
			stream.push({ type: "start", partial: message });
			stream.push({ type: "done", reason: "stop", message });
			stream.end();
		})();
		return stream;
	}

	it("passes raw callbacks through the session stream path and emits raw events to extensions", async () => {
		const events: ExtensionEvent[] = [];
		const capturedOptions: SimpleStreamOptions[] = [];
		const session = await createSession([
			(pi) => {
				pi.on("before_provider_raw_request", (event) => {
					events.push(event);
				});
				pi.on("provider_raw_response_chunk", (event) => {
					events.push(event);
				});
				pi.on("provider_raw_response_end", (event) => {
					events.push(event);
				});
			},
		]);

		session.agent.streamFn = (_model, _context, options) => {
			capturedOptions.push(options as SimpleStreamOptions);
			return successfulStream(async () => {
				await options?.onRawRequestBody?.(rawPayload(0, { provider: "request" }), session.model!);
				await options?.onRawResponseChunk?.(rawPayload(1, { provider: "chunk" }), session.model!);
				await options?.onRawResponseEnd?.(rawPayload(2, { done: true }), session.model!);
			});
		};

		await session.agent.prompt("hello");
		await session.agent.waitForIdle();

		expect(capturedOptions).toHaveLength(1);
		expect(capturedOptions[0].onRawRequestBody).toEqual(expect.any(Function));
		expect(capturedOptions[0].onRawResponseChunk).toEqual(expect.any(Function));
		expect(capturedOptions[0].onRawResponseEnd).toEqual(expect.any(Function));
		expect(events.map((event) => event.type)).toEqual([
			"before_provider_raw_request",
			"provider_raw_response_chunk",
			"provider_raw_response_end",
		]);
		expect(events[0]).toMatchObject({ requestId: "req_raw", index: 0, raw: { provider: "request" } });
		expect(events[1]).toMatchObject({ requestId: "req_raw", index: 1, raw: { provider: "chunk" } });
		expect(events[2]).toMatchObject({ requestId: "req_raw", index: 2, raw: { done: true } });

		session.dispose();
	});
});

function rawPayload(index: number, raw: unknown): RawProviderPayload {
	return {
		provider: "anthropic",
		api: "anthropic-messages",
		model: "claude-sonnet-4-5",
		requestId: "req_raw",
		status: 200,
		headers: { "request-id": "req_raw" },
		index,
		raw,
		timestamp: 123,
	};
}
