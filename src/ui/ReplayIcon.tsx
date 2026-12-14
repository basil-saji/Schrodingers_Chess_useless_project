const paths = {
  first: 'M5 5v14M18 6l-7 6 7 6',
  previous: 'M15 6l-6 6 6 6',
  play: 'M9 5l11 7-11 7z',
  pause: 'M9 6v12m6-12v12',
  next: 'M9 6l6 6-6 6',
  last: 'M19 5v14M6 6l7 6-7 6',
};

export function ReplayIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="replay-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
