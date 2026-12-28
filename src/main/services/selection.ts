import { clipboard, ClipboardItem } from 'electron'
import { execFile, type ExecFileException } from 'node:child_process'
import { promisify } from 'node:util'
import type { CaptureIssue, CaptureSource, SelectionMode } from '@shared/types'
import { sleep } from '../utils/fs'

const pExecFile = promisify(execFile)

export interface CaptureResult {
  text: string
  source: CaptureSource
  /** Set only when the selection could not be read. Nothing selected is not an issue. */
  issue?: CaptureIssue
}

export async function captureText(mode: SelectionMode, clipboardFallback = false): Promise<CaptureResult> {
  if (mode === 'manual') return { text: '', source: 'none' }

  if (mode === 'clipboard') {
    const t = (await clipboard.readText().catch(() => '')).trim()
    return t ? { text: t, source: 'clipboard' } : { text: '', source: 'none' }
  }

  // auto: selected text first; clipboard only when the user allows the fallback
  let selected: string | null
  try {
    selected = await readSelectedText()
  } catch (err) {
    // An unverified copy must also suppress the clipboard fallback.
    console.warn('[selection] read failed:', err)
    return { text: '', source: 'none', issue: captureIssue(err) }
  }
  if (selected) return { text: selected, source: 'selection' }
  if (!clipboardFallback) return { text: '', source: 'none' }
  const t = (await clipboard.readText().catch(() => '')).trim()
  return t ? { text: t, source: 'clipboard' } : { text: '', source: 'none' }
}

/** Tell a missing macOS permission apart from a slow or otherwise failed read. */
function captureIssue(err: unknown): CaptureIssue {
  const { killed, stderr, message } = err as Partial<ExecFileException>
  const detail = `${stderr ?? ''} ${message ?? ''}`
  // -1743: Automation denied. 1002 / -25211 / -1719: keystrokes or assistive access denied.
  if (/-1743\b|not authori[sz]ed to send apple events/i.test(detail)) return 'automation'
  if (/\(1002\)|-25211\b|-1719\b|not allowed to send keystrokes|assistive access/i.test(detail)) return 'accessibility'
  // An unanswered Automation prompt also blocks System Events until the time limit.
  if (killed || /-1712\b/.test(detail)) return 'timeout'
  return 'failed'
}

/* ============================== selection readers ============================== */

/** null means nothing is selected; any failure throws. */
async function readSelectedText(): Promise<string | null> {
  if (process.platform === 'darwin') return readSelectedMac()
  if (process.platform === 'win32') return readSelectedWindows()
  return readSelectedLinux()
}

/* ------------------------------ macOS ------------------------------ */

// Native AX avoids a System Events Automation prompt on the fast path.
// An unsupported attribute/error is UNKNOWN, not proof of an empty selection:
// those apps still need the copy fallback (PDF readers, terminals, etc.).
const MAC_AX_SCRIPT = `
ObjC.import('Cocoa');
ObjC.import('ApplicationServices');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
function run() {
  try {
    const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const root = $.AXUIElementCreateApplication(app.processIdentifier);
    const focused = Ref();
    if ($.AXUIElementCopyAttributeValue(root, $('AXFocusedUIElement'), focused) !== 0)
      return 'ASKTHIS_UNKNOWN';
    const selected = Ref();
    if ($.AXUIElementCopyAttributeValue(focused[0], $('AXSelectedText'), selected) !== 0)
      return 'ASKTHIS_UNKNOWN';
    const text = ObjC.unwrap(selected[0]);
    if (typeof text !== 'string') return 'ASKTHIS_UNKNOWN';
    return text.length ? 'ASKTHIS_TEXT\\n' + text : 'ASKTHIS_EMPTY';
  } catch (_) {
    return 'ASKTHIS_UNKNOWN';
  }
}`

const MAC_COUNT_SCRIPT = `
ObjC.import('Cocoa');
Number($.NSPasteboard.generalPasteboard.changeCount)`

const MAC_COPY_SCRIPT = `
ObjC.import('Cocoa');
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard;
  const before = Number(argv[0]);
  const events = Application('System Events');
  if (Number(pb.changeCount) !== before) return 'ASKTHIS_CONFLICT';
  events.keystroke("c", { using: "command down" });
  const deadline = Date.now() + 360;
  while (Date.now() < deadline) {
    delay(0.025);
    const count = Number(pb.changeCount);
    if (count === before) continue;
    if (count !== before + 1) return 'ASKTHIS_CONFLICT';
    let text;
    try {
      text = ObjC.unwrap(pb.stringForType($.NSPasteboardTypeString)) || '';
    } catch (_) {
      return 'ASKTHIS_FAILED ' + count;
    }
    if (Number(pb.changeCount) !== count) return 'ASKTHIS_CONFLICT';
    return 'ASKTHIS_COPIED ' + count + '\\n' + text;
  }
  return 'ASKTHIS_UNCHANGED';
}`

async function readSelectedMac(): Promise<string | null> {
  // Path A: read the selection via the Accessibility API (no side effects).
  try {
    const { stdout } = await pExecFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_AX_SCRIPT], {
      timeout: 1500
    })
    if (stdout.trim() === 'ASKTHIS_EMPTY') return null
    if (stdout.startsWith('ASKTHIS_TEXT\n')) return stdout.slice('ASKTHIS_TEXT\n'.length).trim() || null
  } catch {
    /* fall through to the copy-based path */
  }

  return readViaCopy()
}

/* ------------------------------ Windows ------------------------------ */

const WIN_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']

const WIN_UIA_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$el = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($el -eq $null) {
  Write-Output 'ASKTHIS_UNKNOWN'
  exit 0
}
$pattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
if ($pattern -eq $null) {
  Write-Output 'ASKTHIS_UNKNOWN'
  exit 0
}
$ranges = $pattern.GetSelection()
if ($ranges -eq $null -or $ranges.Count -eq 0) {
  Write-Output 'ASKTHIS_EMPTY'
  exit 0
}
$text = $ranges[0].GetText(-1)
if ([string]::IsNullOrEmpty($text)) {
  Write-Output 'ASKTHIS_EMPTY'
} else {
  Write-Output ('ASKTHIS_TEXT' + "\`n" + $text)
}`

const WIN_SEQUENCE_API = `[DllImport("user32.dll")]
public static extern uint GetClipboardSequenceNumber();`

const WIN_COUNT_SCRIPT = `
$api = Add-Type -MemberDefinition '${WIN_SEQUENCE_API}' -Name Clipboard -Namespace AskThis -PassThru
$api::GetClipboardSequenceNumber()`

const WIN_COPY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$signature = @'
${WIN_SEQUENCE_API}
[DllImport("user32.dll")]
public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")]
public static extern System.IntPtr GetClipboardOwner();
[DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr hwnd, out uint processId);
[DllImport("user32.dll")]
public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);
'@
$kb = Add-Type -MemberDefinition $signature -Name 'AskThisKeyboard' -Namespace 'AskThis' -PassThru
[uint32]$target = 0
[void]$kb::GetWindowThreadProcessId($kb::GetForegroundWindow(), [ref]$target)
if ($kb::GetClipboardSequenceNumber() -ne $before) { return 'ASKTHIS_CONFLICT' }
# Release Alt/Shift/Win modifiers from the global trigger hotkey before sending Ctrl+C.
foreach ($vk in @(0xA4, 0xA5, 0x12, 0xA0, 0xA1, 0x10, 0x5B, 0x5C)) {
  $kb::keybd_event($vk, 0, 2, [System.UIntPtr]::Zero)
}
Start-Sleep -Milliseconds 15
$kb::keybd_event(0x11, 0, 0, [System.UIntPtr]::Zero)
$kb::keybd_event(0x43, 0, 0, [System.UIntPtr]::Zero)
Start-Sleep -Milliseconds 30
$kb::keybd_event(0x43, 0, 2, [System.UIntPtr]::Zero)
$kb::keybd_event(0x11, 0, 2, [System.UIntPtr]::Zero)
$timer = [Diagnostics.Stopwatch]::StartNew()
$seen = $null
$stable = 0
do {
  $count = $kb::GetClipboardSequenceNumber()
  if ($count -ne $before) {
    # One copy can publish multiple formats, so verify the writer and wait 2 stable polls.
    [uint32]$owner = 0
    [void]$kb::GetWindowThreadProcessId($kb::GetClipboardOwner(), [ref]$owner)
    if (!$owner -or $owner -ne $target) { return 'ASKTHIS_CONFLICT' }
    if ($count -eq $seen) {
      $stable++
      if ($stable -ge 1) { return "ASKTHIS_COPIED $count" }
    } else {
      $seen = $count
      $stable = 0
    }
  }
  Start-Sleep -Milliseconds 35
} while ($timer.ElapsedMilliseconds -lt 800)
if ($seen -ne $null) { return "ASKTHIS_COPIED $seen" }
return 'ASKTHIS_UNCHANGED'`

async function readSelectedWindows(): Promise<string | null> {
  // Path A: UI Automation text pattern (no clipboard side effects).
  try {
    const { stdout } = await pExecFile(
      'powershell.exe',
      [...WIN_ARGS, WIN_UIA_SCRIPT],
      { timeout: 2500, windowsHide: true }
    )
    const normalized = stdout.replace(/\r\n/g, '\n')
    if (normalized.trim() === 'ASKTHIS_EMPTY') return null
    if (normalized.startsWith('ASKTHIS_TEXT\n')) {
      return normalized.slice('ASKTHIS_TEXT\n'.length).trim() || null
    }
  } catch {
    /* fall through */
  }

  return readViaCopy()
}

/* ------------------------------ Linux (best effort) ------------------------------ */

async function readSelectedLinux(): Promise<string | null> {
  const wayland = process.env.XDG_SESSION_TYPE === 'wayland'
  const readers = wayland
    ? [['wl-paste', '--primary', '--no-newline']]
    : [['xclip', '-o', '-selection', 'primary'], ['xsel', '-o', '-p']]

  for (const [command, ...args] of readers) {
    const result = await pExecFile(command, args, { timeout: 1200 }).catch(() => null)
    const text = result?.stdout.trim()
    if (text) return text
  }

  // Only captureText may read the regular clipboard on Wayland, after user opt-in.
  if (wayland) return null
  try {
    return await readViaCopy()
  } catch {
    return null
  }
}

/* ------------------------------ shared copy path ------------------------------ */

async function clipboardSequence(): Promise<number> {
  const { stdout } = process.platform === 'darwin'
    ? await pExecFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_COUNT_SCRIPT], { timeout: 1500 })
    : await pExecFile('powershell.exe', [...WIN_ARGS, WIN_COUNT_SCRIPT], { timeout: 5000, windowsHide: true })
  const count = Number(stdout)
  if (!/^\d+$/.test(stdout.trim()) || (process.platform === 'win32' && count === 0)) {
    throw new Error('Invalid clipboard sequence')
  }
  return count
}

async function readViaCopy(): Promise<string | null> {
  const before = process.platform === 'darwin' || process.platform === 'win32' ? await clipboardSequence() : null
  // Materialize every payload before copying: native ClipboardItems may refer
  // to the current pasteboard rather than retaining their own data.
  const items = await clipboard.read()
  const snapshot = await Promise.all(items.map(async (item) => new ClipboardItem(
    Object.fromEntries(await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])))
  )))

  let expected: number | undefined
  try {
    if (before !== null) {
      const mac = process.platform === 'darwin'
      const command = mac
        ? pExecFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_COPY_SCRIPT, String(before)], { timeout: 1500 })
        : pExecFile('powershell.exe', [...WIN_ARGS, `$before = ${before}\n${WIN_COPY_SCRIPT}`], {
            timeout: 5000, windowsHide: true
          })
      // A failed child may have emitted the copy sequence before exiting.
      // Use it only for restoration. Never infer ownership from a single change.
      let failed = false
      const { stdout } = await command.catch((err: ExecFileException) => {
        if (!err.stdout) throw err
        failed = true
        return { stdout: err.stdout.toString() }
      })
      if (stdout.trim() === 'ASKTHIS_CONFLICT') throw new Error('Clipboard changed during copy')
      if (!failed && stdout.trim() === 'ASKTHIS_UNCHANGED') {
        if (await clipboardSequence() !== before) throw new Error('Clipboard changed after copy timeout')
        return null
      }
      const copied = /^ASKTHIS_(COPIED|FAILED) (\d+)(?:\r?\n([\s\S]*))?$/.exec(stdout)
      if (!copied || Number(copied[2]) === before) throw new Error('Unexpected copy result')
      expected = Number(copied[2])
      if (failed || copied[1] === 'FAILED' || (mac && copied[3] === undefined)) throw new Error('Copy failed')
      const text = mac ? copied[3] : await clipboard.readText()
      return text.trim() || null
    }

    // X11 has no native sequence check here. Keep the empty baseline for repeated text.
    clipboard.clear()
    await pExecFile('xdotool', ['key', '--clearmodifiers', 'ctrl+c'], { timeout: 1500 })
    const start = Date.now()
    while (Date.now() - start < 800) {
      await sleep(35)
      const now = await clipboard.readText()
      if (now !== '') return now.trim() || null
    }
    return null
  } catch (err) {
    if (expected === undefined) throw err
    // Explicit fallback remains safe only if the matching snapshot is restored below.
    console.warn('[selection] copy failed:', err)
    return null
  } finally {
    if (before === null || expected !== undefined) {
      if (expected !== undefined && await clipboardSequence() !== expected) {
        throw new Error('Clipboard changed before restore')
      }
      if (snapshot.length) await clipboard.write(snapshot)
      else clipboard.clear()
    }
  }
}
