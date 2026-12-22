import type React from 'react';
const paths = {
  edit: 'M15 5l4 4M4 16L16.8 3.2a2 2 0 0 1 2.8 0l1.2 1.2a2 2 0 0 1 0 2.8L8 20l-5 1z',
  add: 'M5 12h14M12 5v14',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l6 6',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  evidence:
    'M21 11l-9.5 9.5a6 6 0 0 1-8.5-8.5L13 2a4 4 0 0 1 5.7 5.7L8.5 17.9a2 2 0 0 1-2.8-2.8L15 5.8',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  close: 'M6 6l12 12M6 18 18 6',
  remove: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12h8',
  check: 'M4 12l5 5L20 6',
};
export function Icon({
  name,
}: {
  name: keyof typeof paths;
}): React.JSX.Element {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
