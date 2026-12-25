export function editsSource(
  entries: readonly { path: string }[],
  declared?: boolean,
): boolean {
  const editable = entries.some(
    ({ path }) => path === 'source' || path.startsWith('source/'),
  );
  if (declared !== undefined && declared !== editable)
    throw new Error(
      'Application editSource contradicts the source paths in Target',
    );
  return editable;
}
