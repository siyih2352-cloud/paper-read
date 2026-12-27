import type { ThemePreset } from '../../shared/types';

export interface ThemePresetPreviewColors {
  bg1: string;
  bg2: string;
  border: string;
  text: string;
  accent: string;
  accentFg: string;
}

export interface ThemePresetDefinition {
  id: ThemePreset;
  name: string;
  subtitle: string;
  serifHeading?: boolean;
  light: ThemePresetPreviewColors;
  dark: ThemePresetPreviewColors;
}

export const THEME_PRESETS: ThemePresetDefinition[] = [
  {
    id: 'default',
    name: '跟随反重力',
    subtitle: '原生宿主配色，无缝融合',
    light: {
      bg1: '#ffffff',
      bg2: '#f4f6f9',
      border: '#dfe3ea',
      text: '#17191c',
      accent: '#2563eb',
      accentFg: '#ffffff',
    },
    dark: {
      bg1: '#14161a',
      bg2: '#1c1f25',
      border: '#2d323d',
      text: '#eceff4',
      accent: '#3b82f6',
      accentFg: '#ffffff',
    },
  },
  {
    id: 'claude',
    name: 'Claude',
    subtitle: '暖纸赤陶 · 温润衬线标题',
    serifHeading: true,
    light: {
      bg1: '#faf9f5',
      bg2: '#f2f0e7',
      border: '#dedad0',
      text: '#1f1e1b',
      accent: '#c96442',
      accentFg: '#ffffff',
    },
    dark: {
      bg1: '#1f1e1c',
      bg2: '#272623',
      border: '#393631',
      text: '#f0ede6',
      accent: '#d4714f',
      accentFg: '#ffffff',
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    subtitle: '极简黑白灰 · 工程利落风',
    light: {
      bg1: '#ffffff',
      bg2: '#f7f7f8',
      border: '#e1e2e6',
      text: '#0d0d0d',
      accent: '#171717',
      accentFg: '#ffffff',
    },
    dark: {
      bg1: '#111214',
      bg2: '#18191d',
      border: '#2a2c32',
      text: '#f3f4f6',
      accent: '#eceef2',
      accentFg: '#111214',
    },
  },
  {
    id: 'linear',
    name: 'Linear',
    subtitle: '冷石板灰 · 靛紫微光',
    light: {
      bg1: '#fcfcfd',
      bg2: '#f4f5f8',
      border: '#dfe2eb',
      text: '#16181d',
      accent: '#5e6ad2',
      accentFg: '#ffffff',
    },
    dark: {
      bg1: '#121318',
      bg2: '#191b23',
      border: '#292d3b',
      text: '#edf0f7',
      accent: '#7c85f2',
      accentFg: '#ffffff',
    },
  },
  {
    id: 'paper',
    name: '护眼墨纸',
    subtitle: '低眩光宣纸 · 墨绿舒读',
    light: {
      bg1: '#f7f4ec',
      bg2: '#efeae0',
      border: '#dad4c5',
      text: '#232622',
      accent: '#2e6f5e',
      accentFg: '#ffffff',
    },
    dark: {
      bg1: '#171b18',
      bg2: '#1f2521',
      border: '#2f3831',
      text: '#e8ece7',
      accent: '#4ca98e',
      accentFg: '#0e1714',
    },
  },
];

export function applyThemePreset(preset?: ThemePreset): void {
  const safe: ThemePreset =
    preset && THEME_PRESETS.some((p) => p.id === preset) ? preset : 'default';
  if (safe === 'default') {
    document.documentElement.removeAttribute('data-preset');
  } else {
    document.documentElement.setAttribute('data-preset', safe);
  }
}
