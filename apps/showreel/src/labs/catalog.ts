/**
 * The Labs: the framework's instrument (design 10). Each lab is reached at
 * `/lab/<id>`; until its unit lands it says what it waits for.
 */
export interface LabDef {
  id: string;
  title: string;
  /** What the lab shows. */
  summary: string;
  /** The unit that brings it; unset once it is here. */
  arrives?: string;
}

export const labs: readonly LabDef[] = [
  {
    id: 'diagnostics',
    title: 'Diagnostics',
    summary:
      'Target, renderer, viewport, safe area, services, fonts and media staging.',
  },
  {
    id: 'services',
    title: 'Services',
    summary: 'Every service with its live status on this target.',
    arrives: 'app-u03',
  },
  {
    id: 'input',
    title: 'Input',
    summary: 'Hover, context menu, wheel, text selection and keyboard walk.',
    arrives: 'app-u03',
  },
  {
    id: 'motion',
    title: 'Motion',
    summary:
      'Every motion primitive with play, interrupt and reverse, native on Roku.',
    arrives: 'app-u04',
  },
  {
    id: 'primitives',
    title: 'Primitives',
    summary: 'Every exported primitive, used for real or as a specimen.',
    arrives: 'app-u04',
  },
  {
    id: 'images',
    title: 'Image wall',
    summary: 'Thousands of posters with request sizing and cancellation.',
    arrives: 'wave 2',
  },
  {
    id: 'scroll',
    title: 'Scroll physics',
    summary: 'Fling, rubber band and snap, traced against the platform.',
    arrives: 'wave 2',
  },
  {
    id: 'insets',
    title: 'Insets and keyboard',
    summary: 'Safe area, cutouts, system bars and the keyboard, with numbers.',
    arrives: 'wave 2',
  },
  {
    id: 'text',
    title: 'Text',
    summary: 'Wrapping, truncation, scripts and font scale.',
    arrives: 'wave 2',
  },
];

export const labById = (id: string): LabDef | undefined =>
  labs.find((lab) => lab.id === id);
