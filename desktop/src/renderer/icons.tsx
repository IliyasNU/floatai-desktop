const base = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export const IconGear = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="2.2" />
    <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
  </svg>
);
export const IconPlus = () => (
  <svg {...base}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);
export const IconPin = ({ on }: { on: boolean }) => (
  <svg {...base} fill={on ? 'currentColor' : 'none'}>
    <path d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6z" />
    <path d="M8 8.5V14" />
  </svg>
);
export const IconClose = () => (
  <svg {...base}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);
export const IconCamera = () => (
  <svg {...base}>
    <path d="M2 5.5h2.5L6 3.5h4l1.5 2H14v7H2z" />
    <circle cx="8" cy="9" r="2.2" />
  </svg>
);
export const IconSend = () => (
  <svg {...base}>
    <path d="M2.5 8h9M8 4l4 4-4 4" />
  </svg>
);
export const IconStop = () => (
  <svg {...base} fill="currentColor">
    <rect x="4" y="4" width="8" height="8" rx="1.5" />
  </svg>
);
export const IconBack = () => (
  <svg {...base}>
    <path d="M10 3L5 8l5 5" />
  </svg>
);
