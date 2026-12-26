// SPDX-License-Identifier: MIT
//
// The page's entry point. It loads exactly one of two modules:
//   src/app.js   the real page, which talks to a card
//   src/demo.js  with ?demo=<state> in the address: a picture of one state of the page, for
//                looking at the layout without a card (see the README for the states)
// The demo never loads src/app.js or src/webhid.js, so nothing in it can reach a device.

const demo = new URLSearchParams(window.location.search).get('demo');
if (demo !== null) import('./demo.js').then((m) => m.show(demo));
else import('./app.js');
