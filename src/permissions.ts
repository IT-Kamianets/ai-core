import type { Access } from '@wawjs/ai-api-schema';
import type { Tool } from './tool.js';

/** What the user is asked to approve. */
export interface ApprovalRequest {
	sessionId: string;
	callId: string;
	tool: string;
	input: unknown;
	access: Access[];
	summary: string;
}

export interface ApprovalDecision {
	approved: boolean;
	/** Approve this tool for the rest of the session. */
	remember?: boolean;
	reason?: string;
}

/** Answers approval requests: the terminal asks the user, the HTTP API waits for the app. */
export type Approver = (request: ApprovalRequest) => Promise<ApprovalDecision>;

export interface PermissionPolicy {
	/** Access kinds that run without asking. Default: read only. */
	autoApprove?: Access[];
	/** Access kinds that are always refused, even when the user would approve. */
	deny?: Access[];
	/** Tool names that run without asking, for an agent's trusted tools. */
	trustedTools?: string[];
}

export type PermissionVerdict = 'allow' | 'ask' | 'deny';

/** Decides whether a tool call runs, needs the user's approval, or is refused. */
export function checkPermission(tool: Tool, policy: PermissionPolicy, rememberedTools: ReadonlySet<string>): PermissionVerdict {
	const denied = policy.deny ?? [];
	if (tool.access.some((a) => denied.includes(a))) return 'deny';
	if (policy.trustedTools?.includes(tool.name) || rememberedTools.has(tool.name)) return 'allow';
	const auto = policy.autoApprove ?? ['read'];
	return tool.access.every((a) => auto.includes(a)) ? 'allow' : 'ask';
}
