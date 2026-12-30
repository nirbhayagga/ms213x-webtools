// SPDX-License-Identifier: MIT
//
// The WebHID side: which devices to ask for, what a connected device is, and a transport
// (set / get of one 8-byte feature report) for src/protocol.js.
//
// This file uses nothing but the HIDDevice object it is given, so tests/ can hand it a
// simulated device. Only requestCard() touches navigator.hid.
//
// Report framing, as in the Windows build of the native tool: the report ID and the length come
// from the card's report descriptor (device.collections), not from a table. open-ms213x declares
// report ID 1, the stock firmware and the ROM loader of the MS2130 / MS2131 declare none (ID 0).
// With WebHID the ID is always a separate argument and never part of the data that is sent.

import { findCard, TIMEOUT } from './protocol.js';

export const FILTERS = Object.freeze([
  { vendorId: 0x345f, productId: 0x2130 }, // MS2130
  { vendorId: 0x345f, productId: 0x2131 }, // MS2131
  { vendorId: 0x534d, productId: 0x2130 }, // ROM loader of both
  { vendorId: 0x345f, productId: 0x2132 }, // MS2130S: recognised, so that the page can say why not
  { vendorId: 0x345f, productId: 0x2133 }, // MS2131S: the same
  { vendorId: 0x345f, productId: 0x0001 }, // their ROM loader
]);

export function hasWebHid() {
  return typeof navigator !== 'undefined' && 'hid' in navigator;
}

/** An error of the transport, with a message in plain words. */
export class TransportError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'TransportError';
  }
}

/**
 * The feature report of a device that can hold the 8 bytes of a command:
 * { reportId, byteLength } (byteLength without the ID), or null when there is none.
 */
export function featureShape(device) {
  const walk = (collections) => {
    for (const c of collections ?? []) {
      for (const r of c.featureReports ?? []) {
        let bits = 0;
        for (const item of r.items ?? []) bits += (item.reportSize ?? 0) * (item.reportCount ?? 0);
        const byteLength = Math.ceil(bits / 8);
        if (byteLength >= 8 && byteLength <= 64) return { reportId: r.reportId ?? 0, byteLength };
      }
      const inner = walk(c.children);
      if (inner) return inner;
    }
    return null;
  };
  return walk(device.collections);
}

/**
 * What a HIDDevice is: null = not a card, else
 * { s, board, firmware, shape } with firmware 'open-ms2130' | 'stock' | 'rom' | 'unknown'.
 * The native tool prints the manufacturer and product strings; WebHID only has the product
 * name, and stock cards carry many names. The report ID tells the two apart: open-ms213x
 * declares one, the stock firmware of the MS2130 and MS2131 does not. On an MS2130S or MS2131S
 * both declare one, so there the page cannot tell and says 'unknown'.
 */
export function identify(device) {
  const card = findCard(device.vendorId, device.productId);
  if (!card) return null;
  const shape = featureShape(device);
  let firmware = 'rom';
  if (card.board) firmware = card.s ? 'unknown' : shape && shape.reportId !== 0 ? 'open-ms2130' : 'stock';
  return { ...card, firmware, shape };
}

export function describe(info) {
  const fw = { 'open-ms2130': 'running open-ms213x', stock: 'running the stock firmware', rom: 'in the ROM loader' }[info.firmware];
  if (!info.board) return info.s ? 'ROM loader of an MS2130S or MS2131S' : 'ROM loader (MS2130 or MS2131, it cannot tell which)';
  // No firmware is named for an S board: stock and open-ms213x look the same from here
  if (info.s || !fw) return `${info.board.name} (not supported here)`;
  return `${info.board.name}, ${fw}`;
}

/** What went wrong, for a person. phase = 'open' | 'send' | 'receive'. */
export function explainError(e, phase) {
  const browser = e?.message ? ` (the browser says: ${e.message})` : '';
  const udev =
    'On Linux this is normally a missing permission for the hidraw device: a udev rule is needed, see the README. ';
  if (phase === 'open') {
    if (e?.name === 'InvalidStateError') return 'The card is already being opened or is open in this page.' + browser;
    return (
      'The browser could not open the card. ' + udev +
      'Otherwise another program may be holding it: close OBS, llmon and other programs that use the card, ' +
      'then unplug, replug and connect again.' + browser
    );
  }
  if (e?.name === 'InvalidStateError') {
    return 'The card is not open any more. Was it unplugged? Plug it in and connect again.' + browser;
  }
  if (e?.name === 'NotFoundError') return 'The card is gone. Plug it in and connect again.' + browser;
  const what = phase === 'send' ? 'did not take a command' : 'did not answer';
  return (
    `The card ${what}. It may have been unplugged, another program may be using it (close OBS, llmon and ` +
    'other programs that use the card), or the browser may not be allowed to use it. ' + udev + browser
  );
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TransportError(`The card did not answer within ${ms / 1000} s.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class WebHidTransport {
  /** @param device an open HIDDevice  @param shape from featureShape() */
  constructor(device, shape) {
    this.device = device;
    this.reportId = shape.reportId;
    this.byteLength = shape.byteLength;
  }

  async set(cmd, timeoutMs = TIMEOUT) {
    const data = new Uint8Array(this.byteLength); // the whole report as declared, zero filled
    data.set(cmd.subarray(0, 8));
    try {
      await withTimeout(this.device.sendFeatureReport(this.reportId, data), timeoutMs);
    } catch (e) {
      if (e instanceof TransportError) throw e;
      throw new TransportError(explainError(e, 'send'), { cause: e });
    }
  }

  async get() {
    let view;
    try {
      view = await withTimeout(this.device.receiveFeatureReport(this.reportId), TIMEOUT);
    } catch (e) {
      if (e instanceof TransportError) throw e;
      throw new TransportError(explainError(e, 'receive'), { cause: e });
    }
    const b = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    // Browsers differ in whether the report ID is in front of what comes back. The declared
    // length settles it: one byte more than the report means the ID is there.
    let skip;
    if (b.length === this.byteLength + 1) skip = 1;
    else if (b.length === this.byteLength) skip = 0;
    else if (b.length > 8 && this.reportId !== 0 && b[0] === this.reportId) skip = 1;
    else skip = 0;
    if (b.length < skip + 8) throw new TransportError('The reply has the wrong length.');
    return b.slice(skip, skip + 8);
  }
}

/**
 * Ask the user for a card (needs a click) and open it.
 * Returns { device, info, transport }. Throws TransportError; returns null when the user
 * closed the chooser without picking one.
 */
export async function requestCard() {
  const devices = await navigator.hid.requestDevice({ filters: FILTERS.map((f) => ({ ...f })) });
  if (!devices.length) return null;
  // One card can show up as several HID devices (one per top-level collection); take the one
  // with the feature report.
  let pick = null;
  for (const device of devices) {
    const info = identify(device);
    if (info && (info.shape || !pick)) pick = { device, info };
    if (pick?.info.shape) break;
  }
  if (!pick) throw new TransportError('That device is not an MS2130 or MS2131 card.');
  if (!pick.info.shape) {
    throw new TransportError("The card's HID interface has no feature report that holds 8 bytes. This page cannot talk to it.");
  }
  if (!pick.device.opened) {
    try {
      await pick.device.open();
    } catch (e) {
      throw new TransportError(explainError(e, 'open'), { cause: e });
    }
  }
  return { ...pick, transport: new WebHidTransport(pick.device, pick.info.shape) };
}

/**
 * Open a HIDDevice the page already has (one that came back after a restart, see
 * src/reconnect.js): no chooser. Returns { device, info, transport }; throws TransportError.
 */
export async function openDevice(device) {
  const info = identify(device);
  if (!info) throw new TransportError('That device is not an MS2130 or MS2131 card.');
  if (!info.shape) {
    throw new TransportError("The card's HID interface has no feature report that holds 8 bytes. This page cannot talk to it.");
  }
  if (!device.opened) {
    try {
      await device.open();
    } catch (e) {
      throw new TransportError(explainError(e, 'open'), { cause: e });
    }
  }
  return { device, info, transport: new WebHidTransport(device, info.shape) };
}
