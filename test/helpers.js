import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { schemas } from '@wawjs/ai-api-schema';

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);
for (const [file, schema] of Object.entries(schemas)) ajv.addSchema(schema, file);

const validators = {
	event: ajv.compile({ $ref: 'event.json' }),
	session: ajv.compile({ $ref: 'session.json' }),
	agentInfo: ajv.compile({ $ref: 'agent.json' }),
	sessionList: ajv.compile({ $ref: 'session.json#/$defs/SessionList' }),
	errorResponse: ajv.compile({ $ref: 'agent.json#/$defs/ErrorResponse' }),
	modelList: ajv.compile({ $ref: 'agent.json#/$defs/ModelList' }),
};

/** Throws with the Ajv errors when `data` does not match the ai-api-schema type. */
export function assertSchema(kind, data) {
	const validate = validators[kind];
	if (!validate(data)) throw new Error(`${kind} is not valid: ${JSON.stringify(validate.errors)}\n${JSON.stringify(data)}`);
}

/** Collects every event of a turn and checks each against the schema and the seq order. */
export async function collect(turn) {
	const events = [];
	let next = await turn.next();
	while (!next.done) {
		assertSchema('event', next.value);
		events.push(next.value);
		next = await turn.next();
	}
	events.forEach((e, i) => {
		if (e.seq !== i) throw new Error(`event ${i} has seq ${e.seq}`);
	});
	if (events.at(-1)?.type !== 'done') throw new Error('the last event is not done');
	assertSchema('session', next.value);
	return { events, session: next.value, types: events.map((e) => e.type) };
}
