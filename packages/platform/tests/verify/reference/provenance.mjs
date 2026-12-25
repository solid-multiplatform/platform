/**
 * Provenance of a reference model: how much each number can be trusted, and
 * where it comes from (design/verify 3.2). Plain ESM with JSDoc types: Node
 * runs it without a loader, and vitest tests import it.
 *
 * | grade         | meaning                                                         | may fail a test |
 * | ------------- | --------------------------------------------------------------- | --------------- |
 * | `primary`     | transcribed from the platform's source or documentation        | yes             |
 * | `decoded`     | from a cited reverse engineering of the runtime, naming a symbol | yes            |
 * | `measured`    | fitted to a committed device or simulator trace                 | yes             |
 * | `provisional` | a plausible model awaiting a trace                              | no: it reports  |
 *
 * A model is made of components (the deceleration law, the rubber band, a
 * spring mapping...), each with its own provenance. A comparison is gated
 * only if every component it used is gated.
 */

/** @typedef {'primary' | 'decoded' | 'measured' | 'provisional'} Grade */
/**
 * One source. `source` names the document, file or session; `at` the symbol,
 * section or line; `note` what was taken from it or what is still missing.
 * @typedef {{ source: string, at?: string, note?: string }} Cite
 */
/** @typedef {{ grade: Grade, cite: Cite[] }} Provenance */
/**
 * What every reference model exports. `components` maps a component id to
 * its provenance; a reference built from the model lists the ids it used.
 * @typedef {{
 *   id: string,
 *   title: string,
 *   provenance: Provenance,
 *   constants: Record<string, unknown>,
 *   components: Record<string, Provenance>,
 * }} ReferenceModel
 */

/** @type {readonly Grade[]} */
export const GRADES = ['primary', 'decoded', 'measured', 'provisional'];

/**
 * A component of this grade may fail a test.
 * @param {Grade} grade
 */
export function gates(grade) {
  return grade === 'primary' || grade === 'decoded' || grade === 'measured';
}

/**
 * The weakest of some grades: what a composition of them is worth.
 * `provisional` is weaker than `measured`, `decoded` and `primary`, which
 * all gate; among those the order is primary, decoded, measured.
 * @param {Iterable<Grade>} grades
 * @returns {Grade}
 */
export function weakest(grades) {
  let worst = 0;
  for (const grade of grades) worst = Math.max(worst, GRADES.indexOf(grade));
  return GRADES[worst] ?? 'provisional';
}

/**
 * True when every component in `used` gates. An unknown component does not.
 * @param {ReferenceModel} model
 * @param {Iterable<string>} used
 */
export function isGated(model, used) {
  for (const id of used) {
    const component = model.components[id];
    if (component === undefined || !gates(component.grade)) return false;
  }
  return true;
}

/**
 * The components of `used` that do not gate, for a report.
 * @param {ReferenceModel} model
 * @param {Iterable<string>} used
 * @returns {string[]}
 */
export function ungated(model, used) {
  return [...used].filter((id) => {
    const component = model.components[id];
    return component === undefined || !gates(component.grade);
  });
}

/**
 * Every problem with a provenance: a known grade and at least one cite that
 * names a source; a decoded grade names a symbol (`at`).
 * @param {unknown} p
 * @param {string} where
 * @returns {string[]}
 */
export function validateProvenance(p, where) {
  /** @type {string[]} */
  const errors = [];
  if (p === null || typeof p !== 'object') return [`${where}: no provenance`];
  const { grade, cite } = /** @type {Record<string, unknown>} */ (p);
  if (!GRADES.includes(/** @type {Grade} */ (grade)))
    errors.push(
      `${where}: grade ${JSON.stringify(grade)} is not one of ${GRADES.join(', ')}`,
    );
  if (!Array.isArray(cite) || cite.length === 0)
    errors.push(`${where}: needs at least one cite`);
  else
    cite.forEach((c, i) => {
      if (
        c === null ||
        typeof c !== 'object' ||
        typeof c.source !== 'string' ||
        c.source.trim() === ''
      )
        errors.push(`${where}: cite ${i + 1} names no source`);
      else if (
        grade === 'decoded' &&
        i === 0 &&
        (typeof c.at !== 'string' || c.at.trim() === '')
      )
        errors.push(
          `${where}: a decoded grade's first cite names the symbol (at)`,
        );
    });
  return errors;
}

/**
 * Every problem with a model: an id, a provenance, constants, and components
 * each with a provenance. The model's own grade is a summary of its core;
 * each comparison is judged by the components it used.
 * @param {ReferenceModel} model
 * @returns {string[]}
 */
export function validateModel(model) {
  const where = `model ${model?.id ?? '(no id)'}`;
  /** @type {string[]} */
  const errors = [];
  if (typeof model?.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(model.id))
    errors.push(`${where}: id must be lower-case words joined by hyphens`);
  errors.push(...validateProvenance(model?.provenance, where));
  if (model?.constants === null || typeof model?.constants !== 'object')
    errors.push(`${where}: no constants`);
  const components = model?.components;
  if (
    components === null ||
    typeof components !== 'object' ||
    Object.keys(components).length === 0
  )
    errors.push(`${where}: no components`);
  else
    for (const [id, p] of Object.entries(components))
      errors.push(...validateProvenance(p, `${where} component ${id}`));
  return errors;
}
