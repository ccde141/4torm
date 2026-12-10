import type { BrowserEngine } from './browser-engine.js';
import type { BrowserActionResult, BrowserEvent, BrowserPresentation, BrowserSnapshot } from './browser-protocol.js';

export interface BrowserDriverSession {
  navigate(url: string): Promise<BrowserSnapshot>;
  inspect(): Promise<BrowserSnapshot>;
  /** Read-only capture. It must not hold the input queue or change control. */
  screenshot?(): Promise<BrowserSnapshot>;
  /** Resolves after the native input gate applies the requested owner. */
  setControl?(control: 'agent' | 'human'): Promise<void>;
  act(input: { action: 'click' | 'click_at' | 'type' | 'press'; targetId?: string; x?: number; y?: number; text?: string; key?: string }): Promise<BrowserActionResult>;
  wait(ms: number): Promise<BrowserSnapshot>;
  drainEvents(): Promise<BrowserEvent[]>;
  close(): Promise<void>;
}

export interface BrowserDriver {
  presentation: BrowserPresentation;
  open(input: { executionId: string; engine: BrowserEngine; url: string }): Promise<{ session: BrowserDriverSession; snapshot: BrowserSnapshot }>;
}
