export const colors = {
  light: {
    background: '#F7F8FA',
    surface: '#FFFFFF',
    text: '#172033',
    muted: '#667085',
    border: '#E4E7EC',
    accent: '#3458D4',
    accentHover: '#2846B3',
  },
  dark: {
    background: '#10131A',
    surface: '#191E28',
    text: '#E8ECF3',
    muted: '#9AA4B2',
    border: '#2B3240',
    accent: '#5B7CF0',
    accentHover: '#7390F3',
  },
  semantic: {
    success: '#16805B',
    warning: '#B7791F',
    danger: '#C43232',
  },
} as const;

export const spacing = {
  1: '4px',
  2: '8px',
  3: '12px',
  4: '16px',
  6: '24px',
  8: '32px',
} as const;

export const radius = {
  sm: '8px',
  md: '12px',
  lg: '16px',
} as const;

export const typography = {
  fontFa: "'Vazirmatn', system-ui, -apple-system, sans-serif",
  fontEn: "'Inter', system-ui, -apple-system, sans-serif",
  bodySize: '15px',
  headingMin: '20px',
  headingMax: '28px',
} as const;

export const touchTargetMin = '44px';
