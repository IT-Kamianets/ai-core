/**
 * ai-core: the agent engine of the IT Kamianets AI Framework (AI ITKP).
 * https://ai.itkamianets.com/packages/ai-core
 */

export { Agent, createAgent, type AgentOptions, type RunResult, type TurnOptions } from './agent.js';
export { AgentError } from './errors.js';
export { defineTool, encodeToolName, decodeToolName, type Tool, type ToolDefinition, type ToolContext, type ToolOutput } from './tool.js';
export {
	defineProvider,
	type Provider,
	type ProviderDefinition,
	type ProviderRequest,
	type ProviderChunk,
	type SetupIO,
	type ToolSpec,
} from './provider.js';
export { validate, type JsonSchema, type JsonSchemaType } from './json-schema.js';
export {
	checkPermission,
	type Approver,
	type ApprovalDecision,
	type ApprovalRequest,
	type PermissionPolicy,
	type PermissionVerdict,
} from './permissions.js';
export { loadKnowledge, parseMarkdown, buildSystemPrompt, CORE_RULES, type Knowledge, type KnowledgeDoc } from './knowledge.js';
export {
	MemorySessionStore,
	MemoryProjectStore,
	newSession,
	newId,
	summarize,
	type SessionStore,
	type ProjectStore,
	type ProjectRecord,
} from './session.js';
export { FileSessionStore, FileProjectStore, agentFolder, sessionFolder, projectFolder } from './file-sessions.js';
export { detectSystem, type SystemInfo, type GpuInfo, type CommandRunner } from './system.js';
export { chat, type ChatOptions } from './terminal.js';
export { serve, type ServeOptions, type AgentServer } from './http.js';
export { mcpTools, mcpToolName, accessFromAnnotations, resultText, type McpServerOptions, type McpToolset, type McpToolInfo } from './mcp.js';
export type * from '@wawjs/ai-api-schema';
export { SCHEMA_VERSION } from '@wawjs/ai-api-schema';

/** The npm name of this package. */
export const packageName = '@wawjs/ai-core';
