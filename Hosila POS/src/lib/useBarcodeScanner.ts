import { useEffect, useRef } from 'react';

let audioCtx: AudioContext | null = null;

/** Crisp zero-dependency Web Audio API beep for barcode scan confirmation/error. */
export function playScanBeep(ok: boolean): void {
  try {
    const AudioCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = ok ? 'sine' : 'square';
    osc.frequency.setValueAtTime(ok ? 1180 : 280, audioCtx.currentTime);
    if (!ok) {
      osc.frequency.setValueAtTime(210, audioCtx.currentTime + 0.09);
    }

    gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (ok ? 0.09 : 0.22));

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + (ok ? 0.095 : 0.23));
  } catch {
    // Ignore audio errors on muted/headless systems
  }
}

interface UseBarcodeScannerOptions {
  enabled?: boolean;
  minLength?: number;
  maxGapMs?: number;
  onScan: (barcode: string) => void;
}

/**
 * Global USB/Bluetooth HID keyboard-wedge barcode scanner listener.
 * Detects rapid keystroke bursts (< 45ms between chars) terminated by Enter/Tab,
 * without hijacking normal human typing in search boxes or forms.
 */
export function useBarcodeScanner({
  enabled = true,
  minLength = 5,
  maxGapMs = 50,
  onScan,
}: UseBarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;

    let buffer = '';
    let lastTime = 0;

    const reset = () => {
      buffer = '';
      lastTime = 0;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isTextInput =
        tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
      // Inputs explicitly marked with data-barcode-input handle their own Enter key
      if (target?.dataset?.barcodeInput === 'true') return;

      const now = performance.now();

      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length >= minLength && now - lastTime <= maxGapMs * 2) {
          const code = buffer.trim();
          reset();
          if (code.length >= minLength) {
            e.preventDefault();
            e.stopPropagation();
            onScanRef.current(code);
          }
        } else {
          reset();
        }
        return;
      }

      if (e.key.length !== 1) return;

      // Ignore regular human typing inside text inputs unless characters arrive at scanner burst speed
      if (isTextInput && lastTime > 0 && now - lastTime > maxGapMs) {
        reset();
        return;
      }

      if (lastTime > 0 && now - lastTime > maxGapMs) {
        buffer = '';
      }

      // When focused in a text input, only accumulate rapid bursts
      if (!isTextInput || lastTime === 0 || now - lastTime <= maxGapMs) {
        buffer += e.key;
        lastTime = now;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [enabled, minLength, maxGapMs]);
}
