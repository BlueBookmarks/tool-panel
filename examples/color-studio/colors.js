// Common sRGB colors, grouped by hue for browsing.
export const groups = [
  ['红与粉', [['陶土红', '#B85C45'], ['番茄红', '#FF6347'], ['珊瑚红', '#FA8072'], ['绯红', '#DC143C'], ['玫瑰粉', '#FF69B4'], ['浅粉', '#FFB6C1']]],
  ['橙与黄', [['赭石', '#A0522D'], ['巧克力', '#D2691E'], ['橙色', '#FFA500'], ['金黄', '#FFD700'], ['小麦色', '#F5DEB3'], ['柠檬绸', '#FFFACD']]],
  ['绿与青', [['深橄榄绿', '#556B2F'], ['海绿', '#2E8B57'], ['青绿', '#008080'], ['浅海绿', '#20B2AA'], ['碧绿', '#7FFFD4'], ['蜜瓜绿', '#F0FFF0']]],
  ['蓝与紫', [['海军蓝', '#000080'], ['皇家蓝', '#4169E1'], ['矢车菊蓝', '#6495ED'], ['天蓝', '#87CEEB'], ['蓝紫', '#8A2BE2'], ['薰衣草', '#E6E6FA']]],
  ['黑白与灰', [['黑色', '#000000'], ['炭灰', '#30343B'], ['石板灰', '#708090'], ['银色', '#C0C0C0'], ['烟白', '#F5F5F5'], ['白色', '#FFFFFF']]],
];

export function normalizeHex(value) {
  const digits = value.trim().replace(/^#/, '');
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(digits)) return null;
  return '#' + (digits.length === 3 ? [...digits].map(c => c + c).join('') : digits).toUpperCase();
}

export function rgb(hex) {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
}

function hueAndChroma(hex) {
  const [r, g, b] = rgb(hex).map(v => v / 255);
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  if (chroma === 0) return [0, 0];
  let sector;
  if (max === r) sector = (g - b) / chroma;
  else if (max === g) sector = (b - r) / chroma + 2;
  else sector = (r - g) / chroma + 4;
  return [(sector * 60 + 360) % 360, chroma];
}

function hsl(hue, saturation, lightness) {
  const amplitude = saturation * Math.min(lightness, 1 - lightness);
  const channel = offset => {
    const k = (offset + hue / 30) % 12;
    const value = lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return ('#' + [0, 8, 4].map(channel).join('')).toUpperCase();
}

export function luminance(hex) {
  const [r, g, b] = rgb(hex).map(value => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function buttonInk(hex) {
  const light = luminance(hex);
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? '#000000' : '#FFFFFF';
}

export function recommend(primary) {
  const [hue, chroma] = hueAndChroma(primary);
  const neutral = chroma < 0.08;
  const recipes = [
    { name: neutral ? '暖调点缀' : '邻近柔和', offset: 26, neutralHue: 32, saturation: 0.62, lightness: 0.68 },
    { name: neutral ? '冷调点缀' : '互补对比', offset: 180, neutralHue: 208, saturation: 0.52, lightness: 0.42 },
    { name: '低饱和自然', offset: 105, neutralHue: 130, saturation: 0.19, lightness: 0.55 },
  ];
  return recipes.map(recipe => {
    const h = neutral ? recipe.neutralHue : (hue + recipe.offset) % 360;
    return {
      name: recipe.name, primary,
      background: hsl(h, 0.31, 0.95),
      text: hsl(h, 0.18, 0.16),
      accent: hsl(h, recipe.saturation, recipe.lightness),
    };
  });
}
