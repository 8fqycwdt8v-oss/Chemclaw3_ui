/**
 * The two pieces of the structure panel the composer needs before the panel itself has loaded:
 * which dropped files it reads, and what it says about a molecule too complex to name. The panel
 * (`StructureInput.tsx`) is fetched the first time it is opened.
 */

/**
 * Structure file extensions this panel reads; shared with the composer's drop routing. Checked here
 * because the picker's `accept=` does not filter drops.
 */
export const STRUCTURE_FILE = /\.(mol|sdf|mdl)$/i;

/**
 * What both checking surfaces say about a molecule RDKit read and could not name; each appends one
 * clause of its own. The limit is the JS stack at the moment of the call, so a second check may
 * differ — said plainly, with no retry button (`scripts/measure-rdkit-rangeerror.mjs`;
 * `tests/rdkitTooComplex.test.tsx`, `e2e/rdkit-too-complex.spec.ts`).
 */
export const TOO_COMPLEX_EXPLANATION =
  'RDKit read this as a molecule and then ran out of stack naming it, so it is too complex to ' +
  'name here. Nothing is wrong with it as chemistry: it is a limit of the JavaScript stack at ' +
  'the moment of the check rather than of the structure, so checking the same structure again ' +
  'may give a different answer.';
