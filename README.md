# ms213x-webtools

A web page that backs up, writes and checks the firmware of MacroSilicon **MS2130** and **MS2131** HDMI capture cards, right from the browser over USB (WebHID). Nothing to install, no driver to change. On a card that already runs open-ms213x it also shows the card's status and changes its settings. The repository is `ms213x-webtools`.

**Open it: <https://ms213x-webtools.pages.dev/>** (Chrome or Edge on a computer; Firefox and Safari have no WebHID).

It's a port of `open-ms2130-flash`, the flash tool of the [open-ms213x](https://github.com/columna1/open-ms213x) firmware, and runs the same checks before it erases anything. The firmware project was called open-ms2130 until 2026-12-28; its tools and the card's USB name keep the old name.

This is a separate project, not part of open-ms213x and not affiliated with MacroSilicon. I contribute to open-ms213x, but this page is my own and isn't maintained or endorsed by that project. Problems with the page belong here, not in the firmware's issue tracker.

> **Status: early.** The page has backed up, compared and written real MS2130 and MS2131 cards, from open-ms213x, from the stock firmware and in recovery mode, in Chromium on Linux, and an MS2131 on Windows 11. Chrome and Edge themselves, macOS and some settings are untried: see [What has been tried](#what-has-been-tried), and start with a spare card if you have one.

## What it does

The page has five steps. The current one is highlighted, later ones are locked and say what they're waiting for, finished ones show their result.

1. **Connect**: shows which board the card is and what's on it: open-ms213x (with its build ID), the stock firmware, or nothing (the card is in recovery mode, where the chip's built-in ROM loader answers). For a card in recovery mode, which cannot say which board it is, the page looks whether the flash holds what looks like an MS2131's serial number and says so as a hint; you still choose the board.
2. **Back up**: reads the whole firmware (64 KiB) and saves it as a file through the browser's download. A flash that reads as empty (`FF` everywhere) is not saved and does not count as a backup, as in the native tool.
3. **Choose firmware**: a firmware file from your computer, or, where the page is published with them, the latest release or a tested build of main or pre-release (see [Hosted images](#hosted-images)). The page checks it as soon as you choose it, says which board it's for, and warns right away if that isn't the connected card. "Compare with the card" is here too: it tells you whether the card already has that file, and where the first difference is. It writes nothing.
4. **Write**: erases the card, writes the file (header page last), reads everything back and compares. Progress shows what's happening and the time so far. A bar at the bottom says not to unplug, only while the write runs. A write that was refused or failed is shown here, with how to recover; the step's one line then says what went wrong, and "Write again" stays.
5. **Done**: what happened and what to do next. Either the card restarted by itself and is running the new firmware (the page names the build before and after, and says so when the two are the same), or you unplug it and plug it back in. After a write that was checked, step 4 puts its options away and only names the file that's on the card. "Write another file" here opens steps 3 and 4 again; so does choosing another file in step 3.

"Details" at the bottom has the log in the native tool's words, with a copy button. It starts with the page's own version, which the footer shows too. It never contains a serial number.

### Status and settings

Below the steps, for a connected card that runs open-ms213x: what `open-ms2130-ctl` shows and sets, as far as it needs no command line. Two sections that open, **both closed at first**, and nothing in them writes firmware. They only exist on open-ms213x: before a card is connected, on stock firmware, in recovery mode (the ROM loader) and on an MS2130S both are greyed, have nothing inside, and say why in their one line ("Needs open-ms213x on the card. This card runs the stock firmware."). Nothing is sent to such a card for them. **The card is only read while one of them is open**: opening a section reads what it shows, and with both closed the page sends the card nothing for them.

- **Card status**, read-only. Closed, it is one line, for example `2560x1440 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Low latency` (or "No signal", "Not streaming", or that nothing was read yet); it is from the last read and does not change while the section is closed. Open, it has four lines: the HDMI input (size and rate), what goes out over USB (format, size, rate, streaming or not), the USB link and the latency mode. "More" has the colour format, where the picture is in the frame that is sent (its size, centred or in the top-left corner, scaled or 1:1; status protocol 22 or later), on an MS2131 the HDR setting, the memory and USB bus clocks (status protocol 16 / 20 or later) and the build with its status protocol. "Refresh" reads again. "Every 2 seconds" is off until ticked, because a read takes time from a running video; it waits while anything else uses the card, while the section is closed or the tab is hidden, and stops when the card leaves or stops answering.
- **The rate in "Over USB" is the one the card really sends** while a stream shows the input (status page 8, the output's timing). When that differs from what the capture program asked for, both are shown: "at 30 fps (60 asked for)". Without that page, or without a stream, it is the rate that was asked for.
- **Settings**, one row each: the control shows the value the card has now, next to it what the card starts with ("Card starts with Low", "(built in)" when nothing was saved), and "Save as default" when the two differ. Closed, the section says how many settings there are and which were changed since the card started.

  | Setting | Values | Needs |
  |---|---|---|
  | Latency | Tear-free, Low, Extreme | Extreme: status protocol 20 or later |
  | Keep the picture's shape (pillarbox) | On, Off, Native (1:1 in the top-left corner) | Native: status protocol 22 or later |
  | First copy of 30 fps games | On, Off | status protocol 15 or later |
  | HDR on HDMI OUT | On, Off | an MS2131 |
  | 3.5 mm output level | -73 to +6 dB, or muted | an MS2131 with the jack codec |

  What a setting does is behind "What is this?" in its row. A setting the firmware on the card lacks is off, with one line that says why; one the board cannot have (HDR and the jack on an MS2130) is not shown. A change the card turns down, or one that does not get through, is said so in the row, and the control then shows what the card really has. **Extreme overclocks the card** (its memory and its USB bus clock): the row says so, the page asks before it sets it, and says how to get back. After a change the page reads the settings and the status pages once more, whichever section is open.
- **Not here, on purpose:** the two overclock switches on their own (`fast-sdram`, `fast-usb`: Extreme is the one switch for both, and the firmware's own description of them is "an overclock, so off by default"), `usb2`, `hpd`, `fit`, test patterns and blanking, EDIDs, "reset all saved settings" (it also drops a saved EDID), register and flash dumps, and everything for the MS2130S. Use `open-ms2130-ctl` for those.
- A value from firmware newer than the page (a clock, a size, a format) is shown as its number ("value 5"), never as something else. The page knows the values up to status protocol 23.
- With status protocol 21, a 2560x1440 YUY2 stream at 60 or 50 fps raises the clocks by itself while it runs, in every latency setting: the "Clocks" line then says 273 MHz and, from a 60 Hz source, 309 MHz. That is not Extreme, which goes to 282 and 320 MHz. From status protocol 23 the fast USB bus clock is 336 MHz in both cases. A status read during such a stream can cost a frame.

The layouts are those of `docs/registers.md` of open-ms213x ("USB HID Vendor Protocol": status pages `0xA1`, settings op `0xA2`) and of `tools/open_ms2130_ctl.c`. The pages with the flash's unique ID (5, 6 and 10), which is the card's USB serial number, are never read.

Tried on an MS2131 so far (status, latency, first copy, saving); the rest is in [What has been tried](#what-has-been-tried).

### Starting the new firmware without a replug

An MS2130 or MS2131 that runs open-ms213x with status protocol 19 or later can restart through the chip's own flash loader, which loads the new image as a replug does. After a verified write the page asks the card to do that when all of these hold, and otherwise ends with the replug message as before:

- the connected card is an MS2130 or MS2131 that runs open-ms213x, and the file was written as that board (not with the board chosen by hand as the other one),
- its status page 4 reports protocol >= 19 and has bit 2 of `d4` set (asked again right before the command),
- the image that was just written and verified has the 8 bytes `90 FF FF 74 01 F0 80 FE` at image offset `0x30 + 0xF6E3`,
- "Restart the card when it's done" is ticked (it is by default; when the card or the file cannot do it, the box is off and says why).

The command is HID op `A4 01 'L' 'D'`; the card answers `[A4, 01, result]` and leaves USB once that answer was read. Result 0 means it restarts; 1 to 5 are refusals, each shown as a sentence. The firmware project measured about 3.5 s off USB on an MS2130 with the native tool. The page allows what that tool allows: up to 12 s for the card to leave USB, then up to 10 s for it to come back:

- **The card is back and the browser still has the permission for it**: the page connects to it without a chooser, checks that it is the same board running open-ms213x and says "The card restarted and runs the new firmware".
- **The page sees nothing come back**: "The card should have restarted. Press Connect to check." This is not an error. Browsers keep the permission for a device that reports a serial number, which open-ms213x does, but that is not confirmed for this card yet.
- **A ROM loader shows up instead**: the chip's loader did not accept the image. The page says so and gives the steps (connect it, choose the board, write again; no replug needed). The ROM loader is a different device to the browser, so it normally only appears after pressing Connect.
- **The card never leaves USB**: it did not restart; the replug message.

The card panel in step 1 also has a "Restart" button when the card can do it. It sends the same command with `go = 0` first, which only asks, and then `go = 1`.

Checks before anything is erased, the same as the native tool:

- The file is a firmware image: `3C C3` header, the length in the header, the header checksum and the code checksum.
- The image is for this board. Every open-ms213x and stock image seen so far contains the USB ID it enumerates with; the page compares it with the card's. An image for another board is refused and nothing is written.
- A card in the ROM loader cannot say which board it is, so you choose it (read the marking on the chip or the card's label). The same choice brings back a card that got the firmware of the other board. The choice never overrules what the image says.
- **MS2131** cards keep their 8-digit serial number in the flash at `0xFC40`. The page reads it first and writes it back with the new image, also when you restore a backup of another card. Firmware that would overlap it is refused. When the card has none (after an interrupted write from the stock firmware), the log says so, and that writing your backup of this card puts it back.
- The card can really be read: firmware that answers with zeros only (open-ms213x from before its report ID fix, `7083cd8`) is refused, and so is a card whose first bytes do not come back as an image header, which would mean that the reports are framed wrongly.

**Back up first.** "Write firmware" stays locked until you've backed up the connected card in this session, or ticked "I already have a backup, or I don't need one". The page doesn't back up by itself before each write, because it can't know whether a download really reached your disk. A card in recovery mode has no working firmware to back up, so there the page says so and "Back up" isn't the highlighted button: you tick the box. A backup is still possible; it saves what's left on the card. If the flash is completely empty there is nothing to save: the page says so, saves no file, and you tick the box to go on.

## Limits

- **Chrome, Edge and other Chromium browsers on a computer only.** Firefox and Safari have no WebHID; the page says so.
- **HTTPS or `http://localhost` only.** WebHID doesn't work on a page opened as a file (`file://`).
- **Slow protocol only.** A browser can send HID feature reports and nothing else, so the page uses the HID protocol of the ROM (6 bytes per write report, 8 per read) for every card. The fast whole-page protocol of open-ms213x needs vendor requests, which only the native tool on Linux and macOS has. Measured with the native tool on the same path (Windows 11, HID class driver), 62 KiB image:

  | On the card | Write | Read back |
  |---|---|---|
  | open-ms213x | 10 s | 15 s |
  | ROM loader (`534d:2130`) | 16 s | 22 s |
  | stock firmware | 37 s | 55 s |

- **MS2130 and MS2131 only.** An MS2130S (`345f:2132`) or MS2131S (`345f:2133`), or their ROM loader (`345f:0001`), is recognised and refused with a message; use the native tool for them.
- **"Latest release" and "Tested main build" (or "Tested pre-release") only work where the page is published with the images.** Run from a plain folder, both say "not available here" and you pick a local file. See [Hosted images](#hosted-images).
- **The restart without a replug needs open-ms213x from after v0.3.0** on the card and in the file, on an MS2130 or MS2131.
- **One page at a time, and nothing else using the card.** Close OBS, llmon, `open-ms2130-ctl watch` and anything else that uses the card. The browser can't lock the card, so another program talking to it during a write can spoil the write.
- **Status and settings while a capture runs** is what they are for, so OBS may stay open for those. But a second program that talks to the card's HID interface at the same moment (llmon, `open-ms2130-ctl`) can take the page's answer or get the page's: a line may then be wrong until the next refresh, and a setting may be reported as not taken. The page cannot see or prevent that.

## If a write is interrupted

The header page is written last, so a card whose write was interrupted has no header and can't start half a firmware. It isn't bricked: it comes up in recovery mode, where the chip's built-in ROM loader takes firmware again.

- **Still plugged in:** press "Write again". The firmware that was running still runs from memory and takes the file.
- **Unplugged, or replugged:** the card is now in recovery mode (`534d:2130`). Press Connect; it's a new device for the browser, listed as "USB Video" with Vendor: 0x534D. Choose the board in step 1, tick the box in step 2 (there's no working firmware to back up), choose the file and write. Then unplug the card and plug it back in.
- **MS2131 that was on stock firmware:** the stock firmware erases the serial number along with everything else, so after an interrupted write the card has none. Write your full 64 KiB backup in recovery mode to get it back: a card without a serial number takes the one in the file.
- **If the page can't do it:** `open-ms2130-flash -b ms2131 IMAGE` (or `-b ms2130`) on Linux or macOS, or `open-ms2130-flash.exe` on Windows, does the same through the ROM loader. A CH341A with a SOIC8 clip is the last resort.

To try this on purpose with a spare card: start a write, pull the cable about halfway, plug it back in and follow the second point.

## Nothing is uploaded

The page sends nothing anywhere. Firmware files are read from your disk into the tab's memory, and a backup is an ordinary download from the tab to your downloads folder. On an MS2131 the backup includes the card's serial number, so keep the file to yourself. The page never shows a serial number (WebHID doesn't even give it the USB serial string). The footer links open in a new tab; the page loads nothing from them.

The page reads two things besides its own files, both without sending any data:

- `firmware/index.json` and the images under `firmware/`, from the address the page itself comes from.
- GitHub's list of the release's files (`api.github.com`), only when you choose "Latest release" or a "Tested pre-release", to compare checksums.

Its Content-Security-Policy allows exactly these: `connect-src 'self' https://api.github.com`.

## Hosted images

A browser cannot read the release files from GitHub directly, and main builds need a login. So the images are served next to the page, in `firmware/`, with a list in `firmware/index.json`. `scripts/fetch-firmware.mjs` makes that folder. It is not in the repository.

```json
{
  "generated": "2026-12-25T06:17:00.000Z",
  "release": { "tag": "v0.3.0", "files": {
    "ms2130": { "name": "open_ms2130-v0.3.0.bin", "path": "release/open_ms2130-v0.3.0.bin", "size": 61040, "sha256": "..." },
    "ms2131": { "name": "open_ms2131-v0.3.0.bin", "path": "release/open_ms2131-v0.3.0.bin", "size": 63263, "sha256": "..." } } },
  "main": { "commit": "9046e9e7...", "date": "2026-12-25T05:12:00Z", "files": { "ms2130": { "...": "..." }, "ms2131": { "...": "..." } } }
}
```

Either section may be missing. `path` is relative to `firmware/`. `"pinned": true` in `main` marks a build chosen by hand, and `"tag"` next to it says that this build is a pre-release (below).

**The tested main build.** Releases of open-ms213x can be weeks apart, and some things the page does need firmware newer than the last one: the restart without a replug needs firmware from after v0.3.0. So next to the latest release the page offers one build of open-ms213x's main branch that I have run on my own MS2131 and MS2130 cards. It is the unchanged output of open-ms213x's CI for that commit, kept in `pinned/` with its checksums, and the page names the commit and its date. It is not an official release and not the newest main: I update it by hand, with `scripts/pin-main.mjs`, after a newer build has run on the cards. Once a release is as new as the pinned build, the page stops offering it.

**A tested pre-release.** The pinned build can also be a pre-release of open-ms213x. The page then calls it "Tested pre-release" and names its tag and date, as in "v0.4.0-pre.1, 2026-12-28". The files are the release's own, unchanged and under their own names, checked against its `SHA256SUMS`. Download the release's files into a folder, then:

```sh
node scripts/pin-main.mjs --from DIR --tag v0.4.0-pre.1 --commit 3d2f156fa570df46b8dabf25988ec6c53e71ff44 --date 2026-12-28T18:28:22Z
```

`DIR` holds `open_ms2130-v0.4.0-pre.1.bin`, `open_ms2131-v0.4.0-pre.1.bin` and `SHA256SUMS`; other files of the release are not looked at. `--commit` is the commit the tag points to and `--date` its time. `pinned.json` then has `"tag": "v0.4.0-pre.1"` next to the commit and the date. Without `--tag` the script pins a build of main as before, from the files of a CI run. Either way it uses no network, and a file that fails a check leaves `pinned/` as it was.

**What the page does.** On load it reads the index. Without one, or with one it cannot use, both choices stay off and say "not available here". With one, each choice shows its version. When you pick one, the page downloads the image for the connected board (for a card in recovery mode: the board you chose), and checks it:

- size and SHA-256 against the index;
- for a release, and for a tested pre-release (which has a tag on GitHub), the SHA-256 against the one GitHub lists for that release. If GitHub does not answer (offline, rate limit) or lists no checksum, the image is still used and "File check" says that this second check was skipped;
- then the same image checks as a local file. An image that is for another board than the card is not kept.

A download that fails a check is dropped and nothing can be written. The backup gate and the checks before a write are the same as for a file.

The check against the index only catches a damaged download, since both come from the same host. The check against GitHub is the independent one, and main builds without a tag do not have it.

Tried in headless Chromium 149 with a made-up `firmware/` folder and a simulated card: both choices show their version, the downloads and checksums pass the page's Content-Security-Policy, a wrong checksum in the index blocks the image, and with GitHub out of reach the release is still used and "File check" says so. Since then a tested main build offered by the page has been downloaded and written on a real card (see [What has been tried](#what-has-been-tried)). Not tried yet: a real answer from GitHub, for a release or for a pre-release.

**The script.** `node scripts/fetch-firmware.mjs` (Node 20 or later, no packages) downloads the two board images of the latest release, checks them against GitHub's checksums, the release's `SHA256SUMS` and the page's image checks, and writes `firmware/`. With `GITHUB_TOKEN` set it also takes the `open-ms2130-firmware` artifact of the newest successful CI run on `main` (this needs `unzip`). Without a token, as on the published site, it takes the build in `pinned/` instead, unless the release is as new. If no main build can be had, it is left out; if the release fails a check, the script stops and `firmware/` stays as it was. The new folder is made next to the old one and swapped in, so a run that breaks off leaves the old one whole.

**Publishing.** Cloudflare Pages builds the site itself from this repository (its Git integration), so no Cloudflare token is stored anywhere. Project settings: build command `npm run build`, output directory `site`, production branch `main`, environment variable `NODE_VERSION` = `22`. The command runs the tests, then the script above, then `scripts/collect-site.mjs`, which copies the files of the site (its list is in that script) into `site/`; a failing test publishes nothing. `_headers` there sets the security and cache headers, and `404.html` is what unknown addresses get. A push to main publishes. A new firmware release needs no push: once a day `.github/workflows/release-check.yml` compares the newest release with the one the site offers and, if they differ, asks Pages for a build through a deploy hook, an address kept in the repository secret `CLOUDFLARE_DEPLOY_HOOK` that can only start a build of this site. "Retry deployment" in the Pages dashboard does the same by hand. For "Latest main build", add `GITHUB_TOKEN` (a read-only token for public repositories) to the project's environment variables. `.github/workflows/ci.yml` only runs the tests.

## Run it locally

From this folder:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://localhost:8000/> in Chrome or Edge. `--bind 127.0.0.1` keeps the server to this computer.

### Linux: a udev rule is needed

Chrome talks to the card through `/dev/hidraw*`, which normal users can't open. Without a rule the card shows up in the browser's list, but then the page says the browser could not open it. Create `/etc/udev/rules.d/70-ms213x-webtools.rules`:

```
KERNEL=="hidraw*", ATTRS{idVendor}=="345f", ATTRS{idProduct}=="2130", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="345f", ATTRS{idProduct}=="2131", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="534d", ATTRS{idProduct}=="2130", TAG+="uaccess"
```

then run `sudo udevadm control --reload`, unplug the card and plug it back in. (The file name has to sort before `73-seat-late.rules` for `uaccess` to work.) A browser installed as a Snap or Flatpak may still be blocked by its sandbox. Windows and macOS need nothing.

## What has been tried

On real cards, with ungoogled Chromium 149 on Linux:

| | MS2131 | MS2130 |
|---|---|---|
| Connect and identify, open-ms213x and stock firmware | yes | yes |
| Backup, byte for byte the native tool's | yes | yes |
| Compare with the card: a match, a mismatch, a file for the other board refused | yes | yes |
| Write onto open-ms213x, then the restart without a replug | yes (write 11.1 s, read back 17.2 s) | yes (write 12.8 s, read back 18.7 s) |
| The "Restart" button; the page reconnects by itself | yes | yes |
| Write from the stock firmware | yes | no |
| Write in recovery mode (ROM loader) | yes | no |
| Recovery mode: the hint that the card is likely an MS2131, the warning with MS2130 chosen, the serial number kept by the write | yes | no |
| Card status: with a signal, without one, a 2560x1440 input | yes | no |
| Settings: latency, first copy, "Save as default" | yes | no |
| Settings: picture shape, HDR, jack level | no | no |

On Windows 11, with ungoogled Chromium and an MS2131 that runs open-ms213x: connect, backup, the settings section, and a write of the tested main build with the restart after it. Nothing else has been tried on Windows, and no MS2130 there.

Not tried at all: Google Chrome and Edge themselves (the page uses nothing they lack), macOS, and status and settings while a capture runs.

The protocol and every check also run against simulated cards in the [tests](#tests). If you try one of the untried cases, an issue with what happened is welcome, whether it worked or not; [Testing an untried case](#testing-an-untried-case) says what to look at.

## For development

### The demo states

`?demo=<state>` shows the page in one made-up state, to look at the layout without a card: <http://localhost:8000/?demo=writing>. A demo loads `src/demo.js` instead of `src/app.js`. It never loads the code that talks to a card, wires none of the page's buttons to anything, and says "Demo view" at the top. The states:

| State | What it shows |
|---|---|
| `start` | nothing connected |
| `unsupported` | a browser without WebHID |
| `insecure` | a page that is not served over HTTPS or from localhost |
| `open-failed` | the browser could not open the card, with the Linux permission help |
| `connected-open` | an MS2131 that runs open-ms213x and can restart by itself |
| `connected-open-old` | open-ms213x from before the restart feature |
| `connected-stock` | an MS2131 with the stock firmware |
| `connected-rom` | a card with no firmware (ROM loader), board not chosen yet |
| `connected-rom-hint` | a card in recovery mode whose flash holds what looks like an MS2131 serial number, with MS2130 chosen: the warning |
| `connected-s` | an MS2130S, which the page refuses |
| `backing-up` | a backup being read |
| `backed-up` | the backup was saved |
| `backup-empty` | the flash is erased: nothing to back up, nothing saved |
| `image-chosen` | everything ready to write, restart possible |
| `image-release` | the latest release, downloaded and checked |
| `image-chosen-stock` | ready to write on stock firmware: a replug will be needed |
| `image-wrong-board` | a file for the other board, warned about before writing |
| `image-damaged` | a file that is not a firmware image |
| `verify-same`, `verify-different` | the result of "Compare with the card" |
| `writing`, `reading-back`, `restarting` | a write in progress |
| `done-restarted` | success: the card restarted by itself and runs the new firmware |
| `done-same-build` | success, but the card runs the same build as before the write |
| `done-replug` | success: the card needs a replug |
| `done-check` | success: the card restarted, but the browser did not show it to the page again |
| `restart-rom` | the card restarted into the ROM loader: the chip did not accept the image |
| `refused` | refused before anything was written: the file is for the other board |
| `trouble` | the card did not answer, before anything was written |
| `failed-write` | the write broke off part-way, with the way back |
| `failed-readback` | written, but the read-back broke off |
| `mismatch` | written, but the card holds something else |
| `restart-button` | the "Restart" button was used |
| `status` | an MS2131 with a picture coming in and a stream running: both sections closed, one line each |
| `status-stock` | a card on stock firmware: both sections greyed, with the reason |
| `status-recovery` | a card in recovery mode: both sections greyed, with the reason |
| `status-unread` | connected, nothing read yet: the card is only read once a section is opened |
| `status-open` | "Card status" opened: the four lines most people want |
| `status-more` | "Card status" with "More" opened: colour, HDR, clocks, firmware |
| `status-no-signal` | status: nothing on HDMI IN, no program capturing, refreshing by itself |
| `status-ms2130` | an MS2130, both sections opened: no HDR and no 3.5 mm output |
| `status-60fps` | 2560x1440 at 60 fps: the higher clocks such a stream runs at, under "More" |
| `status-native` | status protocol 22: the picture's shape set to Native, and where the picture is in the frame |
| `status-slower` | the card sends fewer frames than the program asked for |
| `status-newer-firmware` | firmware newer than this page: a value it has no name for is shown as its number |
| `status-failed` | the card did not answer when its status was read |
| `settings-open` | "Settings" opened: one row each, with what the card starts with |
| `settings-extreme` | latency set to Extreme, before the card was restarted for its memory test |
| `settings-old-firmware` | older open-ms213x: Extreme cannot be chosen, and a setting it lacks is off with the reason |
| `settings-no-store` | a card whose flash is too small to save settings |
| `setting-changing` | a setting is being changed: everything waits |
| `setting-saved` | a setting was saved as the card's default |
| `setting-refused` | the card did not take a setting, and one could not be saved |

### Tests

No hardware and no packages needed, only Node.js (tried with version 22):

```bash
node --test
```

The tests run the real modules against simulated cards (`tests/sim.js`, after `tests/flash_tool_test.c` of open-ms213x): a flash array behind the HID ops, with a stand-in for WebHID's `HIDDevice` in front that refuses every report that does not fit the card's report descriptor, as a HID class driver does. There are cards with open-ms213x (report ID 1), with stock firmware and in the ROM loader (no report ID), an MS2131 with a serial number, a cable that is pulled in the middle of a write, an erase that takes its time and firmware that answers with zeros. `tests/app.test.js` clicks through the page's script with a stand-in for the DOM.

For status and settings, the simulated open-ms213x card answers the status pages and the settings op as its status protocol (18, 19, 20, 21, whose 2560x1440 stream at 60 fps runs at clocks that 20 does not have, and 22 with the native layout and status page 18) and its board have them; stock firmware and the ROM loader answer none of it. It writes down every settings report and every status page that was asked for, and counts reports that arrive while the answer of the one before is still unread, which is what two users of the card at once look like. `tests/status.test.js` covers `src/status.js` on its own: every line, values without a name, and that nothing is sent to a card that cannot have it. `tests/status-page.test.js` runs the page: what the section shows for each kind of card, that nothing is read while both sections are closed or during a backup, compare, write or restart, a read in flight when one of those starts, the slow refresh, and each setting with a change that is turned down, a save that fails and a report that does not get through.

For the restart, the simulated open-ms213x card answers status pages (protocol 18 or 19, restart bit set or not) and the restart command with each result code, leaves USB once its answer was read, and comes back as firmware, as the ROM loader, or never. `SimHid` in `tests/sim.js` stands in for `navigator.hid`: `getDevices()`, the chooser and the `connect` / `disconnect` events, with the permission for the returning card kept or lost. `tests/reload.test.js` covers every branch, and that the command is never sent when a condition fails; `tests/app-reload.test.js` runs the whole page through them (one part of it waits the real 10 s for a card that does not come back); `tests/demo.test.js` renders every demo state and holds the demo to not reaching a device; `tests/ui.test.js` checks what the steps show after a failed write, after a checked one, and for a card in recovery mode.

`tests/hosted.test.js` covers the hosted images with a stand-in for `fetch()`: no index, a broken one, a download that does not match, GitHub not answering, an image for the wrong board. `tests/fetch-firmware.test.js` covers the parts of the script that need no network. No test makes a real request.

### Layout

| File | What it is |
|---|---|
| `index.html`, `style.css` | the page |
| `src/main.js` | the entry point: loads `app.js`, or `demo.js` for `?demo=` |
| `src/app.js` | what the buttons do: the state, one operation at a time |
| `src/ui.js` | what the page shows for a given state; the only file that sets texts and classes |
| `src/demo.js` | the made-up states of `?demo=` |
| `src/links.js` | every outside address the page links to or asks, and `project`, the link to this page's own repository |
| `src/version.js` | the page's version, for the footer and the log (a test keeps it the same as `package.json`) |
| `src/hosted.js` | "Latest release" and "Latest main build": the index, the download, the checksums |
| `scripts/fetch-firmware.mjs` | fills `firmware/` for publishing (not used by the page) |
| `scripts/pin-main.mjs` | checks a CI build of main, or a pre-release, and puts it into `pinned/` (run by hand) |
| `pinned/` | the tested main build or pre-release: two images and `pinned.json` |
| `scripts/check-release.mjs` | asks whether the site offers the newest release, and for a new build if not |
| `scripts/collect-site.mjs` | copies the files of the site into `site/`; the one list of what is published |
| `scripts/make-images.py` | redraws `og.png` and `favicon.ico` (needs Pillow; not part of the build) |
| `_headers`, `404.html`, `robots.txt` | Cloudflare Pages: security and cache headers, the page for unknown addresses, crawlers |
| `.github/workflows/ci.yml` | runs the tests on pushes and pull requests |
| `.github/workflows/release-check.yml` | runs `scripts/check-release.mjs` once a day |
| `src/reload.js` | the restart without a replug: status pages, the checks, the command, its answers |
| `src/status.js` | status and settings: the status pages, the settings op, and the words for their values |
| `src/reconnect.js` | finding the card again after it restarted, through `getDevices()` and `connect` events |
| `src/webhid.js` | the WebHID transport: USB IDs, the report ID and length from the card's report descriptor, errors in plain words |
| `src/protocol.js` | the slow HID protocol: pin set-up, read, erase, write with the header page last |
| `src/image.js` | image checks: header, length, checksums, which board an image is for |
| `src/flash.js` | the three operations: backup, verify, write (with the serial number of the MS2131), and the look at a card in recovery mode for the board hint |
| `tests/` | the simulated cards and the tests |

`protocol.js`, `image.js`, `flash.js`, `reload.js` and `status.js` know nothing about the browser. They take a transport with `set(cmd, timeoutMs)` and `get()` for one 8-byte feature report, so the same code runs in the page and in the tests.

**One user of the card at a time.** A second report replaces an answer that was not read yet, so `src/app.js` lets exactly one thing talk to the card. `state.busy` is the gate: a backup, compare, write, restart or settings change sets it, and nothing else starts while it is set. The status reads do not set it (the page would go grey every two seconds); they queue behind each other, one only starts while `state.busy` is clear, and an operation that starts while one is in flight sets `state.busy` first and then waits for that read to end before its first report.

### Testing an untried case

Use a spare card if you can, and have the native `open-ms2130-flash` within reach as a way back.

1. Make a backup with the native tool first (`open-ms2130-flash -r native.bin`).
2. Close OBS, llmon and other programs that use the card, and open the browser's console (F12) to see errors the page might not show. Served from a plain folder, one error is expected there: a 404 for `firmware/index.json`.
3. **Backup** in the page and compare: `cmp native.bin ms2131-backup-*.bin` must print nothing. If the files differ, stop there and report it.
4. **Compare with the card** with that backup (a match), then with another image for the same board ("The card doesn't match", with the first difference).
5. **Write**, and check afterwards with `open-ms2130-ctl version` that the card runs the new build. On an MS2131 that was on stock firmware, check that the serial number is still there (`open-ms2130-ctl list`).

"Details" on the page has each result in the native tool's words ("Verified", "DIFFERENT at ...", "REFUSED"), which is the best thing to quote in a report.

#### Status and settings

With a card that runs open-ms213x, and `open-ms2130-ctl` next to the page (not at the same moment):

1. Connect and open "Card status" and its "More". Every line should say what `open-ms2130-ctl status` says: input, output, USB link, latency, clocks, build. Change the source's mode, start and stop a capture, pull the HDMI cable, and press "Refresh" each time.
2. Tick "Every 2 seconds" with a capture running in OBS. The lines should follow, the capture should not stutter visibly, and a backup started meanwhile should come out byte for byte as before (compare it with the native tool's).
3. Each setting: change it here, check with `open-ms2130-ctl latency` (`pillarbox`, `first-copy`, `hdr`, `jack-level`) that the card has it, and that the picture or the sound really changed. Save it, replug, connect: the control and "Saved as default" should both show it. Change it with the tool, press "Refresh": the page should follow.
4. Extreme, on a spare card: the question, then "Extreme" in both places and the line about the memory test. Save, press "Restart": the clocks line should then show what `status` shows. Set it back to Low and save.
5. MS2131: HDR with an HDR monitor on HDMI OUT; the jack level by ear, from +6 dB down to muted. A card without the jack codec should show that row off with its reason.
6. MS2130: no HDR and no jack row. Firmware with status protocol 18 or 19: "Extreme" cannot be chosen and the row says why.

## Licence

MIT, see [LICENSE](LICENSE). The protocol logic is ported from open-ms213x (MIT). HID protocol facts go back to [ms213x_flash](https://github.com/steve-m/ms213x_flash); no code was taken from it.
