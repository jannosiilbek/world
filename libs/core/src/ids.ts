declare const entityIdBrand: unique symbol;

/** Unique id of a world entity. Branded so plain strings can't be passed by accident. */
export type EntityId = string & { readonly [entityIdBrand]: true };

export function entityId(value: string): EntityId {
  if (value.trim() === '') throw new TypeError('EntityId must be a non-empty string');
  return value as EntityId;
}
