/**
 * The gallery's fonts, for every entry. The family, and the weight names the
 * scene builds from it: bold is a real face ("Roboto700"), not a synthesised
 * one. A weight with no face registered parks its text, so only real faces
 * are listed. Each entry serves the atlases under `./fonts`.
 */
import type { FontLoadOptions } from '@solid-multiplatform/platform';

export const fonts: FontLoadOptions[] = [
  {
    type: 'msdf',
    fontFamily: 'Roboto',
    aliases: ['Roboto500'],
    atlasUrl: './fonts/Roboto-Regular.msdf.png',
    atlasDataUrl: './fonts/Roboto-Regular.msdf.json',
  },
  {
    type: 'msdf',
    fontFamily: 'Roboto700',
    aliases: ['Roboto900'],
    atlasUrl: './fonts/Roboto-Bold.msdf.png',
    atlasDataUrl: './fonts/Roboto-Bold.msdf.json',
  },
];
