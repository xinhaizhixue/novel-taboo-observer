import { it, expect } from 'vitest';
import { cssColour, over, ratio, threshold, type RGBA } from '../src/lib/readability';

it('检测器按实际文字层叠和字号区分阈值，拒绝猜测非 RGB 色彩', () => {
  const white: RGBA = [255, 255, 255, 1],
    black: RGBA = [0, 0, 0, 1];
  expect(cssColour('rgb(0, 0, 0)')).toEqual(black);
  expect(cssColour('color(display-p3 .1 .1 .1)')).toBeUndefined();
  const glass = cssColour('rgba(0, 0, 0, 0.5)')!;
  expect(over(glass, white)).toEqual([127.5, 127.5, 127.5, 1]);
  expect(over(glass, glass)).toEqual([0, 0, 0, 0.75]);
  expect(over(white, glass)).toEqual(white);
  expect(ratio(black, white)).toBeCloseTo(21);
  expect(ratio(over(glass, white), white)).toBeLessThan(threshold(18, 700));
  expect(ratio(over(glass, white), white)).toBeGreaterThan(threshold(19, 700));
  expect(threshold(24, 400)).toBe(3);
  expect(threshold(23, 600)).toBe(4.5);
});
