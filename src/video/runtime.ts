/** The app's single video service (set by the harness at start-up; null in scripts that do not need it). */
import type { VideoService } from './service.js';

let current: VideoService | null = null;

export function setVideoRuntime(s: VideoService | null): void {
  current = s;
}

export function videoRuntime(): VideoService | null {
  return current;
}
