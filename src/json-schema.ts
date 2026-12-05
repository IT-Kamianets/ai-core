/**
 * A small JSON Schema validator for tool inputs. It covers the keywords tool schemas use
 * (type, properties, required, additionalProperties, items, enum, const, string and number
 * limits, pattern, property counts, anyOf, oneOf) so ai-core needs no validator dependency.
 */

export type JsonSchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

export interface JsonSchema {
	type?: JsonSchemaType | JsonSchemaType[];
	description?: string;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: boolean | JsonSchema;
	items?: JsonSchema;
	enum?: readonly unknown[];
	const?: unknown;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	minimum?: number;
	maximum?: number;
	minItems?: number;
	maxItems?: number;
	minProperties?: number;
	maxProperties?: number;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	default?: unknown;
	[keyword: string]: unknown;
}

function typeOf(value: unknown): JsonSchemaType {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
	return typeof value as JsonSchemaType;
}

function matchesType(value: unknown, type: JsonSchemaType): boolean {
	const actual = typeOf(value);
	return actual === type || (type === 'number' && actual === 'integer');
}

const show = (value: unknown) => JSON.stringify(value);

/** Validates `value` against `schema`. Returns the problems found, empty when valid. */
export function validate(schema: JsonSchema, value: unknown, path = 'input'): string[] {
	const errors: string[] = [];

	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		if (!types.some((t) => matchesType(value, t))) {
			return [`${path} must be ${types.join(' or ')}, got ${typeOf(value)}`];
		}
	}
	if (schema.const !== undefined && show(schema.const) !== show(value)) {
		errors.push(`${path} must be ${show(schema.const)}`);
	}
	if (schema.enum && !schema.enum.some((option) => show(option) === show(value))) {
		errors.push(`${path} must be one of ${schema.enum.map(show).join(', ')}`);
	}

	if (typeof value === 'string') {
		if (schema.minLength !== undefined && value.length < schema.minLength) {
			errors.push(`${path} must have at least ${schema.minLength} characters`);
		}
		if (schema.maxLength !== undefined && value.length > schema.maxLength) {
			errors.push(`${path} must have at most ${schema.maxLength} characters`);
		}
		if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
			errors.push(`${path} must match ${schema.pattern}`);
		}
	}

	if (typeof value === 'number') {
		if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} must be >= ${schema.minimum}`);
		if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} must be <= ${schema.maximum}`);
	}

	if (Array.isArray(value)) {
		if (schema.minItems !== undefined && value.length < schema.minItems) {
			errors.push(`${path} must have at least ${schema.minItems} items`);
		}
		if (schema.maxItems !== undefined && value.length > schema.maxItems) {
			errors.push(`${path} must have at most ${schema.maxItems} items`);
		}
		if (schema.items) value.forEach((item, i) => errors.push(...validate(schema.items!, item, `${path}[${i}]`)));
	}

	if (typeOf(value) === 'object') {
		const object = value as Record<string, unknown>;
		const count = Object.keys(object).length;
		if (schema.minProperties !== undefined && count < schema.minProperties) errors.push(`${path} must have at least ${schema.minProperties} properties`);
		if (schema.maxProperties !== undefined && count > schema.maxProperties) errors.push(`${path} must have at most ${schema.maxProperties} properties`);
		for (const key of schema.required ?? []) {
			if (!Object.hasOwn(object, key)) errors.push(`${path}.${key} is required`);
		}
		for (const [key, child] of Object.entries(object)) {
			// Own properties only: `constructor` or `__proto__` must not count as declared.
			const propertySchema = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
			if (propertySchema) errors.push(...validate(propertySchema, child, `${path}.${key}`));
			else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
			else if (typeof schema.additionalProperties === 'object') {
				errors.push(...validate(schema.additionalProperties, child, `${path}.${key}`));
			}
		}
	}

	if (schema.anyOf && !schema.anyOf.some((option) => validate(option, value, path).length === 0)) {
		errors.push(`${path} does not match any allowed shape`);
	}
	if (schema.oneOf && schema.oneOf.filter((option) => validate(option, value, path).length === 0).length !== 1) {
		errors.push(`${path} must match exactly one allowed shape`);
	}

	return errors;
}
