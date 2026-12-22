import { Camera, ScanLine } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogContent, DialogFooter, Input } from '@/components/ui';
import { cn } from '@/lib/utils';

/* The browser's own barcode reader (Chrome / Edge on Android, ChromeOS, macOS). Not in TypeScript's DOM types yet. */
interface DetectedBarcode { rawValue: string; format: string }
interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<DetectedBarcode[]> }
type BarcodeDetectorCtor = (new (opts?: { formats?: string[] }) => BarcodeDetectorLike) & { getSupportedFormats?: () => Promise<string[]> };
const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;

/** Can this device scan with its camera? */
export const cameraScanSupported = () => !!Detector && !!navigator.mediaDevices?.getUserMedia;

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix'];

/**
 * Reads barcodes with the camera until one is found. Each code is reported once; the dialog stays
 * open when `keepOpen` (the POS adds item after item), otherwise it closes on the first code.
 */
export function CameraScanner({ onCode, onClose, keepOpen = false }: { onCode: (code: string) => void; onClose: () => void; keepOpen?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const report = useRef(onCode);
  report.current = onCode;

  useEffect(() => {
    if (!Detector) { setError('This browser cannot read barcodes with the camera. Use Chrome on Android, or a USB / Bluetooth scanner.'); return; }
    let stream: MediaStream | null = null;
    let stop = false;
    let timer = 0;
    let lastCode = '';
    let lastAt = 0;
    (async () => {
      try {
        const supported = (await Detector.getSupportedFormats?.()) ?? FORMATS;
        const detector = new Detector({ formats: FORMATS.filter((f) => supported.includes(f)) });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stop || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (stop || !video.current) return;
          try {
            const found = await detector.detect(video.current);
            const code = found[0]?.rawValue?.trim();
            // the same code in view keeps being read: count it once every 1.5 s
            if (code && (code !== lastCode || Date.now() - lastAt > 1500)) {
              lastCode = code;
              lastAt = Date.now();
              setLast(code);
              navigator.vibrate?.(60);
              report.current(code);
              if (!keepOpen) { stop = true; onClose(); return; }
            }
          } catch { /* a frame that could not be read */ }
          timer = window.setTimeout(() => void tick(), 180);
        };
        void tick();
      } catch (e) {
        setError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Camera access was refused. Allow the camera for this site to scan.' : 'The camera could not be started.');
      }
    })();
    return () => {
      stop = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [keepOpen, onClose]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Scan a barcode" description="Hold the barcode inside the frame.">
        {error ? <p className="rounded-lg bg-muted p-4 text-sm">{error}</p> : (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={video} className="aspect-[4/3] w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-x-8 top-1/2 h-24 -translate-y-1/2 rounded-md border-2 border-white/80" />
          </div>
        )}
        {last && <p className="mt-2 text-sm text-muted-foreground">Read: <span className="font-mono">{last}</span></p>}
        <DialogFooter><Button variant="outline" onClick={onClose}>{keepOpen ? 'Done' : 'Cancel'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A box for USB / Bluetooth scanners (they type the code and press Enter) and typing, with a camera
 * button where the device can scan.
 */
export function ScanInput({ onCode, placeholder = 'Scan or type a barcode or code…', autoFocus = true, className, keepFocus = false, id }: {
  onCode: (code: string) => void; placeholder?: string; autoFocus?: boolean; className?: string;
  /** Take the focus back after each scan (the POS keeps the box ready). */
  keepFocus?: boolean; id?: string;
}) {
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const submit = (code: string) => {
    const c = code.trim();
    if (!c) return;
    onCode(c);
    setValue('');
    if (keepFocus) ref.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(value); }
  };
  return (
    <div className={cn('flex gap-2', className)}>
      <div className="relative flex-1">
        <ScanLine className="absolute left-3 top-3 size-4 text-muted-foreground" />
        <Input id={id} ref={ref} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} placeholder={placeholder} autoFocus={autoFocus}
          className="pl-9" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" aria-label="Barcode or code" />
      </div>
      {cameraScanSupported() && <Button type="button" variant="outline" size="icon" onClick={() => setCamera(true)} aria-label="Scan with camera"><Camera /></Button>}
      {camera && <CameraScanner onCode={submit} onClose={() => { setCamera(false); ref.current?.focus(); }} />}
    </div>
  );
}
