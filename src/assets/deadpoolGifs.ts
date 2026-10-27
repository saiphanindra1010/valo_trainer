export const DEADPOOL_GIFS = {
  hype: [
    'https://media.giphy.com/media/xT5LMHxhOfscxPfIfm/giphy.gif',
    'https://media.giphy.com/media/26BRoHPH1sWb2sF8M/giphy.gif'
  ],
  roast: [
    'https://media.giphy.com/media/l4pTdcifPZLpDjL1e/giphy.gif',
    'https://media.giphy.com/media/3o7TKQ8kAPpN38G2pu/giphy.gif'
  ],
  whiff: [
    'https://media.giphy.com/media/3o6ZsUJ44ffpnAW7Dy/giphy.gif',
    'https://media.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif'
  ]
} as const;

export type GifMood = keyof typeof DEADPOOL_GIFS;

export function pickGif(mood: GifMood, seed: string): string {
  const arr = DEADPOOL_GIFS[mood];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return arr[h % arr.length];
}
