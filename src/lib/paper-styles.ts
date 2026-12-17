import type { CSSProperties } from 'react';
import type { Settings } from '../shared/types';
type Appearance = Settings['appearance'];
const fonts = {
  serif: '"Songti SC","STSong","Noto Serif CJK SC",serif',
  system: '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif',
  kai: '"Kaiti SC","STKaiti","KaiTi",serif',
};
export function paperStyles(look: Appearance): CSSProperties {
  return {
    '--book-width': look.width + 'px',
    '--book-leading': look.leading,
    '--book-size': look.size + 'px',
    '--book-font': fonts[look.font],
  } as CSSProperties;
}
