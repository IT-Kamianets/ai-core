import type { ErrorCode } from '@wawjs/ai-api-schema';

/** A failure the caller can act on; code is an ai-api-schema ErrorCode that the HTTP API turns into a status. */
export class AgentError extends Error {
	constructor(
		readonly code: Extract<ErrorCode, 'not_found' | 'busy' | 'bad_request'>,
		message: string,
	) {
		super(message);
		this.name = 'AgentError';
	}
}
