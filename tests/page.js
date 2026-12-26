// SPDX-License-Identifier: MIT
// A stand-in for the page, as in tests/app.test.js: the elements of index.html by id, with just
// the properties the scripts set. Asking for an id that index.html does not have fails the test.

import { readFileSync } from 'node:fs';

export const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

export function makePage() {
  const elements = new Map();
  const element = (id) => {
    if (!html.includes(`id="${id}"`)) throw new Error(`index.html has no #${id}`);
    if (!elements.has(id)) {
      const listeners = {};
      elements.set(id, {
        id, hidden: new RegExp(`id="${id}"[^>]*\\shidden`).test(html),
        disabled: false, textContent: '', value: '', checked: false, files: [], className: '',
        listeners,
        addEventListener: (type, fn) => { listeners[type] = fn; },
        fire: (type) => listeners[type]?.({}),
        click() { this.clicked = (this.clicked ?? 0) + 1; return listeners.click?.({}); },
      });
    }
    return elements.get(id);
  };
  const shown = () => [...elements.values()].map((e) => e.textContent).join('\n');
  return { $: element, elements, shown, html };
}
