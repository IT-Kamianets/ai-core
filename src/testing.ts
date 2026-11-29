/**
 * Helpers for testing agents and packages without a real model: `import { scriptedProvider } from '@wawjs/ai-core/testing'`.
 */
import { defineProvider, type Provider, type ProviderChunk, type ProviderRequest } from './provider.js';

/** One model answer: chunks, a function of the request, or an error to throw. */
export type ScriptStep = ProviderChunk[] | ((request: ProviderRequest) => ProviderChunk[]) | Error;

export interface ScriptedProvider extends Provider {
	/** Every request the agent sent, in order. */
	readonly requests: ProviderRequest[];
}

/**
 * A provider that answers with prepared steps, one per model call. When the script runs out it
 * answers with the text "(end of script)".
 */
export function scriptedProvider(steps: ScriptStep[], model = 'scripted'): ScriptedProvider {
	const requests: ProviderRequest[] = [];
	let index = 0;
	const provider = defineProvider({
		name: 'scripted',
		model,
		async *chat(request) {
			requests.push(structuredClone({ ...request, signal: undefined }));
			const step = steps[index++] ?? [{ type: 'text', delta: '(end of script)' }];
			if (step instanceof Error) throw step;
			const chunks = typeof step === 'function' ? step(request) : step;
			for (const chunk of chunks) {
				if (request.signal?.aborted) return;
				yield chunk;
			}
		},
	});
	return Object.freeze({ ...provider, requests });
}

/** A text answer, split into a few chunks like a real stream. */
export const textStep = (text: string): ProviderChunk[] =>
	text.match(/.{1,12}/gs)?.map((delta) => ({ type: 'text', delta }) as ProviderChunk) ?? [];

/** An answer that calls one tool. */
export const toolStep = (tool: string, input: unknown, callId?: string): ProviderChunk[] => [
	{ type: 'tool_call', callId: callId ?? `c_${tool.replace(/\W/g, '')}`, tool, input },
];
