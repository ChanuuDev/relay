import { app } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { log } from "./log";

/**
 * 파일·폴더·바로 가기의 아이콘. Electron의 getFileIcon은 32px까지라 독바에서 커지면 흐리다.
 * 탐색기가 「아주 큰 아이콘」에 쓰는 그림을 Windows에 물어 받는다. 묻는 일은 잠깐 살아 있는 창 없는 PowerShell이 한다.
 * 그것을 쓸 수 없는 PC에서는 getFileIcon의 그림을 쓴다.
 */
const SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
public static class RelayIcon {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr bitmap); }
  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int Width; public int Height; }
  [StructLayout(LayoutKind.Sequential)] struct DIBSECTION {
    public int Type; public int Width; public int Height; public int WidthBytes; public short Planes; public short BitsPixel; public IntPtr Bits;
    public int HeaderSize; public int HeaderWidth; public int HeaderHeight; public short HeaderPlanes; public short HeaderBitCount;
    public int Compression; public int SizeImage; public int XPels; public int YPels; public int ClrUsed; public int ClrImportant;
    public int Mask0; public int Mask1; public int Mask2; public IntPtr Section; public int Offset;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, [MarshalAs(UnmanagedType.LPStruct)] Guid id, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
  [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] static extern int GetObject(IntPtr handle, int size, out DIBSECTION section);

  public static string Png(string path, int size) {
    IShellItemImageFactory factory;
    SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out factory);
    SIZE wanted; wanted.Width = size; wanted.Height = size;
    IntPtr handle;
    int result = factory.GetImage(wanted, 0, out handle);
    Marshal.ReleaseComObject(factory);
    if (result != 0) return "";
    try {
      using (Bitmap picture = Read(handle))
      using (Bitmap trimmed = Trim(picture))
      using (MemoryStream stream = new MemoryStream()) {
        trimmed.Save(stream, ImageFormat.Png);
        return Convert.ToBase64String(stream.ToArray());
      }
    } finally { DeleteObject(handle); }
  }

  static Bitmap Read(IntPtr handle) {
    DIBSECTION section;
    if (GetObject(handle, Marshal.SizeOf(typeof(DIBSECTION)), out section) < 32 || section.Bits == IntPtr.Zero || section.BitsPixel != 32) return Image.FromHbitmap(handle);
    int count = section.Width * section.Height;
    int[] pixels = new int[count];
    Marshal.Copy(section.Bits, pixels, 0, count);
    bool clear = true;
    for (int i = 0; i < count && clear; i++) if ((pixels[i] & unchecked((int)0xff000000)) != 0) clear = false;
    PixelFormat format = clear ? PixelFormat.Format32bppRgb : PixelFormat.Format32bppPArgb;
    Bitmap copy = new Bitmap(section.Width, section.Height, PixelFormat.Format32bppArgb);
    using (Bitmap source = new Bitmap(section.Width, section.Height, section.WidthBytes, format, section.Bits))
    using (Graphics graphics = Graphics.FromImage(copy)) graphics.DrawImage(source, new Rectangle(0, 0, section.Width, section.Height));
    if (section.HeaderHeight > 0) copy.RotateFlip(RotateFlipType.RotateNoneFlipY);
    return copy;
  }

  static Bitmap Trim(Bitmap picture) {
    int left = picture.Width, top = picture.Height, right = -1, bottom = -1;
    BitmapData data = picture.LockBits(new Rectangle(0, 0, picture.Width, picture.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    int[] row = new int[picture.Width];
    for (int y = 0; y < picture.Height; y++) {
      Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row, 0, picture.Width);
      for (int x = 0; x < picture.Width; x++) {
        if (((row[x] >> 24) & 255) < 8) continue;
        if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
      }
    }
    picture.UnlockBits(data);
    int side = Math.Max(right - left, bottom - top) + 1;
    if (right < 0 || side > Math.Max(picture.Width, picture.Height) * 0.55) return (Bitmap)picture.Clone();
    Bitmap trimmed = new Bitmap(side, side, PixelFormat.Format32bppArgb);
    int x0 = left - (side - (right - left + 1)) / 2, y0 = top - (side - (bottom - top + 1)) / 2;
    using (Graphics graphics = Graphics.FromImage(trimmed)) graphics.DrawImage(picture, new Rectangle(0, 0, side, side), new Rectangle(x0, y0, side, side), GraphicsUnit.Pixel);
    return trimmed;
  }
}
"@
$reader = [Console]::In
$writer = [Console]::Out
while ($null -ne ($line = $reader.ReadLine())) {
  $id, $size, $encoded = $line.Split([char]9)
  $png = ''
  try { $png = [RelayIcon]::Png([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)), [int]$size) } catch { }
  $writer.WriteLine($id + [char]9 + $png)
  $writer.Flush()
}
`;

/** 하나를 기다리는 시간. 처음에는 PowerShell이 켜지는 시간까지 든다. */
const WAIT = 12_000;
/** 더 묻지 않으면 PowerShell을 내린다. */
const IDLE = 20_000;

export class FileIcons {
  private helper: ChildProcess | null = null;
  private readonly waiting = new Map<number, (png: string) => void>();
  private last = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** PowerShell을 쓸 수 없는 PC */
  private broken = false;

  /** folder에 스크립트와 받은 그림을 둔다. */
  constructor(private readonly folder: string) {}

  /** 파일의 아이콘(PNG). 없거나 받지 못하면 null이다. keep이면 다음에 바로 쓰도록 남겨 둔다. */
  async get(file: string, { size = 256, keep = false } = {}): Promise<Buffer | null> {
    let changed: number;
    try { changed = statSync(file).mtimeMs; } catch { return null; }
    const cached = path.join(this.folder, `${createHash("sha1").update(`${file.toLowerCase()}\0${changed}\0${size}`).digest("hex")}.png`);
    if (keep) try { return readFileSync(cached); } catch { /* 아직 받지 않았다. */ }
    const png = await this.ask(file, size);
    if (png) {
      const data = Buffer.from(png, "base64");
      if (keep) try { writeFileSync(cached, data); } catch { /* 남기지 못하면 다음에 다시 받는다. */ }
      return data;
    }
    const small = await app.getFileIcon(file, { size: "large" }).catch(() => null);
    return small && !small.isEmpty() ? small.toPNG() : null;
  }

  close() { this.helper?.kill(); }

  private ask(file: string, size: number): Promise<string> {
    const helper = this.start();
    if (!helper) return Promise.resolve("");
    const id = ++this.last;
    return new Promise((resolve) => {
      const done = (png: string) => { clearTimeout(timer); this.waiting.delete(id); this.rest(); resolve(png); };
      // 응답하지 않으면(끊긴 네트워크 폴더 등) 새로 켠다.
      const timer = setTimeout(() => { if (this.helper === helper) helper.kill(); done(""); }, WAIT);
      this.waiting.set(id, done);
      if (this.idle) clearTimeout(this.idle);
      helper.stdin!.write(`${id}\t${size}\t${Buffer.from(file, "utf8").toString("base64")}\n`);
    });
  }

  private start(): ChildProcess | null {
    if (this.broken || process.platform !== "win32") return null;
    if (this.helper) return this.helper;
    const script = path.join(this.folder, "icons.ps1");
    try {
      mkdirSync(this.folder, { recursive: true });
      writeFileSync(script, SCRIPT);
    } catch (error) { log("warn", `아이콘을 받지 못합니다: ${(error as Error).message}`); this.broken = true; return null; }
    const helper = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    this.helper = helper;
    let answered = false, rest = "";
    helper.stdout!.setEncoding("ascii");
    helper.stdout!.on("data", (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop()!;
      for (const line of lines) {
        const [id = "", png = ""] = line.split("\t");
        answered = true;
        this.waiting.get(Number(id))?.(png);
      }
    });
    helper.stdin!.on("error", () => { /* 막 꺼졌다. 아래 exit가 맡는다. */ });
    const gone = () => {
      if (this.helper !== helper) return;
      this.helper = null;
      if (!answered) { this.broken = true; log("warn", "큰 아이콘을 받지 못해 작은 아이콘을 씁니다."); }
      for (const done of [...this.waiting.values()]) done("");
    };
    helper.on("exit", gone);
    helper.on("error", gone);
    return helper;
  }

  private rest() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = this.waiting.size ? null : setTimeout(() => this.helper?.stdin?.end(), IDLE);
  }
}
