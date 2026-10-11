// The flex chain puzzle, wrapped in the interface the server expects.
import { deriveParams } from './params.js';
import { renderPage } from './render.js';
import { evaluate } from './model.js';
export const puzzle = {
  deriveParams,
  renderPage,
  hits: (p, n) => n >= 1 && n <= p.candidates && evaluate(p, n, p.offsets[n]).w === 0,
};
