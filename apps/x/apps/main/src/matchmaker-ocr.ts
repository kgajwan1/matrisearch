import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { MatchmakerFaceBox } from '@x/shared/dist/matchmaker-attractiveness.js';
import { matchmakerProfileTextFromOcr, type MatchmakerOcrLine } from '@x/shared/dist/matchmaker-ocr.js';

// 2026-12-24: reads a saved profile screenshot with the on-device Apple Vision
// helper (native/matchmaker-ocr.swift) instead of asking Gemma to transcribe it.
export function matchmakerOcrAvailable(): boolean {
  return process.platform === 'darwin' && fs.existsSync(path.join(__dirname, 'matchmaker-ocr'));
}

export async function ocrMatchmakerProfile(image: Uint8Array): Promise<string> {
  if (!matchmakerOcrAvailable()) {
    throw new Error('Reading screenshots needs the macOS text-recognition helper, which is not available in this build.');
  }
  const tmp = path.join(os.tmpdir(), `matchmaker-ocr-${randomUUID()}.png`);
  fs.writeFileSync(tmp, image);
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(path.join(__dirname, 'matchmaker-ocr'), [tmp], { maxBuffer: 64 * 1024 * 1024, timeout: 180_000 }, (error, out, err) => {
        if (error) reject(new Error(`Text recognition failed: ${err.trim() || error.message}`));
        else resolve(out);
      });
    });
    const parsed = JSON.parse(stdout) as { lines: MatchmakerOcrLine[] };
    return matchmakerProfileTextFromOcr(parsed.lines);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// 2026-12-27: faces only steer the crop, so a missing helper or an unreadable
// photo falls back to the uncropped default rather than failing training.
export async function detectMatchmakerFaces(file: string): Promise<MatchmakerFaceBox[]> {
  if (!matchmakerOcrAvailable()) return [];
  return new Promise((resolve) => {
    execFile(path.join(__dirname, 'matchmaker-ocr'), ['--faces', file], { timeout: 60_000 }, (error, out) => {
      if (error) console.warn('[matchmaker] face detection failed:', error.message);
      resolve(error ? [] : JSON.parse(out) as MatchmakerFaceBox[]);
    });
  });
}
