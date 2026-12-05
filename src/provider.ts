import type { Message, ModelInfo } from '@wawjs/ai-api-schema';
import type { JsonSchema } from './json-schema.js';

/** A tool as the model sees it. */
export interface ToolSpec {
	name: string;
	description: string;
	input: JsonSchema;
}

/** One call to the model: the whole conversation so far. */
export interface ProviderRequest {
	system: string;
	messages: Message[];
	tools: ToolSpec[];
	/** A model other than the provider's default, when a session asks for one. */
	model?: string;
	signal?: AbortSignal;
}

/** What a provider streams back. */
export type ProviderChunk =
	| { type: 'text'; delta: string }
	| { type: 'tool_call'; callId: string; tool: string; input: unknown }
	| { type: 'usage'; inputTokens: number; outputTokens: number };

/** Questions and messages a provider's setup needs, answered by the terminal or an app. */
export interface SetupIO {
	confirm(question: string): Promise<boolean>;
	info(message: string): void;
	progress?(label: string, percent: number): void;
}

export interface ProviderDefinition {
	/** The provider package's short name: `ollama`, `anthropic`. */
	name: string;
	/** The model sessions use by default. */
	model: string;
	/** Streams one model answer. Tool names in requests and answers are the framework's names. */
	chat(request: ProviderRequest): AsyncIterable<ProviderChunk>;
	/** The models a session may ask for, such as the models downloaded in Ollama. */
	models?(): Promise<ModelInfo[]>;
	/** First-run setup, such as installing a runtime or downloading a model. Asks before acting. */
	setup?(io: SetupIO): Promise<void>;
}

export interface Provider extends ProviderDefinition {
	readonly kind: 'provider';
}

/** Declares a model provider; ai-<provider> packages are built with it. */
export function defineProvider(definition: ProviderDefinition): Provider {
	if (!definition.name?.trim()) throw new Error('provider: name is required');
	if (typeof definition.chat !== 'function') throw new Error(`provider ${definition.name}: chat must be a function`);
	return Object.freeze({ ...definition, kind: 'provider' as const });
}
