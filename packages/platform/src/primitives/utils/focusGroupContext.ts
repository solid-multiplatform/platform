import { createContext } from 'solid-js';
import type { FocusTraversal } from '../../sdk/focus.js';

/**
 * The traversal of the nearest enclosing `FocusGroup`: a field whose Return
 * key says Next moves along it. Internal to the primitives.
 */
export const FocusGroupContext = createContext<FocusTraversal>();
