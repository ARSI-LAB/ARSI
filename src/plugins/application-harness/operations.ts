import { object, strings } from '../../shared/json.js';

const actions = ['create', 'modify', 'delete', 'enable', 'disable'] as const;
type Operation = (typeof actions)[number];

export function operations(value: unknown) {
  const list = strings(value, 'operations');
  if (
    !list.length ||
    list.length !== new Set(list).size ||
    !list.every((v): v is Operation => actions.some((action) => v === action))
  )
    throw new Error('Expected unique operations from ' + actions.join(', '));
  return list;
}

export function deliveryGrants(value: unknown) {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, list]) => [key, operations(list)]),
  );
}
