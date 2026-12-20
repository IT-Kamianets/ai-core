import type { Access } from '@wawjs/ai-api-schema';
import type { JsonSchema } from './json-schema.js';
import type { Approver } from './permissions.js';

/** What a running tool gets besides its input. */
export interface ToolContext {
	sessionId: string;
	callId: string;
	/** Aborted when the user cancels the turn. */
	signal: AbortSignal;
	/** The folder the agent works in. */
	cwd: string;
	/**
	 * The approver of the turn, for tools that run work of their own (a delegated plan, a sub-agent)
	 * whose privileged steps must still ask the user. Absent when nobody can approve.
	 */
	approve?: Approver;
}

/** A tool returns text for the model, or text marked as an error. */
export type ToolOutput = string | { output: string; isError?: boolean };

export interface ToolDefinition<Input = any> {
	/** Lowercase, dot separated by area: `files.read`, `unity.object.create`. */
	name: string;
	/** What the tool does and when to use it, written for the model. */
	description: string;
	/** A JSON Schema of type object for the input. */
	input: JsonSchema;
	/** What the tool touches. Anything but read needs the user's approval by default. */
	access: Access[];
	/** One line for the user when the tool asks for approval. */
	summary?: (input: Input) => string;
	run: (input: Input, context: ToolContext) => Promise<ToolOutput> | ToolOutput;
}

export interface Tool<Input = any> extends ToolDefinition<Input> {
	readonly kind: 'tool';
}

const NAME = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/;
const ACCESS: readonly Access[] = ['read', 'write', 'delete', 'execute', 'network', 'install', 'publish'];

/** Declares a tool. Throws when the definition is not usable, so mistakes show up at startup. */
export function defineTool<Input = any>(definition: ToolDefinition<Input>): Tool<Input> {
	const { name, description, input, access, run } = definition;
	if (!NAME.test(name) || name.includes('__') || name.length > 64) {
		throw new Error(`tool name "${name}" must be lowercase words separated by dots, at most 64 characters, without "__"`);
	}
	if (!description?.trim()) throw new Error(`tool ${name}: description is required`);
	if (input?.type !== 'object') throw new Error(`tool ${name}: input must be a JSON Schema of type object`);
	if (!Array.isArray(access) || access.length === 0) throw new Error(`tool ${name}: access must list what it touches`);
	for (const a of access) if (!ACCESS.includes(a)) throw new Error(`tool ${name}: unknown access "${a}"`);
	if (typeof run !== 'function') throw new Error(`tool ${name}: run must be a function`);
	return Object.freeze({ ...definition, kind: 'tool' as const });
}

/**
 * Model APIs allow only letters, digits, _ and - in tool names. Providers send encoded names
 * and decode the names the model answers with.
 */
export const encodeToolName = (name: string) => name.replaceAll('.', '__');
export const decodeToolName = (name: string) => name.replaceAll('__', '.');
