import { createContext } from 'react';
import type { Settings } from '../shared/types';

// Match third-party renderers that need a theme before generating their content.
export const PaperTheme = createContext<Settings['appearance']['theme']>('paper');
