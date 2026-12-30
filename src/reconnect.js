// SPDX-License-Identifier: MIT
//
// Finding a card again after it restarted by itself (src/reload.js): to the browser the card
// that comes back is a new HIDDevice. The old one gets a "disconnect" event and leaves
// getDevices(); the new one shows up in getDevices() and in a "connect" event, but only when the
// browser still has the permission the user gave for the card. Chromium keeps it for a device
// that reports a USB serial number, which open-ms213x does. A ROM loader has none and is another
// USB ID, so it normally needs the chooser again.
//
// This file takes the hid object as an argument (navigator.hid in the page, a simulated one in
// the tests) and never opens a device or sends a report.

// The allowances of the native tool (tools/host_common.h of open-ms213x): 30 steps to leave, each
// 100 ms and up to 300 ms more while the card is silent (the loader reads the flash before the
// card is off USB), then 100 steps of 100 ms to come back, counted from when it left.
export const STEP_MS = 100;
export const LEAVE_MS = 30 * (STEP_MS + 300);
export const BACK_MS = 100 * STEP_MS;

/**
 * Wait for a card that agreed to restart.
 *
 * hid        getDevices(), addEventListener / removeEventListener for 'connect' and 'disconnect'
 * oldDevice  the HIDDevice that was connected
 * opts.identify   identify() of src/webhid.js
 * opts.before     the devices getDevices() listed before the restart was asked for
 * opts.now, opts.sleep   for tests
 *
 * Returns { outcome, device?, info? }:
 *   'back'    the same board is there again as firmware: device and info are the new ones
 *   'rom'     a ROM loader appeared that was not there before: the loader did not take the image
 *   'none'    the card left and the page saw nothing come back (no permission, or it is gone)
 *   'stayed'  the card never left USB: it did not restart
 */
export async function waitForRestart(hid, oldDevice, opts) {
  const identify = opts.identify;
  const now = opts.now ?? (() => performance.now());
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const before = new Set(opts.before ?? []);
  before.add(oldDevice);
  const wanted = identify(oldDevice)?.board?.pid ?? oldDevice.productId;

  let gone = false;
  const arrived = [];
  const onDisconnect = (e) => { if (e.device === oldDevice) gone = true; };
  const onConnect = (e) => { if (e.device) arrived.push(e.device); };
  hid.addEventListener?.('disconnect', onDisconnect);
  hid.addEventListener?.('connect', onConnect);

  const listed = async () => {
    try {
      return (await hid.getDevices?.()) ?? [];
    } catch {
      return [];
    }
  };

  try {
    const start = now();
    while (!gone && now() - start < LEAVE_MS) {
      await sleep(STEP_MS);
      if (!gone && !(await listed()).includes(oldDevice)) gone = true;
    }
    if (!gone) return { outcome: 'stayed' };

    const left = now();
    while (now() - left < BACK_MS) {
      let rom = null;
      for (const device of [...arrived, ...(await listed())]) {
        if (before.has(device)) continue;
        const info = identify(device);
        if (!info) continue;
        if (info.board && info.board.pid === wanted && info.shape) return { outcome: 'back', device, info };
        if (!info.board && !info.s) rom = { outcome: 'rom', device, info };
      }
      if (rom) return rom;
      await sleep(STEP_MS);
    }
    return { outcome: 'none' };
  } finally {
    hid.removeEventListener?.('disconnect', onDisconnect);
    hid.removeEventListener?.('connect', onConnect);
  }
}
