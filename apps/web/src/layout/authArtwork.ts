/**
 * The key art beside the signed-out forms. Nobody is signed in there, so the list is fixed rather
 * than asked of the API. These are AniList's own cover and banner files, shown from their host as
 * cover art is everywhere else in Akiba; the rights stay with each show's owners.
 */

const HOST = 'https://s4.anilist.co/file/anilistcdn/media/anime';
const cover = (file: string) => `${HOST}/cover/large/${file}`;
const banner = (file: string) => `${HOST}/banner/${file}`;

const FRIEREN = cover('bx154587-qQTzQnEJJ3oB.jpg');
const ONE_PIECE = cover('bx21-ELSYx3yMPcKM.jpg');
const DEMON_SLAYER = cover('bx101922-WBsBl0ClmgYL.jpg');
const JUJUTSU = cover('bx113415-LHBAeoZDIsnF.jpg');
const CHAINSAW = cover('bx127230-DdP4vAdssLoz.png');
const SPY_FAMILY = cover('bx140960-Kb6R5nYQfjmP.jpg');

/** Log in: the posters that drift past. */
export const WALL: readonly string[] = [
  FRIEREN,
  ONE_PIECE,
  DEMON_SLAYER,
  JUJUTSU,
  SPY_FAMILY,
  cover('bx16498-buvcRTBx4NSm.jpg'), // Attack on Titan
  cover('bx21519-SUo3ZQuCbYhJ.png'), // Your Name.
  cover('bx1-GCsPm7waJ4kS.png'), // Cowboy Bebop
  cover('bx5114-nSWCgQlmOMtj.jpg'), // Fullmetal Alchemist: Brotherhood
  cover('bx21827-ubzq619ZA2E9.png'), // Violet Evergarden
  cover('bx9253-tIUXF2gfU8Sg.jpg'), // Steins;Gate
  cover('bx20464-ooZUyBe4ptp9.png'), // HAIKYU!!
  CHAINSAW,
  cover('bx101348-2fhDFPCuMNiz.jpg'), // Vinland Saga
  cover('bx21459-nYh85uj2Fuwr.jpg'), // My Hero Academia
  cover('bx11061-y5gsT1hoHuHw.png'), // Hunter x Hunter
  cover('bx21507-6YUSbh2m0N1p.jpg'), // Mob Psycho 100
  cover('bx20954-sYRfE5jQRtSB.jpg'), // A Silent Voice
  cover('bx20665-TLgkL8T8IRFd.png'), // Your lie in April
  cover('bx105333-GybuoSoOZfpH.jpg'), // Dr. STONE
];

/** Sign up, shot one: three slanted strips. */
export const STRIPS: readonly string[] = [JUJUTSU, ONE_PIECE, CHAINSAW];

/** Sign up, shot two: the full picture under the title. */
export const HERO = ONE_PIECE;

/** Sign up, shot three: three bands across the screen. */
export const BANDS: readonly { readonly src: string; readonly position: string }[] = [
  { src: banner('16498-8jpFCOcDmneX.jpg'), position: 'center' },
  { src: banner('154587-ivXNJ23SM1xB.jpg'), position: 'center' },
  { src: SPY_FAMILY, position: 'center 28%' },
];
