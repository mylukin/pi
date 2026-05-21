import type { Api, Model, RawProviderPayload, StreamOptions } from "../types.ts";

interface RawProviderMeta {
	requestId?: string;
	status?: number;
	headers?: Record<string, string>;
}

export function getProviderRequestId(headers: Record<string, string> | undefined): string | undefined {
	if (!headers) return undefined;
	return headers["x-request-id"] ?? headers["request-id"] ?? headers["x-openai-request-id"];
}

function snapshotRawProviderValue(raw: unknown): unknown {
	if (raw === null || raw === undefined) return raw;
	try {
		return structuredClone(raw);
	} catch {
		// SDK stream objects can contain non-cloneable internals; keep a safe JSON snapshot when possible.
	}

	const seen = new WeakSet<object>();
	try {
		return JSON.parse(
			JSON.stringify(raw, (_key, value) => {
				if (typeof value === "bigint") return value.toString();
				if (typeof value === "function" || typeof value === "symbol") return undefined;
				if (value && typeof value === "object") {
					if (seen.has(value)) return "[Circular]";
					seen.add(value);
				}
				return value;
			}),
		);
	} catch {
		return { snapshotError: "Unable to clone raw provider payload" };
	}
}

function buildRawProviderPayload<TApi extends Api>(
	model: Model<TApi>,
	meta: RawProviderMeta,
	index: number,
	raw: unknown,
): RawProviderPayload {
	return {
		provider: model.provider,
		api: model.api,
		model: model.id,
		requestId: meta.requestId,
		status: meta.status,
		headers: meta.headers ? { ...meta.headers } : undefined,
		index,
		raw: snapshotRawProviderValue(raw),
		timestamp: Date.now(),
	};
}

async function safelyEmitRawProviderPayload<TApi extends Api>(
	hookName: string,
	callback: ((payload: RawProviderPayload, model: Model<TApi>) => void | Promise<void>) | undefined,
	payload: RawProviderPayload,
	model: Model<TApi>,
): Promise<void> {
	if (!callback) return;
	try {
		await callback(payload, model);
	} catch (error) {
		console.warn(`[pi-ai] ${hookName} hook failed`, error);
	}
}

export async function emitRawRequestBody<TApi extends Api>(
	options: StreamOptions | undefined,
	model: Model<TApi>,
	raw: unknown,
): Promise<void> {
	await safelyEmitRawProviderPayload(
		"onRawRequestBody",
		options?.onRawRequestBody,
		buildRawProviderPayload(model, {}, 0, raw),
		model,
	);
}

export async function emitRawResponseChunk<TApi extends Api>(
	options: StreamOptions | undefined,
	model: Model<TApi>,
	meta: RawProviderMeta,
	index: number,
	raw: unknown,
): Promise<void> {
	await safelyEmitRawProviderPayload(
		"onRawResponseChunk",
		options?.onRawResponseChunk,
		buildRawProviderPayload(model, meta, index, raw),
		model,
	);
}

export async function emitRawResponseEnd<TApi extends Api>(
	options: StreamOptions | undefined,
	model: Model<TApi>,
	meta: RawProviderMeta,
	index: number,
	raw: unknown = { done: true },
): Promise<void> {
	await safelyEmitRawProviderPayload(
		"onRawResponseEnd",
		options?.onRawResponseEnd,
		buildRawProviderPayload(model, meta, index, raw),
		model,
	);
}

export function createRawProviderErrorEnvelope(error: unknown): {
	error: { name?: string; message: string; stack?: string };
} {
	if (error instanceof Error) {
		return { error: { name: error.name, message: error.message, stack: error.stack } };
	}
	return { error: { message: String(error) } };
}
