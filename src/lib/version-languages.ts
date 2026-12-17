/** Plain text and the formats the workbench can actually preview. Loading all
 * programming languages would dominate the comparison window's startup. */
export { createLowlight } from 'lowlight';
import markdown from 'highlight.js/lib/languages/markdown';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import plaintext from 'highlight.js/lib/languages/plaintext';

export const all = { markdown, json, yaml, plaintext };
