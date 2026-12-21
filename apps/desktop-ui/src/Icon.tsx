import React from 'react';

const paths = {
  timers: 'M12 5a8 8 0 1 0 .01 0M12 9v4l3 2M9 2h6M18 6l2-2',
  history: 'M3 4v5h5M3.5 9a9 9 0 1 1 .5 7M12 7v5l3 2',
  cloud: 'M7 18h11a4 4 0 0 0 0-8A6.5 6.5 0 0 0 5 9a4.6 4.6 0 0 0 2 9Z',
  local: 'M5 3h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM12 16v5m-5 0h10',
  connection: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7L11 6m2 12-2 2a5 5 0 0 1-7-7l3-3a5 5 0 0 1 7 .5',
  devices: 'M10 17H3V4h15v3M2 20h8m5-10h6v11h-7V10Zm2 8h.1',
  diagnostics: 'M2 12h5l3-9 4 18 3-9h5',
  refresh: 'M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 16-1M4 16a8.5 8.5 0 0 0 16-1',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M5 12h14M12 5v14',
  expedition: 'M21 3 3 11l7 3 3 7ZM10 14 21 3',
  repair: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z',
  build: 'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M8 4.5l9 5',
  fatigue: 'M3 7h16v10H3Zm19 3v4M7 10v4M11 10v4',
  akashi: 'M21 5l-5 5-3-3 5-5a6 6 0 0 0-8 8L3 17a2.8 2.8 0 0 0 4 4l7-7a6 6 0 0 0 7-9Z',
  manual: 'M6 5h12v5l-3 2 3 2v5H6v-5l3-2-3-2ZM4 3h16M4 21h16',
};

export function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
